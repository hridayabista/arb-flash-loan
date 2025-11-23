import { ethers } from "ethers";
import { env } from "../../config/env";
// Remove the import assertion; rely on resolveJsonModule in tsconfig
import ChainlinkAggregatorV3 from "../../../abi/ChainlinkAggregatorV3.json";
import { provider } from "../../lib/ethers";

/**
 * Get USD price from Chainlink if a feed exists for the symbol.
 * Returns number | null (no throw).
 */
export async function getChainlinkUsdPrice(symbol: string): Promise<number | null> {
    try {
        const feeds: Record<string, string> = env.CHAINLINK_FEEDS; // parsed in env.ts
        const addr = feeds[symbol?.toUpperCase?.()] || null;
        if (!addr) return null; // no feed → let caller fallback to DEX

        // Normalize to lowercase to avoid checksum strictness in read-only calls
        const feedAddress = addr.toLowerCase();

        // Some JSON imports type to {}. Safely extract ABI:
        const AggregatorAbi =
            (ChainlinkAggregatorV3 as any)?.abi ?? (ChainlinkAggregatorV3 as any);

        const aggregator = new ethers.Contract(
            feedAddress,
            AggregatorAbi as ethers.InterfaceAbi,
            provider
        );

        // latestRoundData() returns a struct with `answer` as bigint (8 decimals for USD pairs)
        const rd = await aggregator.latestRoundData();
        const answer: bigint = rd.answer as bigint;

        const price = Number(answer) / 1e8;
        if (!isFinite(price) || price <= 0) return null;
        return price;
    } catch {
        // any decode / call error → treat as missing feed
        return null;
    }
}
