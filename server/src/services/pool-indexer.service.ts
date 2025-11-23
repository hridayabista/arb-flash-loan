import { prisma } from "../lib/prisma";
import { env } from "../config/env";
import { provider } from "../lib/ethers";
import { ethers } from "ethers";

const IUniswapV3Pool = [
    "function token0() view returns (address)",
    "function token1() view returns (address)",
    "function liquidity() view returns (uint128)",
    "function slot0() view returns (uint160 sqrtPriceX96,int24 tick,uint16 observationIndex,uint16 observationCardinality,uint16 observationCardinalityNext,uint8 feeProtocol,bool unlocked)"
];
const ICamelotPair = [
    "function token0() view returns (address)",
    "function token1() view returns (address)",
    "function getReserves() view returns (uint112 reserve0,uint112 reserve1,uint32 blockTimestampLast)"
];

function toDec(amount: bigint, decimals: number) {
    return Number(amount) / 10 ** decimals;
}
function guessDecimals(addr: string) {
    const a = addr.toLowerCase();
    if (a === env.USDC.toLowerCase() || (env.USDCe && a === env.USDCe.toLowerCase()) || (env.USDT && a === env.USDT.toLowerCase())) return 6;
    if (a === env.WETH.toLowerCase()) return 18;
    return 18;
}
async function usd(anchorAddr: string): Promise<number | null> {
    const a = anchorAddr.toLowerCase();
    if (a === env.USDC.toLowerCase() || (env.USDCe && a === env.USDCe.toLowerCase()) || (env.USDT && a === env.USDT.toLowerCase())) return 1;
    if (a === env.WETH.toLowerCase()) {
        const { getChainlinkUsdPrice } = await import("../adapters/oracles/chainlink");
        const px = await getChainlinkUsdPrice("WETH").catch(() => null);
        return px ?? null;
    }
    return null;
}

export async function indexUniV3Pool(poolAddr: string, token0: string, token1: string, fee: number) {
    const pool = new ethers.Contract(poolAddr, IUniswapV3Pool, provider);
    const [slot0, liq] = await Promise.all([pool.slot0(), pool.liquidity()]);
    const blockNumber = await provider.getBlockNumber();

    const sqrt = slot0[0] as bigint;
    const tick = Number(slot0[1]);
    const obs = Number(slot0[3]);
    const obsNext = Number(slot0[4]);

    const Q96 = 2n ** 96n;
    const amount0Wei = sqrt === 0n ? 0n : (BigInt(liq) * Q96) / sqrt;
    const amount1Wei = sqrt === 0n ? 0n : (BigInt(liq) * sqrt) / Q96;

    const dec0 = guessDecimals(token0);
    const dec1 = guessDecimals(token1);
    const amount0 = toDec(amount0Wei, dec0);
    const amount1 = toDec(amount1Wei, dec1);

    const usd0 = await usd(token0);
    const usd1 = await usd(token1);
    const tvlUsd = (usd0 ? amount0 * usd0 : 0) + (usd1 ? amount1 * usd1 : 0);

    // fetch existing.meta safely and build a plain object
    const existing = await prisma.pool.findUnique({
        where: { chainId_address: { chainId: env.CHAIN_ID, address: poolAddr.toLowerCase() } },
        select: { meta: true },
    });

    const prevMeta: Record<string, any> =
        existing && typeof existing.meta === "object" && !Array.isArray(existing.meta)
            ? (existing.meta as Record<string, any>)
            : {};

    const newMeta = Object.assign({}, prevMeta, {
        feeTier: fee,
        sqrtPriceX96: sqrt.toString(),
        tick,
        observationCardinality: obs,
        observationCardinalityNext: obsNext,
    });

    // upsert Pool row
    const poolRow = await prisma.pool.upsert({
        where: { chainId_address: { chainId: env.CHAIN_ID, address: poolAddr.toLowerCase() } },
        update: {
            liquidityUsd: tvlUsd as any,
            isActive: true,
            meta: newMeta as any,
        },
        create: {
            chainId: env.CHAIN_ID,
            dex: "UNIV3",
            address: poolAddr.toLowerCase(),
            token0: token0.toLowerCase(),
            token1: token1.toLowerCase(),
            fee,
            liquidityUsd: tvlUsd as any,
            meta: Object.assign({}, newMeta, {
                createdAtChain: new Date().toISOString(),
                createdBlock: blockNumber,
            }) as any,
        },
    });

    // snapshot
    await prisma.poolSnapshot.create({
        data: {
            poolId: poolRow.id,
            reserve0Wei: amount0Wei,
            reserve1Wei: amount1Wei,
            liquidityUsd: tvlUsd as any,
            price0in1: amount0 > 0 ? amount1 / amount0 : 0,
            price1in0: amount1 > 0 ? amount0 / amount1 : 0,
            meta: {
                sqrtPriceX96: sqrt.toString(),
                tick,
                observationCardinality: obs,
                observationCardinalityNext: obsNext,
            } as any,
        },
    });

    // optional: keep PoolStat updated
    await prisma.poolStat.create({
        data: {
            chainId: env.CHAIN_ID,
            pool: poolAddr.toLowerCase(),
            token0: token0.toLowerCase(),
            token1: token1.toLowerCase(),
            feeTier: fee,
            dex: "UNIV3",
            blockNumber,
            liquidity: (liq as bigint).toString() as any,
            sqrtPriceX96: sqrt.toString(),
            tvlUsd: tvlUsd as any,
        } as any,
    });
}

