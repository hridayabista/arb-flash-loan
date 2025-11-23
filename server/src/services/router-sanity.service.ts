import { ethers, JsonRpcProvider } from "ethers";
import { env } from "../config/env";
import { provider as defaultProvider } from "../lib/ethers";
import { prisma } from "../lib/prisma";
import { inc, setGauge } from "../metrics";

// Minimal ABIs to probe ownership and paused status (if contracts expose them)
const OWNABLE_ABI = ["function owner() view returns (address)"];
const PAUSABLE_ABI = ["function paused() view returns (bool)"];
const KEEPER_ABI = ["function keeper() view returns (address)"]; // optional on your FlashExec

type Expectation = {
    label: string;           // metric-safe label
    address: string;         // chain address
    expectedCodeHash?: string | null; // keccak256(bytecode) — optional
    expectedOwner?: string | null;    // address — optional
    shouldBeUnpaused?: boolean;       // default true
    altOwnerFn?: "owner" | "keeper";  // when owner() is not present
};

function mname(x: string) {
    // turn label into metric-safe suffix
    return x.toLowerCase().replace(/[^a-z0-9]+/g, "_");
}

async function getCodeHash(p: JsonRpcProvider, addr: string): Promise<string | null> {
    try {
        const code = await p.getCode(addr);
        if (!code || code === "0x") return null;
        return ethers.keccak256(code);
    } catch {
        return null;
    }
}

async function callOwnerLike(p: JsonRpcProvider, addr: string, which: "owner" | "keeper"): Promise<string | null> {
    const iface = new ethers.Interface(which === "owner" ? OWNABLE_ABI : KEEPER_ABI);
    try {
        const data = iface.encodeFunctionData(which, []);
        const out = await p.call({ to: addr, data });
        const [owner] = iface.decodeFunctionResult(which, out);
        return String(owner).toLowerCase();
    } catch {
        return null;
    }
}

async function callPaused(p: JsonRpcProvider, addr: string): Promise<boolean | null> {
    const iface = new ethers.Interface(PAUSABLE_ABI);
    try {
        const data = iface.encodeFunctionData("paused", []);
        const out = await p.call({ to: addr, data });
        const [paused] = iface.decodeFunctionResult("paused", out);
        return !!paused;
    } catch {
        return null;
    }
}

/**
 * Load expectations from JSON (defaults) + env overrides (when set).
 * JSON is used to seed addresses/expectations for Arbitrum; each can be blank/null to skip a check.
 */
function loadExpectations(): Expectation[] {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const defaults: any = require("../config/arbitrum.addresses.json");

    const out: Expectation[] = [];

    const add = (key: string, def: any) => {
        const label = def?.label || key;
        const envOverride =
            (key === "UNISWAP_V3_FACTORY" && env.UNIV3_FACTORY) ||
            (key === "UNISWAP_V3_QUOTER" && env.UNIV3_QUOTER) ||
            (key === "CAMELOT_V2_ROUTER" && env.CAMELOT_V2_ROUTER) ||
            (key === "CAMELOT_V2_FACTORY" && env.CAMELOT_V2_FACTORY) ||
            (key === "AAVE_V3_POOL" && env.AAVE_V3_POOL) ||
            (key === "BALANCER_VAULT" && env.BALANCER_VAULT) ||
            (key === "FLASH_EXEC" && env.FLASH_ARBITRUM) || "";

        const address = (envOverride || def?.address || "").toString().trim();
        if (!address) return;

        out.push({
            label,
            address,
            expectedCodeHash: def?.expectedCodeHash ?? null,
            expectedOwner: def?.expectedOwner ?? null,
            shouldBeUnpaused: def?.shouldBeUnpaused !== false,
            altOwnerFn: def?.altOwnerFn || undefined
        });
    };

    add("UNISWAP_V3_FACTORY", defaults.UNISWAP_V3_FACTORY);
    add("UNISWAP_V3_QUOTER", defaults.UNISWAP_V3_QUOTER);
    add("CAMELOT_V2_ROUTER", defaults.CAMELOT_V2_ROUTER);
    add("CAMELOT_V2_FACTORY", defaults.CAMELOT_V2_FACTORY);
    add("AAVE_V3_POOL", defaults.AAVE_V3_POOL);
    add("BALANCER_VAULT", defaults.BALANCER_VAULT);
    add("FLASH_EXEC", defaults.FLASH_EXEC);

    return out;
}

export async function checkRoutersSanity(): Promise<void> {
    inc("router_sanity_checks_total", 1);

    const p = defaultProvider;
    const expectations = loadExpectations();

    for (const exp of expectations) {
        const label = mname(exp.label);
        let ok = true;

        // 1) Code hash
        const actualHash = await getCodeHash(p, exp.address);
        const codeHashMatch =
            !exp.expectedCodeHash || !actualHash
                ? true // skip when no expectation or code not retrievable
                : actualHash.toLowerCase() === exp.expectedCodeHash.toLowerCase();

        // 2) Owner/keeper (optional)
        let ownerMatch = true;
        if (exp.expectedOwner) {
            const fn = exp.altOwnerFn || "owner";
            const owner = await callOwnerLike(p, exp.address, fn as "owner" | "keeper");
            ownerMatch = !!owner && owner === exp.expectedOwner.toLowerCase();
            setGauge(`router_owner_match_${label}`, ownerMatch ? 1 : 0);
        }

        // 3) Paused flag (if contract supports it)
        let pausedOk = true;
        if (exp.shouldBeUnpaused !== undefined) {
            const paused = await callPaused(p, exp.address);
            // If paused() is unsupported (null), don't fail the check but reflect with gauge = 0.5
            if (paused === null) {
                setGauge(`router_paused_${label}`, 0.5);
            } else {
                setGauge(`router_paused_${label}`, paused ? 1 : 0);
                pausedOk = exp.shouldBeUnpaused ? paused === false : true;
            }
        }

        setGauge(`router_codehash_match_${label}`, codeHashMatch ? 1 : 0);

        ok = codeHashMatch && ownerMatch && pausedOk;
        setGauge(`router_sanity_ok_${label}`, ok ? 1 : 0);
        if (!ok) inc("router_sanity_fail_total", 1);
    }

    // Optionally reflect the global paused state (from settings) as a gauge for dashboards
    try {
        const s = await prisma.setting.findFirst({ where: { chainId: env.CHAIN_ID } });
        if (s) setGauge("platform_paused", s.paused ? 1 : 0);
    } catch {
        /* ignore */
    }
}
