import { prisma } from "../lib/prisma";
import { env } from "../config/env";
async function getActiveWeights() { const rc = await prisma.riskConfig.findFirst({ where: { active: true }, orderBy: { createdAt: 'desc' as any } }).catch(() => null as any); return rc?.weights || null; }
import { getChainlinkUsdPrice } from "../adapters/oracles/chainlink";
import { quoteUniV3 } from "../adapters/dex/uniV3Quoter";
import {
    RISK_BUCKETS,
    GAS_SPIKE_SOFT,
    GAS_SPIKE_HARD,
    REVERT_SOFT,
    REVERT_HARD,
    ORACLE_DIVERGENCE_SOFT_BPS,
    ORACLE_DIVERGENCE_HARD_BPS,
    IMPACT_SOFT_BPS,
    IMPACT_HARD_BPS,
    QUOTE_PROBE_WEI_SMALL,
    QUOTE_PROBE_WEI_LARGE,
} from "../config/constants";
import { getGasQuote } from "./gas-oracle";

export type RiskLevel = "LOW" | "MEDIUM" | "HIGH";

export type RiskBreakdown = {
    oracleDexDivergenceBps?: number;
    gasSpikeRatio?: number;
    recentRevertRate?: number;   // now a rolling rate (1h/6h/24h blend)
    priceImpactBps?: number;

    // NEW: pool-aware diagnostics (if indexed in DB)
    poolAgeDays?: number;
    poolReserveDeltaBps?: number;          // last snapshot vs previous
    poolObsCardinalityChanged?: boolean;   // UniV3 obs cardinality jump
};

export type RiskAssessment = {
    score: number;               // 0..100 (lower = safer)
    level: RiskLevel;
    breakdown: RiskBreakdown;
    slippageBps: number;         // suggested base slippage for scanner to clamp
    minProfitUsd: number;        // suggested floor
};

function clamp(n: number, lo: number, hi: number) { return Math.max(lo, Math.min(hi, n)); }
function bucketFromScore(score: number): RiskLevel {
    if (score <= 30) return "LOW";
    if (score <= 60) return "MEDIUM";
    return "HIGH";
}
/** Map a value against soft/hard thresholds to a 0..100 penalty. */
function ramp(value: number, soft: number, hard: number) {
    if (value <= soft) return 0;
    if (value >= hard) return 100;
    return (100 * (value - soft)) / (hard - soft);
}

// Local thresholds for pool signals (keep simple; tune later)
const RESERVE_DELTA_SOFT_BPS = 50;   // 0.50%
const RESERVE_DELTA_HARD_BPS = 200;  // 2.00%
const POOL_AGE_SOFT_DAYS = 30;       // under 30d => small penalty
const POOL_AGE_HARD_DAYS = 3;        // under 3d  => big penalty

function sortAddrs(a: string, b: string): [string, string] {
    const A = a.toLowerCase(), B = b.toLowerCase();
    return A < B ? [A, B] : [B, A];
}

/**
 * Compute a rolling revert rate blending multiple windows (1h/6h/24h).
 * Windows without data are skipped; weights renormalize automatically.
 */
async function getRollingRevertRate(): Promise<number> {
    const now = Date.now();
    const windows: Array<{ label: string; ms: number; weight: number }> = [
        { label: "1h", ms: 1 * 60 * 60 * 1000, weight: 0.50 },
        { label: "6h", ms: 6 * 60 * 60 * 1000, weight: 0.30 },
        { label: "24h", ms: 24 * 60 * 60 * 1000, weight: 0.20 }
    ];

    let weighted = 0;
    let wsum = 0;

    for (const w of windows) {
        const since = new Date(now - w.ms);
        const [total, reverted] = await Promise.all([
            prisma.execution.count({ where: { createdAt: { gte: since } } }),
            prisma.execution.count({ where: { createdAt: { gte: since }, status: "REVERTED" as any } })
        ]);

        if (total > 0) {
            const rate = reverted / total; // 0..1
            weighted += rate * w.weight;
            wsum += w.weight;
        }
    }

    if (wsum === 0) return 0;
    return weighted / wsum;
}

/**
 * First-pass risk assessment using:
 * - oracle–DEX divergence for tokenB-USD (bps)
 * - gas spike ratio
 * - rolling revert rate (1h/6h/24h blend)
 * - price impact proxy (small vs large quote)
 * - (optional) pool age (days)
 * - (optional) reserve delta since previous snapshot & obs cardinality change
 */
