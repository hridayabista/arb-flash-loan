import { ethers, Log, JsonRpcProvider, Wallet } from "ethers";
import { prisma } from "../lib/prisma";
import { env } from "../config/env";
import { provider as defaultProvider, wallet as defaultWallet } from "../lib/ethers";
import { logger } from "../lib/logger";
import { singleFlightRun } from "../infra/redis";
import { sweepProfitAndRoute } from "./treasury.service";

// quick re-quote helpers
import { quoteUniV3 } from "../adapters/dex/uniV3Quoter";
import { quoteCamelotV2Path } from "../adapters/dex/camelotV2Quoter";

// --- FlashExec ABI (entrypoints + event for profit parsing) ---
const FLASH_ABI = [
    // entrypoints
    "function balancerFlashArb((address tokenA,address tokenB,uint24 feeAB,uint24 feeBA,bool useV2Second,uint256 amountIn,uint256 amountOutFirstMin,uint256 amountOutFinalMin,uint256 deadline) r, uint256 maxAllowedL2GasPriceWei) external",
    "function aaveFlashArb((address tokenA,address tokenB,uint24 feeAB,uint24 feeBA,bool useV2Second,uint256 amountIn,uint256 amountOutFirstMin,uint256 amountOutFinalMin,uint256 deadline) r, uint256 maxAllowedL2GasPriceWei) external",

    // views (optional sanity)
    "function owner() view returns (address)",
    "function keeper() view returns (address)",

    // emitted by your contract on success
    "event Executed(bytes32 indexed tag,address indexed base,uint256 repayAmount,uint256 expectedPostBalance,uint256 profit)"
];

type Lender = "BAL" | "AAVE";
type ExecStage = "BUILD" | "SIMULATE" | "SUBMIT" | "CONFIRM" | "REVERT" | "DONE";

function nowSec() { return Math.floor(Date.now() / 1000); }
function toWeiFromGwei(g: number) { return BigInt(Math.floor(g * 1e9)); }

function pctFor(stage: ExecStage) {
    switch (stage) {
        case "BUILD": return 10;
        case "SIMULATE": return 20;
        case "SUBMIT": return 40;
        case "CONFIRM": return 100;
        case "REVERT": return 95;
        case "DONE": return 100;
    }
}

class HttpError extends Error {
    status: number;
    constructor(status: number, msg: string) {
        super(msg);
        this.status = status;
    }
}

// ───────────────────────────────────────────────────────────
// Nonce single-flight (one tx at a time per signer)
// ───────────────────────────────────────────────────────────
class NonceGate {
    private busy = false;
    async acquire() {
        while (this.busy) { await new Promise(r => setTimeout(r, 35)); }
        this.busy = true;
    }
    release() { this.busy = false; }
}
const nonceGate = new NonceGate();

// ───────────────────────────────────────────────────────────
// Persistence helpers (events & status)
// ───────────────────────────────────────────────────────────
async function pushEvent(
    executionId: string,
    kind: ExecStage,
    message: string,
    progressOverride?: number,
    txHash?: string,
    extra?: Record<string, unknown>
) {
    const progress = typeof progressOverride === "number" ? progressOverride : pctFor(kind);
    try {
        await prisma.executionEvent.create({ data: { executionId, kind, progress, message, txHash: txHash ?? null } });
    } catch (e) { logger.warn({ err: e }, "Failed to persist execution event"); }
    try {
        // Be resilient to sse module shapes and signatures (2-arg vs 3-arg)
        const mod: any = await import("../stream/sse");
        const sse: any = mod?.default ?? mod;
        if (sse && typeof sse.pushExec === "function") {
            const payload = { event: "exec_event", kind, progress, message, txHash: txHash ?? null, ...(extra || {}) };
            if (sse.pushExec.length >= 3) {
                sse.pushExec(executionId, "exec_event", payload);
            } else {
                sse.pushExec(executionId, payload);
            }
        }
    } catch { /* SSE optional */ }
}

