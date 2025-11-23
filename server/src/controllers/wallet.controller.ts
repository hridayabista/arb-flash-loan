import { Request, Response } from "express";
import { provider, wallet } from "../lib/ethers";
import { prisma } from "../lib/prisma";
import { env } from "../config/env";
import { ethers } from "ethers";
import { getUsdPriceAndSnapshot } from "../services/price.service";

const ERC20_ABI = [
    "function balanceOf(address) view returns (uint256)",
    "function decimals() view returns (uint8)",
    "function symbol() view returns (string)"
];

export async function getBalances(_req: Request, res: Response) {
    try {
        const tokens = await prisma.token.findMany({
            where: { chainId: env.CHAIN_ID, enabled: true },
            take: 500
        });

        const addr = wallet.address;

        // ETH
        const ethBalWei = await provider.getBalance(addr);
        const ethUsd = await getUsdPriceAndSnapshot(env.WETH);
        const out: any[] = [{
            address: "ETH",
            symbol: "ETH",
            decimals: 18,
            balanceWei: ethBalWei.toString(),
            balance: Number(ethBalWei) / 1e18,
            usd: (Number(ethBalWei) / 1e18) * (ethUsd.priceUsd || 0)
        }];

        // ERC20 balances
        for (const t of tokens) {
            const c = new ethers.Contract(t.address, ERC20_ABI, provider);
            const bal: bigint = await c.balanceOf(addr).catch(() => 0n);
            const usd = await getUsdPriceAndSnapshot(t.address);
            const scale = 10 ** Math.min(18, t.decimals ?? 18);
            out.push({
                address: t.address,
                symbol: t.symbol,
                decimals: t.decimals,
                balanceWei: bal.toString(),
                balance: Number(bal) / scale,
                usd: (Number(bal) / scale) * (usd.priceUsd || 0)
            });
        }

        res.json({ ok: true, address: addr, balances: out });
    } catch (e: any) {
        res.status(500).json({ ok: false, error: e?.message || "wallet error" });
    }
}
