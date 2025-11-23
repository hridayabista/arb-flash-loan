import { ethers, type InterfaceAbi } from "ethers";
import { provider } from "../../lib/ethers";
import { env } from "../../config/env";
import quoterArtifact from "../../../abi/UniswapV3QuoterV2.json";

const quoterAbi = (quoterArtifact as { abi: InterfaceAbi }).abi;

/** Quote tokenIn->tokenOut (UniV3) for given fee and amountIn (wei). */
export async function quoteUniV3(
  tokenIn: string,
  tokenOut: string,
  fee: number,
  amountInWei: bigint
): Promise<bigint | null> {
  try {
    const quoter = new ethers.Contract(env.UNIV3_QUOTER, quoterAbi, provider);

    // ethers v6: typed access to static call
    const fn = quoter.getFunction("quoteExactInputSingle");
    const out = await fn.staticCall({
      tokenIn,
      tokenOut,
      fee,
      amountIn: amountInWei,
      sqrtPriceLimitX96: 0n
    });

    let amountOut: bigint = 0n;
    if (typeof out === "bigint") amountOut = out;
    else if (Array.isArray(out)) amountOut = BigInt(out[0] ?? 0);
    else if (out && typeof out === "object" && "amountOut" in (out as any)) {
      amountOut = BigInt((out as any).amountOut);
    }

    return amountOut > 0n ? amountOut : null;
  } catch {
    return null;
  }
}