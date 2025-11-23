import { ensureFreshPrices, recomputeRollingVolumes } from "../services/telemetry.service";
import { env } from "../config/env";
import { sampleAndUpdateGasGauges } from "../services/gas-oracle";
import { checkRoutersSanity } from "../services/router-sanity.service";

/**
 * Starts background jobs required by Requirement #1:
 *  - keep price snapshots ≤ PRICE_FRESHNESS_SEC for quoteable tokens
 *  - recompute rolling volumes/reserve deltas for pools
 *  - sample gas per lane and publish P50/P95 gauges
 *  - daily router sanity (code-hash / paused / owner checks)
 */
export function startSchedulers() {
    // run once at boot (non-blocking)
    ensureFreshPrices(env.PRICE_FRESHNESS_SEC).catch(() => { });
    recomputeRollingVolumes().catch(() => { });
    sampleAndUpdateGasGauges().catch(() => { });
    checkRoutersSanity().catch(() => { });

    // price freshness: run often (half the freshness window, min 5s)
    const priceIntervalMs = Math.max(5000, Math.floor(env.PRICE_FRESHNESS_SEC * 500));
    setInterval(() => {
        ensureFreshPrices(env.PRICE_FRESHNESS_SEC).catch(() => { });
    }, priceIntervalMs);

    // rolling volumes / deltas: every 5 minutes
    setInterval(() => {
        recomputeRollingVolumes().catch(() => { });
    }, 300_000);

    // gas sampling per lane: every 5 seconds (cheap & responsive)
    setInterval(() => {
        sampleAndUpdateGasGauges().catch(() => { });
    }, 5_000);

    // router sanity: once per day
    setInterval(() => {
        checkRoutersSanity().catch(() => { });
    }, 86_400_000);
}

// Reconcile on-chain Executed events every 10min
setInterval(() => { require("../services/reconcile.worker").runReconcileOnce().catch(() => { }); }, 600_000);

// Daily allowance snapshots
setInterval(() => {
    const { wallet } = require("../lib/ethers");
    const spenders = [process.env.UNIV3_ROUTER, process.env.CAMELOT_V2, process.env.AAVE_POOL, process.env.BALANCER_VAULT].filter(Boolean) as string[];
    require("../services/allowance.service").checkAndRecordAllowances(wallet.address, spenders).catch(() => { });
}, 86_400_000);
