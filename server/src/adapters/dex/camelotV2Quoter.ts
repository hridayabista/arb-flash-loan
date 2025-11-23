import { ethers, type InterfaceAbi } from "ethers";
import { provider } from "../../lib/ethers";
import { env } from "../../config/env";
import camelotArtifact from "../../../abi/CamelotRouterV2.json";

const camelotAbi = (camelotArtifact as { abi: InterfaceAbi }).abi;

/** V2-style getAmountsOut; return final amount or null. */
export async function quoteCamelotV2Path(
  path: string[],
  amountInWei: bigint
): Promise<bigint | null> {
  try {
    const r = new ethers.Contract(env.CAMELOT_V2_ROUTER, camelotAbi, provider);
    const fn = r.getFunction("getAmountsOut");
    const amounts = await fn.staticCall(amountInWei, path);

    if (!Array.isArray(amounts) || amounts.length < 2) return null;
    const last = BigInt(amounts[amounts.length - 1]);
    return last > 0n ? last : null;
  } catch {
    return null;
  }
}