export async function indexCamelotV2(poolAddr: string, token0: string, token1: string) {
    const pair = new ethers.Contract(poolAddr, ICamelotPair, provider);
    const [t0, t1, r] = await Promise.all([pair.token0(), pair.token1(), pair.getReserves()]);
    const blockNumber = await provider.getBlockNumber();

    const tok0 = String(t0).toLowerCase();
    const tok1 = String(t1).toLowerCase();

    const dec0 = guessDecimals(tok0);
    const dec1 = guessDecimals(tok1);

    const r0n = BigInt(r.reserve0);
    const r1n = BigInt(r.reserve1);

    const r0 = toDec(r0n, dec0);
    const r1 = toDec(r1n, dec1);

    const usd0 = await usd(tok0);
    const usd1 = await usd(tok1);
    const tvlUsd = (usd0 ? r0 * usd0 : 0) + (usd1 ? r1 * usd1 : 0);

    const poolRow = await prisma.pool.upsert({
        where: { chainId_address: { chainId: env.CHAIN_ID, address: poolAddr.toLowerCase() } },
        update: { liquidityUsd: tvlUsd as any, isActive: true },
        create: {
            chainId: env.CHAIN_ID,
            dex: "CAMELOT_V2",
            address: poolAddr.toLowerCase(),
            token0: tok0,
            token1: tok1,
            liquidityUsd: tvlUsd as any,
            meta: { createdAtChain: new Date().toISOString(), createdBlock: blockNumber } as any,
        },
    });

    await prisma.poolSnapshot.create({
        data: {
            poolId: poolRow.id,
            reserve0Wei: r0n,
            reserve1Wei: r1n,
            liquidityUsd: tvlUsd as any,
            price0in1: r0 > 0 ? r1 / r0 : 0,
            price1in0: r1 > 0 ? r0 / r1 : 0,
        } as any,
    });

    await prisma.poolStat.create({
        data: {
            chainId: env.CHAIN_ID,
            pool: poolAddr.toLowerCase(),
            token0: tok0,
            token1: tok1,
            feeTier: null as any,
            dex: "CAMELOT_V2",
            blockNumber,
            liquidity: (r0 + r1).toString() as any,
            sqrtPriceX96: "0",
            tvlUsd: tvlUsd as any,
        } as any,
    });
}