async function setStatus(
    executionId: string,
    patch: Parameters<typeof prisma.execution.update>[0]["data"]
) {
    try {
        await prisma.execution.update({ where: { id: executionId }, data: patch as any });
    } catch (e) {
        logger.warn({ err: e }, "Failed to update execution");
    }
}

// ───────────────────────────────────────────────────────────
// Contract helpers
// ───────────────────────────────────────────────────────────
function makeContract(w: Wallet) {
    if (!env.FLASH_ARBITRUM) throw new Error("FLASH_ARBITRUM not set");
    return new ethers.Contract(env.FLASH_ARBITRUM, FLASH_ABI, w);
}

function entryForLender(lender: Lender) {
    return lender === "AAVE" ? "aaveFlashArb" : "balancerFlashArb";
}

function buildRouteFromOpp(opp: any) {
    // Prisma BigInt fields are JS bigint; ensure numeric/BigInt types match ABI
    return {
        tokenA: opp.tokenA,
        tokenB: opp.tokenB,
        feeAB: Number(opp.feeAB) as number,    // uint24
        feeBA: Number(opp.feeBA) as number,    // uint24 (0 if Camelot second hop)
        useV2Second: !!opp.useV2Second,
        amountIn: BigInt(opp.amountInWei),
        amountOutFirstMin: BigInt(opp.outFirstMinWei),
        amountOutFinalMin: BigInt(opp.outFinalMinWei),
        deadline: BigInt(opp.deadline),
    };
}

// Preflight: check allowances for tokenA -> routers
const ERC20I = new ethers.Interface(["function allowance(address owner,address spender) view returns (uint256)"]);
async function checkPreflightAllowances(
    tokenA: string,
    owner: string,
    spenders: string[],
    min: bigint,
    p: JsonRpcProvider
) {
    for (const sp of spenders) {
        try {
            const data = ERC20I.encodeFunctionData("allowance", [owner, sp]);
            const out = await (p as any).call({ to: tokenA, data });
            const [allow] = ERC20I.decodeFunctionResult("allowance", out);
            if (BigInt(allow) < min) return { ok: false as const, spender: sp, have: BigInt(allow) };
        } catch { /* ignore read errors */ }
    }
    return { ok: true as const };
}

// Pre-simulate with final calldata (eth_call)
async function simulateFinalCalldata(
    contract: ethers.Contract,
    entry: string,
    route: any,
    maxGasWei: bigint
) {
    const data = contract.interface.encodeFunctionData(entry, [route, maxGasWei]);
    const req = { to: contract.target as string, data };
    try {
        const res = await (contract.runner as any).provider!.call(req as any);
        return { ok: true as const, data: res };
    } catch (e: any) {
        const msg = e?.shortMessage || e?.message || "eth_call revert";
        return { ok: false as const, error: msg, meta: { code: e?.code, data: e?.data } };
    }
}

// ───────────────────────────────────────────────────────────
// Policy & TTL helpers
// ───────────────────────────────────────────────────────────
function readPolicy(opp: any) {
    const meta = (opp.meta ?? {}) as any;
    const policy = meta.policy ?? {};
    return {
        eligible: !!opp.isProfitable && opp.riskLevel && (policy.bucket ? policy.bucket === opp.riskLevel : true),
        bucket: (policy.bucket ?? opp.riskLevel) as "LOW" | "MEDIUM" | "HIGH",
        minProfitUsd: Number(policy.minProfitUsd ?? 0),
        autoExecEligible: policy.autoExecEligible !== false,
        gasCaps: policy.gasCaps ?? null,
        reason: opp.reason ?? null
    };
}

