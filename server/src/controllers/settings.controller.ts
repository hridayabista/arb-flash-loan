import { Request, Response } from "express";
import { prisma } from "../lib/prisma";
import { env } from "../config/env";
import { provider } from "../lib/ethers";

function bad(res: Response, e: any) {
    const msg = e?.message || "internal error";
    const code = typeof e?.status === "number" ? e.status : 500;
    res.status(code).json({ ok: false, error: msg });
}

/** Ensure there is one Setting row for the current chain; create with defaults if missing */
async function ensureSettingsRow() {
    let s = await prisma.setting.findFirst({ where: { chainId: env.CHAIN_ID } });
    if (!s) {
        s = await prisma.setting.create({
            data: {
                chainId: env.CHAIN_ID,
                // rely on Prisma defaults in schema.prisma; only set required fields
                allowedRisksCsv: env.ALLOWED_RISKS_CSV,
                minProfitUsd: env.MIN_PROFIT_USD as any,
                sweepThresholdUsd: env.SWEEP_THRESHOLD_USD as any,
                quoteTtlMs: 1500,
                deadlineSecs: 45,
            },
        });
    }
    return s;
}

/** Convert Prisma types (Decimal/BigInt/Date) → JSON-friendly scalars */
function serializeSetting(s: any) {
    return {
        id: s.id,
        updatedAt: s.updatedAt instanceof Date ? s.updatedAt.toISOString() : s.updatedAt,
        chainId: s.chainId,

        paused: s.paused,
        lender: s.lender,

        allowedRisksCsv: s.allowedRisksCsv,
        minProfitUsd: s.minProfitUsd != null ? Number(s.minProfitUsd) : null,
        sweepThresholdUsd: s.sweepThresholdUsd != null ? Number(s.sweepThresholdUsd) : null,

        slippageLowBps: s.slippageLowBps,
        slippageMedBps: s.slippageMedBps,
        slippageHighBps: s.slippageHighBps,
        slippageMaxLowBps: s.slippageMaxLowBps,
        slippageMaxMedBps: s.slippageMaxMedBps,
        slippageMaxHighBps: s.slippageMaxHighBps,

        quoteTtlMs: s.quoteTtlMs,
        deadlineSecs: s.deadlineSecs,

        maxGasGwei: s.maxGasGwei,
        privateTx: s.privateTx,
        backrunOnly: s.backrunOnly,

        maxPendingSecs: s.maxPendingSecs,
        maxConsecFails: s.maxConsecFails,
        circuitConfig: s.circuitConfig ?? null,

        minEthBufferWei:
            typeof s.minEthBufferWei === "bigint" ? s.minEthBufferWei.toString() : s.minEthBufferWei,
        targetEthBufferWei:
            typeof s.targetEthBufferWei === "bigint" ? s.targetEthBufferWei.toString() : s.targetEthBufferWei,
        skimOnWinUsd: s.skimOnWinUsd != null ? Number(s.skimOnWinUsd) : null,
        rebalanceIntervalSec: s.rebalanceIntervalSec,
        maxSwapSlippageBps: s.maxSwapSlippageBps,

        extras: s.extras ?? null,
    };
}

/** GET /api/settings */
export async function getSettings(_req: Request, res: Response) {
    try {
        const s = await ensureSettingsRow();
        res.json({ ok: true, settings: serializeSetting(s) });
    } catch (e) {
        bad(res, e);
    }
}