export async function assessRisk(params: {
    tokenA: string;
    tokenB: string;
    feeAB: number;
}): Promise<RiskAssessment> {
    const { tokenA, tokenB, feeAB } = params;
    const breakdown: RiskBreakdown = {};

    // 1) oracle–DEX divergence on tokenB-USD
    let divBps = 0;
    try {
        const tokenBRow = await prisma.token.findFirst({
            where: { chainId: env.CHAIN_ID, address: tokenB.toLowerCase() },
            select: { symbol: true },
        });
        const cl = tokenBRow?.symbol ? await getChainlinkUsdPrice(tokenBRow.symbol) : null;

        const outUSDC = await quoteUniV3(
            tokenB, env.USDC, 500, QUOTE_PROBE_WEI_SMALL
        ).catch(() => null);

        if (cl && outUSDC && outUSDC > 0n) {
            const dexUsd = Number(outUSDC) / Number(QUOTE_PROBE_WEI_SMALL); // ≈ USDC per tokenB
            const diff = Math.abs(dexUsd - cl) / cl;
            divBps = Math.round(diff * 10_000);
            breakdown.oracleDexDivergenceBps = divBps;
        }
    } catch { /* ignore */ }

    // 2) gas spike ratio (maxFee vs legacy as a crude signal)
    let spike = 1;
    try {
        const gas = await getGasQuote();
        const legacy = Number(gas.legacyWei || 0n) || 1;
        const maxFee = Number(gas.maxFeeWei || gas.legacyWei || 0n) || legacy;
        spike = maxFee / legacy;
        breakdown.gasSpikeRatio = spike;
    } catch { /* ignore */ }

    // 3) rolling revert rate (1h/6h/24h blend)
    let revertRate = 0;
    try {
        revertRate = await getRollingRevertRate();
        breakdown.recentRevertRate = revertRate;
    } catch { /* ignore */ }

    // 4) price impact proxy: small vs large quote A->B (same pool fee)
    let impactBps = 0;
    try {
        const [outSmall, outLarge] = await Promise.all([
            quoteUniV3(tokenA, tokenB, feeAB, QUOTE_PROBE_WEI_SMALL).catch(() => null),
            quoteUniV3(tokenA, tokenB, feeAB, QUOTE_PROBE_WEI_LARGE).catch(() => null),
        ]);
        if (outSmall && outLarge && outSmall > 0n && outLarge > 0n) {
            const pxSmall = Number(outSmall) / Number(QUOTE_PROBE_WEI_SMALL);
            const pxLarge = Number(outLarge) / Number(QUOTE_PROBE_WEI_LARGE);
            const drop = Math.max(0, (pxSmall - pxLarge) / pxSmall);
            impactBps = Math.round(drop * 10_000);
            breakdown.priceImpactBps = impactBps;
        }
    } catch { /* ignore */ }

    // 5) pool age & 6) reserve delta / obs changes — if we have the pool in DB
    try {
        const [t0, t1] = sortAddrs(tokenA, tokenB);
        const pool = await prisma.pool.findFirst({
            where: { chainId: env.CHAIN_ID, dex: "UNIV3", token0: t0, token1: t1, fee: feeAB },
            select: { id: true, createdAt: true },
        });
        if (pool) {
            const ageMs = Date.now() - new Date(pool.createdAt).getTime();
            const ageDays = ageMs / (24 * 60 * 60 * 1000);
            breakdown.poolAgeDays = Math.max(0, Math.round(ageDays));

            const snaps = await prisma.poolSnapshot.findMany({
                where: { poolId: pool.id },
                orderBy: { at: "desc" },
                take: 2,
                select: { liquidityUsd: true, reserve0Wei: true, reserve1Wei: true, meta: true },
            });

            if (snaps.length >= 2) {
                const [s0, s1] = snaps; // s0 newer
                const obs0 = Number((s0.meta as any)?.observationCardinality ?? 0);
                const obs1 = Number((s1.meta as any)?.observationCardinality ?? 0);
                breakdown.poolObsCardinalityChanged = obs0 !== 0 && obs1 !== 0 && obs0 !== obs1;

                const liq0 = s0.liquidityUsd != null ? Number(s0.liquidityUsd) : null;
                const liq1 = s1.liquidityUsd != null ? Number(s1.liquidityUsd) : null;

                if (liq0 != null && liq1 != null && liq1 > 0) {
                    const delta = Math.abs(liq0 - liq1) / liq1;
                    breakdown.poolReserveDeltaBps = Math.round(delta * 10_000);
                }
            }
        }
    } catch { /* ignore */ }

    // Scoring
    const pOracle = clamp(ramp(divBps, ORACLE_DIVERGENCE_SOFT_BPS, ORACLE_DIVERGENCE_HARD_BPS), 0, 100);
    const pGas = clamp(ramp(spike, GAS_SPIKE_SOFT, GAS_SPIKE_HARD), 0, 100);
    const pRevert = clamp(ramp(revertRate, REVERT_SOFT, REVERT_HARD), 0, 100);
    const pImpact = clamp(ramp(impactBps, IMPACT_SOFT_BPS, IMPACT_HARD_BPS), 0, 100);

    // Optional pool penalties if available
    let pReserve = 0, pAge = 0;
    if (typeof breakdown.poolReserveDeltaBps === "number") {
        pReserve = clamp(
            ramp(breakdown.poolReserveDeltaBps, RESERVE_DELTA_SOFT_BPS, RESERVE_DELTA_HARD_BPS),
            0, 100
        );
    }
    if (typeof breakdown.poolAgeDays === "number") {
        // Younger pools = riskier. Penalize if age < SOFT/HARD.
        const age = breakdown.poolAgeDays;
        // invert: map small age to big penalty
        const invAge = Math.max(0, POOL_AGE_SOFT_DAYS - age);
        const invHard = Math.max(0, POOL_AGE_HARD_DAYS - age);
        // If age >= soft, penalty = 0. If age <= hard, penalty ≈ 100.
        pAge = age >= POOL_AGE_SOFT_DAYS ? 0
            : clamp(ramp(invAge, 0, POOL_AGE_SOFT_DAYS - POOL_AGE_HARD_DAYS), 0, 100);
        if (age <= POOL_AGE_HARD_DAYS) pAge = Math.max(pAge, 90);
    }

    // Combine — simple average of available factors
    const parts = [pOracle, pGas, pRevert, pImpact];
    if (pReserve > 0 || breakdown.poolReserveDeltaBps !== undefined) parts.push(pReserve);
    if (pAge > 0 || breakdown.poolAgeDays !== undefined) parts.push(pAge);

    const score = Math.round(parts.reduce((a, b) => a + b, 0) / parts.length);
    const level = bucketFromScore(score);

    const slippageBps = RISK_BUCKETS[level].slippageBps;
    const minProfitUsd = RISK_BUCKETS[level].minProfitUsd;

    return { score, level, breakdown, slippageBps, minProfitUsd };   
}                                                                                                                                                                                                                                                                                                                             