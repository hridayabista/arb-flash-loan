import { ethers } from "ethers";
import { prisma } from "../lib/prisma";
import { env } from "../config/env";
import { provider, wallet } from "../lib/ethers";

// ---------- Config ----------
const UNIV3_ROUTER_ADDR =
    (process.env.UNIV3_ROUTER?.trim() ||
        // Uniswap V3 SwapRouter on Arbitrum One
        "0xE592427A0AEce92De3Edee1F18E0157C05861564");

const SWAP_FEE_BPS =
    Number(process.env.SWAP_FEE_BPS ?? 3000); // default 0.3%

// ---------- Minimal ABIs ----------
const ERC20 = [
    "function balanceOf(address) view returns (uint256)",
    "function allowance(address,address) view returns (uint256)",
    "function approve(address,uint256) returns (bool)",
    "function decimals() view returns (uint8)",
    "function symbol() view returns (string)",
];

const FlashExecAbi = [
    "function sweepToken(address token,uint256 amount,address to) external",
    "function sweepETH(uint256 amount,address payable to) external",
];

const UniV3RouterAbi = [
    "function exactInputSingle((address tokenIn,address tokenOut,uint24 fee,address recipient,uint256 deadline,uint256 amountIn,uint256 amountOutMinimum,uint160 sqrtPriceLimitX96)) returns (uint256)"
];

function nowTs() { return Math.floor(Date.now() / 1000); }

function flashExec() {
    return new ethers.Contract(env.FLASH_ARBITRUM, FlashExecAbi, wallet);
}

function uniV3() {
    return new ethers.Contract(UNIV3_ROUTER_ADDR, UniV3RouterAbi, wallet);
}

async function erc20Read(token: string) {
    return new ethers.Contract(token, ERC20, provider);
}

async function erc20Write(token: string) {
    return new ethers.Contract(token, ERC20, wallet);
}

export async function sweepProfitAndRoute(params: {
    tokenA: string;
    profitWei: bigint;
    profitUsd: number;
    reason?: string;
}) {
    const { tokenA, profitWei, profitUsd, reason } = params;

    const setting = await prisma.setting.findFirst();
    const thresholdUsd = Number((setting as any)?.skimOnWinUsd ?? env.SWEEP_THRESHOLD_USD);
    const maxSwapSlippageBps = Number((setting as any)?.maxSwapSlippageBps ?? 20);

    // 1) Sweep tokenA from contract -> treasury signer
    const fx = flashExec();
    const sweepTx = await fx.sweepToken(tokenA, profitWei, wallet.address);
    const sweepRcpt = await sweepTx.wait();

    await prisma.treasuryAction.create({
        data: {
            chainId: env.CHAIN_ID,
            action: "skim",
            tokenIn: tokenA,
            tokenOut: null,
            amountInWei: profitWei,
            amountOutWei: null,
            txHash: sweepRcpt?.hash ?? null,
            note: reason ?? "post-exec sweep",
            meta: { thresholdUsd, profitUsd } as any,
        },
    });

    // If below threshold, keep token
    if (profitUsd < thresholdUsd) {
        return { swapped: false, note: "below threshold" };
    }

    // If already WETH, nothing to do
    if (tokenA.toLowerCase() === env.WETH.toLowerCase()) {
        return { swapped: false, note: "already WETH" };
    }

    // 2) Swap tokenA -> WETH on UniV3
    const tokenR = await erc20Read(tokenA);
    const tokenW = await erc20Write(tokenA);

    const bal: bigint = await (tokenR as any).balanceOf(wallet.address);
    if (bal === 0n) return { swapped: false, note: "no balance after sweep" };

    // Approve router if needed
    const allowance: bigint = await (tokenR as any).allowance(wallet.address, UNIV3_ROUTER_ADDR);
    if (allowance < bal) {
        const apTx = await (tokenW as any).approve(UNIV3_ROUTER_ADDR, bal);
        await apTx.wait();
    }

    // Min out with simple slippage clamp (unit preserving)
    const minOut = (bal * BigInt(10_000 - maxSwapSlippageBps)) / 10_000n;

    const router = uniV3();
    const tx = await (router as any).exactInputSingle({
        tokenIn: tokenA,
        tokenOut: env.WETH,
        fee: SWAP_FEE_BPS,
        recipient: wallet.address,
        deadline: nowTs() + 300,
        amountIn: bal,
        amountOutMinimum: minOut,
        sqrtPriceLimitX96: 0n,
    });
    const rcpt = await tx.wait();

    await prisma.treasuryAction.create({
        data: {
            chainId: env.CHAIN_ID,
            action: "swap",
            tokenIn: tokenA,
            tokenOut: env.WETH,
            amountInWei: bal,
            amountOutWei: null, // could decode from logs if desired
            txHash: rcpt?.hash ?? null,
            note: "profit routed to WETH",
            meta: { feeBps: SWAP_FEE_BPS, maxSwapSlippageBps } as any,
        },
    });

    return { swapped: true };
}
