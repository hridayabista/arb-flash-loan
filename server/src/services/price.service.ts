// src/services/price.service.ts
import { prisma } from "../lib/prisma";
import { env } from "../config/env";
import { getChainlinkUsdPrice } from "../adapters/oracles/chainlink";
import { quoteUniV3 } from "../adapters/dex/uniV3Quoter";
import { quoteCamelotV2Path } from "../adapters/dex/camelotV2Quoter";
import { FEE_TIERS, QUOTE_AMOUNT_ETH_WEI } from "../config/constants";
import { ethers } from "ethers";
import { provider } from "../lib/ethers";

// Minimal factory/pool ABIs
const UNIV3_FACTORY_ABI = ["function getPool(address,address,uint24) view returns (address)"];
const UNIV3_POOL_ABI = [
    "function token0() view returns (address)",
    "function token1() view returns (address)",
    "function liquidity() view returns (uint128)",
    "function slot0() view returns (uint160 sqrtPriceX96,int24 tick,uint16 observationIndex,uint16 observationCardinality,uint16 observationCardinalityNext,uint8 feeProtocol,bool unlocked)",
];
const CAMELOT_FACTORY_ABI = ["function getPair(address,address) view returns (address)"];
const CAMELOT_PAIR_ABI = [
    "function token0() view returns (address)",
    "function token1() view returns (address)",
    "function getReserves() view returns (uint112 reserve0, uint112 reserve1, uint32 blockTimestampLast)",
];

function ratio(out: bigint | null, amountIn: bigint): number | null {
    if (out == null || out <= 0n) return null;
    return Number(out) / Number(amountIn);
}

function anchors(): string[] {
    return [env.USDC, env.USDCe, env.USDT, env.WETH].filter(Boolean) as string[];
}

async function chainlinkUsd(addr: string): Promise<number | null> {
    const a = addr.toLowerCase();
    if (a === env.USDC?.toLowerCase() || (env.USDCe && a === env.USDCe.toLowerCase()) || (env.USDT && a === env.USDT.toLowerCase())) {
        return 1;
    }
    if (a === env.WETH?.toLowerCase()) {
        const px = await getChainlinkUsdPrice("WETH").catch(() => null);
        return px ?? null;
    }
    return null;
}

async function uniV3PoolAddr(token: string, anchor: string, fee: number): Promise<string | null> {
    if (!env.UNIV3_FACTORY) return null;
    const f = new ethers.Contract(env.UNIV3_FACTORY, UNIV3_FACTORY_ABI, provider);
    const pool = await f.getPool(token, anchor, fee).catch(() => ethers.ZeroAddress);
    if (!pool || pool === ethers.ZeroAddress) return null;
    return String(pool).toLowerCase();
}

async function uniV3TVLusd(pool: string): Promise<number> {
    const c = new ethers.Contract(pool, UNIV3_POOL_ABI, provider);
    const [t0, t1, liq, s0] = await Promise.all([
        c.token0(),
        c.token1(),
        c.liquidity(),
        c.slot0(),
    ]);
    const token0 = String(t0).toLowerCase();
    const token1 = String(t1).toLowerCase();
    const sqrtPriceX96 = s0[0] as bigint;
    const Q96 = 2n ** 96n;
    if (sqrtPriceX96 === 0n) return 0;
    const amount0Wei = (BigInt(liq) * Q96) / sqrtPriceX96;
    const amount1Wei = (BigInt(liq) * sqrtPriceX96) / Q96;

    const dec0 = token0 === env.USDC?.toLowerCase() || token0 === env.USDCe?.toLowerCase() || token0 === env.USDT?.toLowerCase() ? 6 :
        token0 === env.WETH?.toLowerCase() ? 18 : 18;
    const dec1 = token1 === env.USDC?.toLowerCase() || token1 === env.USDCe?.toLowerCase() || token1 === env.USDT?.toLowerCase() ? 6 :
        token1 === env.WETH?.toLowerCase() ? 18 : 18;

    const amount0 = Number(amount0Wei) / 10 ** dec0;
    const amount1 = Number(amount1Wei) / 10 ** dec1;

    const usd0 = await chainlinkUsd(token0);
    const usd1 = await chainlinkUsd(token1);

    let tvl = 0;
    if (usd0) tvl += amount0 * usd0;
    if (usd1) tvl += amount1 * usd1;
    return tvl || 0;
}

