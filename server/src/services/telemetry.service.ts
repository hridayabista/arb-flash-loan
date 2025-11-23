import { prisma } from "../lib/prisma";
import { env } from "../config/env";
import { inc, setGaugeIfFinite } from "../metrics";

/**
 * Lists tokens eligible for quoting (hygiene):
 *  - enabled & not paused
 *  - NOT in BLOCK list
 *  - at least one pool meeting: min depth USD, min age days, min obs (for UniV3)
 */
export async function listQuoteableTokens() {
    const minDepth = env.MIN_LIQ_USD;
    const minAgeDays = env.MIN_POOL_AGE_DAYS;
    const minObs = env.MIN_OBS_CARDINALITY;

    const blocked = await prisma.tokenList.findMany({
        where: { kind: "BLOCK" },
        select: { tokenId: true },
    });
    const blockedIds = new Set(blocked.map((b) => b.tokenId));

    const tokens = await prisma.token.findMany({
        where: { chainId: env.CHAIN_ID, enabled: true, paused: false },
        select: { id: true, address: true, symbol: true, decimals: true },
    });

    const now = Date.now();
    const out: { id: string; address: string; symbol: string; decimals: number }[] = [];

    for (const t of tokens) {
        if (blockedIds.has(t.id)) continue;

        const pools = await prisma.pool.findMany({
            where: { chainId: env.CHAIN_ID, OR: [{ token0: t.address }, { token1: t.address }] },
            select: { dex: true, liquidityUsd: true, meta: true },
        });

        const ok = pools.some((p) => {
            const tvl = Number(p.liquidityUsd ?? 0);
            const createdAtChain = (p.meta as any)?.createdAtChain
                ? new Date((p.meta as any).createdAtChain)
                : null;
            const ageDays = createdAtChain ? (now - createdAtChain.getTime()) / 86_400_000 : 999;
            const obsOk =
                p.dex === "UNIV3" ? (((p.meta as any)?.observationCardinality || 0) >= minObs) : true;
            return tvl >= minDepth && ageDays >= minAgeDays && obsOk;
        });

        if (!ok) continue;
        out.push(t);
    }

    return out;
}

/**
 * Ensures every quoteable token has a fresh (≤ freshnessSec) price snapshot.
 * Uses your existing price service (it persists snapshots).
 */
export async function ensureFreshPrices(freshnessSec: number) {
    const since = new Date(Date.now() - freshnessSec * 1000);
    const quoteables = await listQuoteableTokens();

    const idByAddr = new Map(quoteables.map((t) => [t.address.toLowerCase(), t.id]));

    for (const t of quoteables) {
        const last = await prisma.priceSnapshot.findFirst({
            where: { tokenId: idByAddr.get(t.address.toLowerCase())! },
            orderBy: { at: "desc" },
        });
        if (last && last.at >= since) continue;

        // call your price service (address-only signature)
        const { getUsdPriceAndSnapshot } = await import("./price.service");
        await getUsdPriceAndSnapshot(t.address).catch(() => null);
    }
}

/**
 * Recomputes rolling volumes & recent reserve delta (bp) from PoolSnapshot history.
 * Also emits Prometheus gauges/counters for reserve jumps.
 */
export async function recomputeRollingVolumes() {
    const since1h = new Date(Date.now() - 3_600_000);
    const since24h = new Date(Date.now() - 86_400_000);

    const pools = await prisma.pool.findMany({ select: { id: true, meta: true } });

    for (const p of pools) {
        const snaps = await prisma.poolSnapshot.findMany({
            where: { poolId: p.id, at: { gte: since24h } },
            orderBy: { at: "asc" },
            select: { reserve0Wei: true, price0in1: true, liquidityUsd: true, at: true },
        });
        if (snaps.length < 2) continue;

        let vol24 = 0;
        let vol1 = 0;

        for (let i = 1; i < snaps.length; i++) {
            const a = snaps[i - 1];
            const b = snaps[i];
            const d0 = Number((b.reserve0Wei ?? 0n) - (a.reserve0Wei ?? 0n));
            const px = Number(b.price0in1 ?? a.price0in1 ?? 0);
            const usdDelta = Math.abs(d0) * px; // approximate
            vol24 += usdDelta;
            if (b.at >= since1h) vol1 += usdDelta;
        }

        const firstUsd = Number(snaps[0].liquidityUsd ?? 0);
        const lastUsd = Number(snaps[snaps.length - 1].liquidityUsd ?? 0);
        const deltaBp = firstUsd > 0 ? Math.round(((lastUsd - firstUsd) / firstUsd) * 10_000) : 0;

        // Prometheus: last computed reserve delta (bps) and jump counters
        setGaugeIfFinite("reserve_delta_last_bps", deltaBp);
        if (Math.abs(deltaBp) >= 50 && Math.abs(deltaBp) < 200) inc("reserve_jump_soft_total", 1);
        if (Math.abs(deltaBp) >= 200) inc("reserve_jump_hard_total", 1);

        const prevMeta: Record<string, any> =
            p.meta && typeof p.meta === "object" && !Array.isArray(p.meta) ? (p.meta as any) : {};

        await prisma.pool.update({
            where: { id: p.id },
            data: {
                meta: {
                    ...prevMeta,
                    rollingVolUsd1h: vol1,
                    rollingVolUsd24h: vol24,
                    recentReserveDeltaBp: deltaBp,
                } as any,
            },
        });
    }
}