function deriveGasCapWei(opp: any, setting: any): bigint {
    // Priority: per-opportunity → Setting.maxGasGwei → env.MAX_GAS_GWEI → 0
    const policyCap = (() => {
        try { return opp.meta?.policy?.gasCaps?.globalWei ? BigInt(opp.meta.policy.gasCaps.globalWei) : 0n; }
        catch { return 0n; }
    })();
    if (policyCap > 0n) return policyCap;

    const fromSettingGwei = Number(setting?.maxGasGwei ?? 0);
    if (fromSettingGwei > 0) return toWeiFromGwei(fromSettingGwei);

    const fromEnvGwei = Number(env.MAX_GAS_GWEI ?? 0);
    if (fromEnvGwei > 0) return toWeiFromGwei(fromEnvGwei);

    return 0n;
}

// ───────────────────────────────────────────────────────────
// Lane selection (private → public fallback)
// ───────────────────────────────────────────────────────────
function chooseLane(): {
    wallet: Wallet;
    provider: JsonRpcProvider;
    lane: "private" | "public";
    endpoint?: string;
    fallbackReason?: string;
} {
    const wantPrivate = String(process.env.PRIVATE_TX ?? "false").toLowerCase() === "true";
    const privateUrl = process.env.RPC_URL_PRIVATE as string | undefined;

    if (wantPrivate) {
        if (privateUrl && privateUrl.trim() !== "") {
            const p = new JsonRpcProvider(privateUrl, env.CHAIN_ID);
            const w = new Wallet(env.PRIVATE_KEY, p);
            return { wallet: w, provider: p, lane: "private", endpoint: privateUrl };
        }
        // fall back to public
        return {
            wallet: defaultWallet,
            provider: defaultProvider as JsonRpcProvider,
            lane: "public",
            endpoint: process.env.RPC_URL_ARBITRUM || undefined,
            fallbackReason: "no-private-rpc"
        };
    }

    // public lane
    return {
        wallet: defaultWallet,
        provider: defaultProvider as JsonRpcProvider,
        lane: "public",
        endpoint: process.env.RPC_URL_ARBITRUM || undefined
    };
}

// ───────────────────────────────────────────────────────────
// Quick re-quote just-in-time to ensure mins still safe
// ───────────────────────────────────────────────────────────
async function quickRequoteOrThrow(opp: any) {
    const amountIn = BigInt(opp.amountInWei);

    // hop1: A -> B (UniV3)
    const out1 = await quoteUniV3(opp.tokenA, opp.tokenB, Number(opp.feeAB), amountIn).catch(() => null);
    if (!out1 || out1 <= 0n) throw new HttpError(409, "re-quote failed (hop1)");
    if (out1 < BigInt(opp.outFirstMinWei)) {
        throw new HttpError(409, "min-out breach on hop1 (stale)");
    }

    // hop2: B -> A (UniV3 or CamelotV2)
    let out2: bigint | null = null;
    if (opp.useV2Second) {
        out2 = await quoteCamelotV2Path([opp.tokenB, opp.tokenA], out1).catch(() => null);
    } else {
        out2 = await quoteUniV3(opp.tokenB, opp.tokenA, Number(opp.feeBA), out1).catch(() => null);
    }
    if (!out2 || out2 <= 0n) throw new HttpError(409, "re-quote failed (hop2)");
    if (out2 < BigInt(opp.outFinalMinWei)) {
        throw new HttpError(409, "min-out breach on hop2 (stale)");
    }
}