async function camelotPairAddr(token: string, anchor: string): Promise<string | null> {
    if (!env.CAMELOT_V2_FACTORY) return null;
    const f = new ethers.Contract(env.CAMELOT_V2_FACTORY, CAMELOT_FACTORY_ABI, provider);
    const pair = await f.getPair(token, anchor).catch(() => ethers.ZeroAddress);
    if (!pair || pair === ethers.ZeroAddress) return null;
    return String(pair).toLowerCase();
}

async function camelotTVLusd(pair: string): Promise<number> {
    const c = new ethers.Contract(pair, CAMELOT_PAIR_ABI, provider);
    const [t0, t1, r] = await Promise.all([c.token0(), c.token1(), c.getReserves()]);
    const token0 = String(t0).toLowerCase();
    const token1 = String(t1).toLowerCase();
    const dec0 = token0 === env.USDC?.toLowerCase() || token0 === env.USDCe?.toLowerCase() || token0 === env.USDT?.toLowerCase() ? 6 :
        token0 === env.WETH?.toLowerCase() ? 18 : 18;
    const dec1 = token1 === env.USDC?.toLowerCase() || token1 === env.USDCe?.toLowerCase() || token1 === env.USDT?.toLowerCase() ? 6 :
        token1 === env.WETH?.toLowerCase() ? 18 : 18;
    const r0 = Number(r.reserve0) / 10 ** dec0;
    const r1 = Number(r.reserve1) / 10 ** dec1;
    const usd0 = await chainlinkUsd(token0);
    const usd1 = await chainlinkUsd(token1);
    let tvl = 0;
    if (usd0) tvl += r0 * usd0;
    if (usd1) tvl += r1 * usd1;
    return tvl || 0;
}

/** Primary + depth-weighted DEX VWAP fallback. */
function computeConfidenceFromCandidates(cands: { price: number; weight: number }[], vwap: number): number {
    if (!cands.length || !isFinite(vwap) || vwap <= 0) return 0.0;
    const totalW = cands.reduce((a, c) => a + (c.weight || 0), 0);
    const depthConf = Math.min(1, totalW / 2_000_000);
    const mean = vwap;
    const wvar = cands.reduce((a, c) => a + (c.weight * Math.pow((c.price - mean), 2)), 0) / (totalW || 1);
    const wstd = Math.sqrt(Math.max(0, wvar));
    const ratio = wstd / mean;
    const dispConf = Math.max(0, 1 - Math.min(0.5, ratio * 5));
    const nBonus = Math.min(0.10, Math.max(0, cands.length - 1) * 0.02);
    const raw = 0.2 + 0.7 * depthConf * dispConf + nBonus;
    return Math.max(0, Math.min(0.99, Math.round(raw * 10000) / 10000));
}

/**
 * Returns latest snapshot age (seconds) for a token. If none, returns Infinity.
 */
export async function getLatestUsdSnapshotAgeSec(address: string): Promise<number> {
    const token = await prisma.token.findUnique({
        where: { address: address.toLowerCase() },
        select: { id: true }
    });
    if (!token) return Number.POSITIVE_INFINITY;

    const snap = await prisma.priceSnapshot.findFirst({
        where: { tokenId: token.id },
        orderBy: { at: "desc" },
        select: { at: true }
    });
    if (!snap?.at) return Number.POSITIVE_INFINITY;

    const ageMs = Date.now() - new Date(snap.at).getTime();
    return Math.max(0, Math.floor(ageMs / 1000));
}

/**
 * Hard freshness guard: ensure each given token has a ≤ maxAgeSec USD snapshot.
 * If stale/missing, attempts to refresh via getUsdPriceAndSnapshot.
 * Returns a map of address -> { fresh, ageSec } after enforcement.
 */