/** PATCH /api/settings */
export async function patchSettings(req: Request, res: Response) {
    try {
        const s = await ensureSettingsRow();

        const body = req.body || {};
        const upd: any = {};

        // simple scalars
        if (typeof body.paused === "boolean") upd.paused = body.paused;

        if (typeof body.allowedRisksCsv === "string") upd.allowedRisksCsv = body.allowedRisksCsv;

        // lender enum ("BAL" | "AAVE")
        if (typeof body.lender === "string") {
            const v = String(body.lender).toUpperCase();
            if (v === "BAL" || v === "AAVE") upd.lender = v;
        }

        // decimals (numbers / strings OK)
        if (body.minProfitUsd != null) upd.minProfitUsd = Number(body.minProfitUsd);
        if (body.sweepThresholdUsd != null) upd.sweepThresholdUsd = Number(body.sweepThresholdUsd);
        if (body.skimOnWinUsd != null) upd.skimOnWinUsd = Number(body.skimOnWinUsd);

        // ints
        for (const k of [
            "slippageLowBps",
            "slippageMedBps",
            "slippageHighBps",
            "slippageMaxLowBps",
            "slippageMaxMedBps",
            "slippageMaxHighBps",
            "quoteTtlMs",
            "deadlineSecs",
            "maxGasGwei",
            "maxPendingSecs",
            "maxConsecFails",
            "rebalanceIntervalSec",
            "maxSwapSlippageBps",
        ]) {
            if (body[k] != null) upd[k] = Number(body[k]);
        }

        // booleans
        for (const k of ["privateTx", "backrunOnly"]) {
            if (typeof body[k] === "boolean") upd[k] = body[k];
        }

        // bigints (accept string or number)
        if (body.minEthBufferWei != null) upd.minEthBufferWei = BigInt(body.minEthBufferWei);
        if (body.targetEthBufferWei != null) upd.targetEthBufferWei = BigInt(body.targetEthBufferWei);

        // json
        if (body.circuitConfig != null) upd.circuitConfig = body.circuitConfig;
        if (body.extras != null) upd.extras = body.extras;

        const updated = await prisma.setting.update({ where: { id: s.id }, data: upd });
        res.json({ ok: true, settings: serializeSetting(updated) });
    } catch (e) {
        bad(res, e);
    }
}

/** GET /api/settings/runtime  (lightweight probe) */
export async function runtime(_req: Request, res: Response) {
    try {
        const s = await ensureSettingsRow();

        const [net, blockNumber, fee] = await Promise.all([
            provider.getNetwork().catch(() => ({ chainId: BigInt(env.CHAIN_ID), name: "arbitrum" } as any)),
            provider.getBlockNumber().catch(() => 0),
            provider.getFeeData().catch(() => null as any),
        ]);

        const gas = {
            gasPriceGwei: fee?.gasPrice ? Number(fee.gasPrice) / 1e9 : null,
            maxFeeGwei: fee?.maxFeePerGas ? Number(fee.maxFeePerGas) / 1e9 : null,
            maxPrioGwei: fee?.maxPriorityFeePerGas ? Number(fee.maxPriorityFeePerGas) / 1e9 : null,
        };

        const codeAtFlash =
            env.FLASH_ARBITRUM ? await provider.getCode(env.FLASH_ARBITRUM).catch(() => "0x") : "0x";

        res.json({
            ok: true,
            chainId: Number(net.chainId ?? env.CHAIN_ID),
            networkName: (net as any).name || "arbitrum",
            blockNumber,
            rpcUrl: process.env.RPC_URL_ARBITRUM || "(unset)",
            flashExecArb: {
                address: env.FLASH_ARBITRUM || null,
                deployed: !!(env.FLASH_ARBITRUM && codeAtFlash && codeAtFlash !== "0x"),
            },
            gas,
            settings: serializeSetting(s),
            addresses: {
                WETH: env.WETH,
                USDC: env.USDC,
                UNIV3_QUOTER: env.UNIV3_QUOTER,
                CAMELOT_V2_ROUTER: env.CAMELOT_V2_ROUTER,
                AAVE_V3_POOL: env.AAVE_V3_POOL,
                BALANCER_VAULT: env.BALANCER_VAULT,
            },
        });
    } catch (e) {
        bad(res, e);
    }
}

// optional aliases
export { getSettings as get, patchSettings as patch };