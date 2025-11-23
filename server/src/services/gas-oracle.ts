import { JsonRpcProvider } from "ethers";
import { provider as publicProvider } from "../lib/ethers";
import { prisma } from "../lib/prisma";
import { env } from "../config/env";
import { setGauge } from "../metrics";

export type GasQuote = {
    legacyWei: bigint;
    maxFeeWei: bigint;
    maxPriorityWei: bigint;
    l1DataFeeWei: bigint;
};

/**
 * Back-compat: original single-lane quote (uses the default/public provider).
 * Still used by scanner, etc.
 */
export async function getGasQuote(): Promise<GasQuote> {
    const fee = await publicProvider.getFeeData();
    const legacyWei = fee.gasPrice ?? 0n;
    const maxFeeWei = fee.maxFeePerGas ?? legacyWei;
    const maxPriorityWei = fee.maxPriorityFeePerGas ?? 0n;
    const l1DataFeeWei = env.L1_FEE_BUFFER_WEI;
    return { legacyWei, maxFeeWei, maxPriorityWei, l1DataFeeWei };
}

/** Return lane providers that are available in the current env. */
function getLaneProviders(): { lane: "public" | "private"; provider: JsonRpcProvider; endpoint?: string }[] {
    const lanes: { lane: "public" | "private"; provider: JsonRpcProvider; endpoint?: string }[] = [];
    // Public lane (always available via our default provider)
    lanes.push({ lane: "public", provider: publicProvider as JsonRpcProvider, endpoint: env.RPC_URL_ARBITRUM });

    // Private lane (only if configured)
    const privateUrl = env.RPC_URL_PRIVATE?.trim();
    if (privateUrl) {
        lanes.push({
            lane: "private",
            provider: new JsonRpcProvider(privateUrl, env.CHAIN_ID),
            endpoint: privateUrl
        });
    }
    return lanes;
}

/** Persist a single gas sample. */
async function recordGasSample(lane: "public" | "private", gasWei: bigint, baseFeeWei?: bigint | null) {
    try {
        await prisma.gasSample.create({
            data: {
                lane,
                gasWei,
                baseFeeWei: baseFeeWei ?? null
            } as any
        });
    } catch {
        /* ignore persistence errors to avoid blocking sampling */
    }
}

/** Compute simple percentiles for a numeric array. */
function percentile(arr: number[], p: number): number {
    if (arr.length === 0) return 0;
    const i = Math.min(arr.length - 1, Math.max(0, Math.floor((p / 100) * arr.length)));
    return arr[i];
}

/** Fetch the last N minutes of samples and compute P50/P95. */
async function computeAndPublishLanePercentiles(lane: "public" | "private") {
    const since = new Date(Date.now() - 60 * 60 * 1000); // last 60 mins
    // pull a bounded number of rows to keep compute light
    const rows = await prisma.gasSample.findMany({
        where: { lane, at: { gte: since } },
        orderBy: { at: "asc" },
        take: 800
    });

    if (!rows.length) {
        // Publish zeros so dashboards don’t stall
        setGauge(`gas_lane_p50_gwei_${lane}`, 0);
        setGauge(`gas_lane_p95_gwei_${lane}`, 0);
        setGauge(`gas_lane_basefee_gwei_${lane}`, 0);
        return;
    }

    const toGwei = (v?: bigint | null) => (v ? Number(v) / 1e9 : 0);

    const gasGwei = rows.map(r => toGwei(r.gasWei)).sort((a, b) => a - b);
    const baseGwei = rows
        .map(r => toGwei(r.baseFeeWei ?? null))
        .filter(x => x > 0)
        .sort((a, b) => a - b);

    const p50 = percentile(gasGwei, 50);
    const p95 = percentile(gasGwei, 95);
    const baseP50 = baseGwei.length ? percentile(baseGwei, 50) : 0;

    setGauge(`gas_lane_p50_gwei_${lane}`, Math.round(p50 * 1000) / 1000);
    setGauge(`gas_lane_p95_gwei_${lane}`, Math.round(p95 * 1000) / 1000);
    setGauge(`gas_lane_basefee_gwei_${lane}`, Math.round(baseP50 * 1000) / 1000);
}

/**
 * Sample both lanes (public + private if present), store samples, and publish gauges:
 *  - gas_lane_p50_gwei_public / gas_lane_p95_gwei_public
 *  - gas_lane_p50_gwei_private / gas_lane_p95_gwei_private
 * Also publishes base fee gauge per lane:
 *  - gas_lane_basefee_gwei_public / _private
 */
export async function sampleAndUpdateGasGauges(): Promise<void> {
    const lanes = getLaneProviders();

    // sample each lane independently
    await Promise.all(
        lanes.map(async ({ lane, provider }) => {
            try {
                const fee = await provider.getFeeData();
                const gasWei = fee.maxFeePerGas ?? fee.gasPrice ?? 0n;

                // optional: capture baseFee from latest block for diagnostics
                const latest = await provider.getBlock("latest").catch(() => null as any);
                const baseFeeWei = latest?.baseFeePerGas ?? null;

                await recordGasSample(lane, gasWei, baseFeeWei);
                await computeAndPublishLanePercentiles(lane);
            } catch {
                // publishing zeros for this tick is noisy; keep last published values
                // (we still want historical samples when available)
            }
        })
    );
}
