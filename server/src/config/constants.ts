export const FEE_TIERS = [500, 3000, 10000] as const; // UniV3 bps
export const QUOTE_AMOUNT_ETH_WEI = BigInt(10n ** 16n); // 0.01 ETH worth for price probing (safe)
export const ONE_E18 = BigInt(10) ** BigInt(18);

export const DEFAULT_TAGS_FOR_DISCOVERY = ["autodiscovered", "arb"];

export const SLIPPAGE_BPS_BY_BUCKET: Record<"LOW" | "MEDIUM" | "HIGH", number> = {
    LOW: 25,      // 0.25%
    MEDIUM: 60,   // 0.60%
    HIGH: 120,    // 1.20%
};

// Aave/Balancer flash loan fee on Arbitrum (adjust if you vary per lender)
export const FLASH_FEE_BPS = 9; // 0.09% typical for Aave v3

// ── Risk buckets policy ─────────────────────────────────
export const RISK_BUCKETS = {
    LOW: { slippageBps: 10, minProfitUsd: 10 },
    MEDIUM: { slippageBps: 30, minProfitUsd: 15 },
    HIGH: { slippageBps: 80, minProfitUsd: 25 },
} as const;

// Hard guards (tune later)
export const ORACLE_DIVERGENCE_SOFT_BPS = 50;   // < 0.5% ideal
export const ORACLE_DIVERGENCE_HARD_BPS = 200;  // > 2% = risky
export const GAS_SPIKE_SOFT = 1.25;  // 25% over baseline
export const GAS_SPIKE_HARD = 1.60;  // 60% over baseline
export const REVERT_SOFT = 0.15;     // 15% revert rate soft
export const REVERT_HARD = 0.35;     // 35% revert rate hard

// For price-impact proxy (second quote size relative to first)
export const IMPACT_SOFT_BPS = 30;   // < 0.30% good
export const IMPACT_HARD_BPS = 120;  // > 1.20% risky

// Scanner will probe two sizes:
export const QUOTE_PROBE_WEI_SMALL = 10n ** 15n; // 0.001 ETH
export const QUOTE_PROBE_WEI_LARGE = 10n ** 16n; // 0.01  ETH
