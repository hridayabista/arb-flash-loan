import { env } from "../config/env";
import { provider } from "../lib/ethers";
import { ethers } from "ethers";
import { prisma } from "../lib/prisma";
import { indexUniV3Pool, indexCamelotV2 } from "./pool-indexer.service";

const UNIV3_FACTORY_ABI = ["function getPool(address,address,uint24) view returns (address)"];
const CAMELOT_FACTORY_ABI = ["function getPair(address,address) view returns (address)"];

function anchors(): string[] {
    return [env.WETH, env.USDC, env.USDCe, env.USDT].filter(Boolean);
}

export async function runDiscoveryFull(body?: { aaveTokens?: string[]; balancerTokens?: string[] }) {
    // 1) seed tokens (allow duplicates; upsert)
    const seeds = new Set<string>([
        ...env.AAVE_RESERVES,
        ...env.BALANCER_TOKENS,
        ...env.DEX_HOT_TOKENS,
        ...(body?.aaveTokens ?? []),
        ...(body?.balancerTokens ?? []),
    ].map(a => a.toLowerCase()));

    // ensure tokens exist
    for (const addr of seeds) {
        await prisma.token.upsert({
            where: { address: addr },
            update: { enabled: true },
            create: { chainId: env.CHAIN_ID, address: addr, name: "", symbol: "", decimals: 18, enabled: true },
        });
    }

    const A = anchors().map(a => a.toLowerCase());
    const fUni = new ethers.Contract(env.UNIV3_FACTORY, UNIV3_FACTORY_ABI, provider);
    const fCam = new ethers.Contract(env.CAMELOT_V2_FACTORY, CAMELOT_FACTORY_ABI, provider);

    // 2) discover pools vs anchors
    const fees: number[] = env.FEE_TIERS;
    const tokens = Array.from(seeds);

    const start = Date.now();
    let discovered = 0;

    // UniV3
    for (const t of tokens) {
        for (const a of A) {
            for (const fee of fees) {
                const pool = await fUni.getPool(t, a, fee).catch(() => ethers.ZeroAddress);
                if (!pool || pool === ethers.ZeroAddress) continue;
                discovered++;
                await indexUniV3Pool(String(pool).toLowerCase(), t, a, fee).catch(() => { });
            }
        }
    }

    // Camelot v2
    for (const t of tokens) {
        for (const a of A) {
            const pair = await fCam.getPair(t, a).catch(() => ethers.ZeroAddress);
            if (!pair || pair === ethers.ZeroAddress) continue;
            discovered++;
            await indexCamelotV2(String(pair).toLowerCase(), t, a).catch(() => { });
        }
    }

    return { ok: true, discovered, tookMs: Date.now() - start };
}