export async function ensureFreshUsdSnapshots(
    addresses: string[],
    maxAgeSec: number
): Promise<Record<string, { fresh: boolean; ageSec: number }>> {
    const out: Record<string, { fresh: boolean; ageSec: number }> = {};
    const maxAge = Math.max(1, Math.floor(maxAgeSec || 30));

    for (const raw of addresses) {
        const addr = raw.toLowerCase();

        // Check current age
        let ageSec = await getLatestUsdSnapshotAgeSec(addr).catch(() => Number.POSITIVE_INFINITY);

        // If missing or stale, try to refresh once
        if (!Number.isFinite(ageSec) || ageSec > maxAge) {
            try {
                await getUsdPriceAndSnapshot(addr);
            } catch {
                // ignore; we will re-check
            }
            ageSec = await getLatestUsdSnapshotAgeSec(addr).catch(() => Number.POSITIVE_INFINITY);
        }

        out[addr] = { fresh: Number.isFinite(ageSec) && ageSec <= maxAge, ageSec: Number.isFinite(ageSec) ? ageSec : Number.MAX_SAFE_INTEGER };
    }

    return out;
}

export async function getUsdPriceAndSnapshot(
    address: string
): Promise<{ priceUsd: number | null; source: "CHAINLINK" | "ROUTER_MID" }> {
    const tokenAddr = address.toLowerCase();
    const token = await prisma.token.findUnique({ where: { address: tokenAddr }, select: { id: true, symbol: true } });
    if (!token) throw new Error("token not found");
    const tokenId = token.id;

    // 1) Chainlink primary
    const chainlinkPrice = token.symbol ? await getChainlinkUsdPrice(token.symbol).catch(() => null) : null;
    if (chainlinkPrice && chainlinkPrice > 0) {
        await prisma.priceSnapshot.create({ data: { tokenId, priceUsd: chainlinkPrice, source: "CHAINLINK", confidence: 0.99 } as any });
        return { priceUsd: chainlinkPrice, source: "CHAINLINK" };
    }

    // 2) Fallback: depth-weighted VWAP across UniV3 (fees) and Camelot pairs vs anchors
    const A = anchors();
    const candidates: { price: number; weight: number }[] = [];

    // UniV3 direct token→anchor mid (via quoter) + weight by TVL
    for (const anchor of A) {
        for (const fee of (FEE_TIERS as unknown as number[])) {
            const out = await quoteUniV3(tokenAddr, anchor, fee, QUOTE_AMOUNT_ETH_WEI).catch(() => null);
            const pxTA = ratio(out, QUOTE_AMOUNT_ETH_WEI); // anchor per token
            if (pxTA == null) continue;

            const anchorUsd = await chainlinkUsd(anchor);
            if (!anchorUsd) continue;
            const priceUsd = pxTA * anchorUsd;

            const pool = await uniV3PoolAddr(tokenAddr, anchor, fee).catch(() => null);
            if (!pool) continue;
            const tvl = await uniV3TVLusd(pool).catch(() => 0);
            if (tvl <= 0) continue;

            candidates.push({ price: priceUsd, weight: tvl });
        }
    }

    // Camelot v2 token→anchor (1 hop) + weight by TVL
    for (const anchor of A) {
        const path = [tokenAddr, anchor];
        const out = await quoteCamelotV2Path(path, QUOTE_AMOUNT_ETH_WEI).catch(() => null);
        const pxTA = ratio(out, QUOTE_AMOUNT_ETH_WEI);
        if (pxTA == null) continue;
        const anchorUsd = await chainlinkUsd(anchor);
        if (!anchorUsd) continue;
        const priceUsd = pxTA * anchorUsd;

        const pair = await camelotPairAddr(tokenAddr, anchor).catch(() => null);
        if (!pair) continue;
        const tvl = await camelotTVLusd(pair).catch(() => 0);
        if (tvl <= 0) continue;

        candidates.push({ price: priceUsd, weight: tvl });
    }

    if (candidates.length === 0) {
        return { priceUsd: null, source: "ROUTER_MID" };
    }
    const totalW = candidates.reduce((a, c) => a + c.weight, 0);
    const vwap = candidates.reduce((a, c) => a + (c.price * (c.weight / totalW)), 0);

    const conf = computeConfidenceFromCandidates(candidates, vwap);
    await prisma.priceSnapshot.create({ data: { tokenId, priceUsd: vwap, source: "ROUTER_MID", confidence: conf } as any });
    return { priceUsd: vwap, source: "ROUTER_MID" };
}