// ───────────────────────────────────────────────────────────
async function preflightOrThrow(opp: any, setting: any, laneWallet: Wallet) {
    // Deadline must be comfortably in the future
    const slackSec = 7; // a hair stricter than scanner
    const ddl = Number(opp.deadline);
    if (ddl <= nowSec() + slackSec) {
        throw new HttpError(409, "Opportunity deadline expired");
    }

    // Policy gate
    const policy = readPolicy(opp);
    if (!policy.eligible) {
        throw new HttpError(412, `Policy rejected: ${policy.reason || "ineligible"}`);
    }

    // Gas cap check (ethers v6: use getFeeData)
    const capWei = deriveGasCapWei(opp, setting);
    if (capWei > 0n) {
        const fee = await (laneWallet.provider as JsonRpcProvider).getFeeData();
        const gasPrice = fee.gasPrice ?? 0n;
        if (gasPrice > capWei) {
            throw new HttpError(429, `Gas price ${gasPrice.toString()} > cap ${capWei.toString()}`);
        }
    }

    // Min-outs must be non-zero
    if (BigInt(opp.outFirstMinWei) === 0n || BigInt(opp.outFinalMinWei) === 0n) {
        throw new HttpError(400, "Slippage mins must be > 0");
    }

    // Optional: owner/keeper check to avoid NotAuthorized()
    try {
        const c = makeContract(laneWallet);
        const [owner, keeper] = await Promise.all([c.owner(), c.keeper()]);
        const me = laneWallet.address.toLowerCase();
        if (owner.toLowerCase() !== me && keeper.toLowerCase() !== me) {
            throw new HttpError(423, "Signer is neither owner nor keeper on FlashExecArb");
        }
    } catch (e) {
        if (e instanceof HttpError) throw e;
        // If read fails (ABI/RPC issues), continue; not fatal to submit
    }
}

// ───────────────────────────────────────────────────────────
// Public: start execution for an opportunity id
// ───────────────────────────────────────────────────────────
export async function startExecutionForOpportunity(oppId: string) {
    // Load opportunity + settings
    const [opp, setting] = await Promise.all([
        prisma.opportunity.findUnique({ where: { id: oppId } }),
        prisma.setting.findFirst({ where: { chainId: env.CHAIN_ID } })
    ]);
    if (!opp) throw new HttpError(404, "Opportunity not found");

    const jobKey = `sf:${opp.routeHash}:${opp.blockNumber}`;
    const sf = await singleFlightRun(jobKey, 15_000, async () => {
        // Dedupe active executions
        const active = await prisma.execution.findFirst({
            where: {
                opportunityId: opp.id,
                status: { in: ["PENDING", "SIMULATING", "SENT"] as any }
            }
        });
        if (active) {
            throw new HttpError(409, `Execution already active for this opportunity (id=${active.id})`);
        }

        // Choose lane (private/public)
        const laneSel = chooseLane();

        // TTL / Policy / Gas cap checks
        await preflightOrThrow(opp, setting, laneSel.wallet);

        // Just-in-time TTL guard (again) & quick re-quote before submit
        if (Number(opp.deadline) <= nowSec() + 5) {
            throw new HttpError(409, "deadline too near at submit");
        }
        await quickRequoteOrThrow(opp);

        // Build calldata
        const route = buildRouteFromOpp(opp);
        const lender: Lender = (String(opp.lender) as Lender) || "BAL";
        const funcName = entryForLender(lender);
        const capWei = deriveGasCapWei(opp, setting);

        const contract = makeContract(laneSel.wallet);
        const calldata = contract.interface.encodeFunctionData(funcName, [route, capWei]);
        const calldataHash = ethers.keccak256(ethers.toUtf8Bytes(calldata));

        // Create execution row with lane metadata
        const execution = await prisma.execution.create({
            // Cast `data` to any so it compiles even if Prisma client types are not regenerated yet.
            data: {
                opportunityId: opp.id,
                status: "PENDING",
                lender: lender as any,
                calldataHash,
                relayKind: (laneSel.lane === "private" ? "PRIVATE" : "PUBLIC") as any,
                relayEndpoint: laneSel.endpoint ?? null,
                // New column — allowed via `as any` wrapper
                fallbackReason: laneSel.fallbackReason ?? null,
                routeJson: {
                    ...route,
                    func: funcName,
                    gasCapWei: capWei.toString(),
                    lane: laneSel.lane,
                    laneFallbackReason: laneSel.fallbackReason ?? null,
                    timings: {}
                } as any,
                message: "queued"
            } as any
        });

        // Events
        await pushEvent(
            execution.id,
            "BUILD",
            `Built route & calldata hash (lane=${laneSel.lane}${laneSel.fallbackReason ? `, fallback=${laneSel.fallbackReason}` : ""})`,
            undefined,
            undefined,
            { lane: laneSel.lane, fallback: laneSel.fallbackReason || null }
        );
        await setStatus(execution.id, { status: "SIMULATING" });
        await pushEvent(execution.id, "SIMULATE", "Preflight checks + quick re-quote passed", 25);

        // Lane-aware TTL tightening for public mempool
        const ttlNow = Number(opp.deadline) - nowSec();
        const minTtl = laneSel.lane === "public" ? 20 : 30; // seconds
        if (ttlNow < minTtl) {
            await setStatus(execution.id, {
                status: "REVERTED",
                message: "ttl-too-low-for-lane",
                errorCode: "TTL_BREACH",
                // New column, tolerated by `as any` above
                fallbackReason: laneSel.fallbackReason ?? null
            } as any);
            await pushEvent(execution.id, "REVERT", "ttl-too-low-for-lane", 35, undefined, { lane: laneSel.lane });
            throw new HttpError(409, "ttl-too-low-for-lane");
        }

        // Allowance preflight (avoid allowance race)
        const spenders: string[] = [
            (env as any).UNIV3_ROUTER ?? (env as any).UNIV3_SWAP_ROUTER ?? "0xE592427A0AEce92De3Edee1F18E0157C05861564",
            (env as any).CAMELOT_V2 ?? (env as any).CAMELOT_V2_ROUTER ?? "0xc873fEcbd354f5A56E00E710B90EF4201db2448d",
            (env as any).AAVE_POOL ?? (env as any).AAVE_V3_POOL ?? "0x794a61358D6845594F94dc1DB02A252b5b4814aD",
            (env as any).BALANCER_VAULT ?? "0xBA12222222228d8Ba445958a75a0704d566BF2C8",
        ].filter(Boolean) as string[];
        const allowChk = await checkPreflightAllowances(opp.tokenA, laneSel.wallet.address, spenders, BigInt(opp.amountInWei), laneSel.provider);
        if (!allowChk.ok) {
            await setStatus(execution.id, {
                status: "REVERTED",
                message: "allowance-insufficient",
                errorCode: "ALLOWANCE",
                fallbackReason: laneSel.fallbackReason ?? null
            } as any);
            await pushEvent(execution.id, "REVERT", "allowance-insufficient", 20, undefined, { lane: laneSel.lane });
            throw new HttpError(409, "allowance-insufficient");
        }

        // Pre-sim with final calldata
        const sim = await simulateFinalCalldata(contract, funcName, route, capWei);
        if (!sim.ok) {
            await setStatus(execution.id, {
                status: "REVERTED",
                message: sim.error,
                errorCode: "PRE_SIM_REVERT",
                errorMeta: sim.meta,
                fallbackReason: laneSel.fallbackReason ?? null
            } as any);
            await pushEvent(execution.id, "REVERT", sim.error, 30, undefined, { lane: laneSel.lane });
            throw new HttpError(409, sim.error);
        }

        // Single-flight send with strict nonce discipline
        await nonceGate.acquire();
        const submittedAtMs = Date.now();
        try {
            await setStatus(execution.id, { status: "SENT" });
            await pushEvent(
                execution.id,
                "SUBMIT",
                `Submitting ${funcName}() via ${laneSel.lane} lane`,
                40,
                undefined,
                { lane: laneSel.lane }
            );

            const tx = await laneSel.wallet.sendTransaction({
                to: contract.target as string, // ethers v6
                data: calldata
            });

            // persist txHash + submit time inside routeJson.timings and lane meta to top-level fields
            const baseJson1 = (execution as any).routeJson ?? {};
            await prisma.execution.update({
                where: { id: execution.id },
                data: {
                    txHash: tx.hash,
                    relayKind: (laneSel.lane === "private" ? "PRIVATE" : "PUBLIC") as any,
                    relayEndpoint: laneSel.endpoint ?? null,
                    fallbackReason: laneSel.fallbackReason ?? null,
                    routeJson: { set: { ...baseJson1, timings: { ...(baseJson1.timings || {}), submitAtMs: submittedAtMs } } } as any
                } as any
            });

            const rcpt = await tx.wait();
            const confirmedAtMs = Date.now();
            const latencyMs = Math.max(0, confirmedAtMs - submittedAtMs);

            // Compare as number to avoid bigint union issues
            const ok = Number(rcpt?.status ?? 0) === 1;
            if (!ok) {
                // save latency into routeJson.timings and top-level fillLatencyMs
                const cur = await prisma.execution.findUnique({ where: { id: execution.id }, select: { routeJson: true } });
                const baseJson2 = ((cur?.routeJson as any) ?? {});
                await setStatus(execution.id, {
                    status: "REVERTED",
                    blockNumber: Number(rcpt?.blockNumber ?? 0),
                    message: "reverted",
                    fillLatencyMs: latencyMs,
                    routeJson: { set: { ...baseJson2, timings: { ...(baseJson2.timings || {}), fillLatencyMs: latencyMs } } } as any
                } as any);
                await pushEvent(execution.id, "REVERT", "Execution reverted", undefined, tx.hash, { latencyMs, lane: laneSel.lane });
                return await prisma.execution.findUnique({ where: { id: execution.id } });
            }

            // Parse profit from Executed event (best-effort)
            let profitWei: bigint = 0n;
            for (const lg of (rcpt?.logs as Log[] ?? [])) {
                try {
                    const parsed = contract.interface.parseLog(lg);
                    if (parsed?.name === "Executed") {
                        profitWei = BigInt(parsed.args?.profit?.toString() ?? "0");
                        break;
                    }
                } catch { /* ignore non-matching logs */ }
            }

            // save latency into routeJson.timings and mark confirmed
            const cur = await prisma.execution.findUnique({ where: { id: execution.id }, select: { routeJson: true } });
            const baseJson3 = ((cur?.routeJson as any) ?? {});
            await setStatus(execution.id, {
                status: "CONFIRMED",
                blockNumber: Number(rcpt?.blockNumber ?? 0),
                gasUsed: (rcpt as any)?.gasUsed ?? null,          // bigint | null
                gasPriceWei: (rcpt as any)?.gasPrice ?? null,     // bigint | null
                pnlWei: profitWei as any,
                pnlUsd: opp.netProfitUsd as any,
                fillLatencyMs: latencyMs,
                message: "confirmed",
                routeJson: { set: { ...baseJson3, timings: { ...(baseJson3.timings || {}), fillLatencyMs: latencyMs } } } as any
            } as any);
            await pushEvent(execution.id, "CONFIRM", `Confirmed: ${tx.hash}`, undefined, tx.hash, { latencyMs, lane: laneSel.lane });
            await pushEvent(execution.id, "DONE", "Execution complete", 100, undefined, { lane: laneSel.lane });

            // Profit routing (if any)
            if (profitWei > 0n) {
                try {
                    await sweepProfitAndRoute({
                        tokenA: opp.tokenA,
                        profitWei,
                        profitUsd: Number(opp.netProfitUsd ?? 0),
                        reason: "post-exec routing",
                    });
                } catch (e) {
                    logger.warn({ err: e }, "sweepProfitAndRoute failed (non-fatal)");
                }
            }

            // Return final snapshot
            return await prisma.execution.findUnique({ where: { id: execution.id } });
        } catch (e: any) {
            const msg = e?.shortMessage || e?.message || String(e);
            await setStatus(execution.id, {
                status: "REVERTED",
                message: msg,
                errorCode: "SEND_FAIL",
                fallbackReason: laneSel.fallbackReason ?? null
            } as any);
            await pushEvent(execution.id, "REVERT", msg, undefined, undefined, { lane: laneSel.lane });
            throw new HttpError(502, msg);
        } finally {
            nonceGate.release();
        }
    });

    if (sf.skipped) throw new HttpError(409, "duplicate-execution-singleflight");
    return sf.result!;
}