// client/lib/types.ts

/** Common aliases */
export type Address = `0x${string}`;
export type HexString = `0x${string}`;
export type NetworkName = "arbitrumOne" | "arbitrumSepolia";

/* =========================
 *         HEALTH
 * ========================= */
export type Health = {
    status: "ok" | string;
    network: NetworkName | string;
    blockNumber: number;
    signer?: { address?: Address };
};

/* =========================
 *        SETTINGS
 * (kept permissive to match your Prisma model)
 * ========================= */
export type Settings = {
    id?: number;
    updatedAt?: string;

    // Core bot controls
    paused?: boolean;
    minProfitUsd?: number;
    maxGasGwei?: number; // 0 = unclamped
    maxPendingSecs?: number;
    maxConsecFails?: number;
    privateTx?: boolean;
    lender?: "BAL" | "AAVE" | string;
    backrunOnly?: boolean;

    // Policy toggles / risk
    allowedRisksCsv?: string;
    sweepThresholdUsd?: number;

    // Treasury / rebalancer
    minEthBufferWei?: string | number;
    targetEthBufferWei?: string | number;
    skimOnWinUsd?: number;
    rebalanceIntervalSec?: number;
    maxSwapSlippageBps?: number;

    // Extras bag (from policy.extras on server)
    extras?: any;
};

/* =========================
 *        DASHBOARD
 * ========================= */
export type StatsSummary = {
    totalProfitUsd: number;
    todayProfitUsd: number;
    totalTrades: number;
    todayTrades: number;
    winRatePct?: number;
    lastExecAt?: string | null;
};

/* =========================
 *        WALLET
 * ========================= */
export type WalletBalanceEntry = {
    token: Address | "ETH";
    symbol: string;
    decimals: number;
    balance: string; // raw (wei or token units)
    usd?: number;
};
export type WalletBalances = {
    address: Address;
    chainId: number;
    balances: WalletBalanceEntry[];
    usdTotal?: number;
};

/* =========================
 *         TOKENS
 * ========================= */
export type TokenRecord = {
    id?: string;
    createdAt?: string;
    symbol?: string;
    name?: string | null;
    address: Address;
    decimals?: number;
    chainId?: number;
    enabled?: boolean;
    paused?: boolean;
    notes?: string | null;
    tags?: string[] | null;
};
export type TokenUpsertPayload = {
    symbol?: string;
    name?: string;
    address: Address;
    decimals?: number;
    chainId?: number;
    active?: boolean;
    notes?: string;
    tags?: string[];
};

/* =========================
 *      OPPORTUNITIES
 * ========================= */
export type Opportunity = {
    id: string;
    createdAt: string;
    network: NetworkName | string;
    tokenA: Address;
    tokenB: Address;
    feeAB: number;          // UniV3 A->B
    feeBA: number;          // UniV3 B->A (0 when Camelot V2 leg)
    useV2Second: boolean;   // true => second hop on Camelot V2
    amountInWei: string;    // input base amount
    estOutWei: string;      // estimated final out (base)
    estPnlWei: string;      // estimated pnl in base
    pnlUsd: number;         // estimated pnl in USD
    source: string;         // "scan:v1" etc
    riskLevel?: "LOW" | "MEDIUM" | "HIGH" | string;
    riskScore?: number;
    lender?: "BAL" | "AAVE" | string;
    __raw?: any;            // passthrough full server row for debugging
};

export type OpportunitySSE = {
    type: "opportunity";
    data: Opportunity;
};

/* =========================
 *        EXECUTIONS
 * ========================= */
export type ExecutionEvent = {
    id?: string;
    executionId?: string;
    kind: "BUILD" | "SIMULATE" | "SUBMIT" | "CONFIRM" | "REVERT" | "DONE" | string;
    progress: number;
    message: string;
    txHash?: HexString | null;
    at?: string;
};

export type Execution = {
    id: string;
    createdAt?: string;
    updatedAt?: string;
    network?: NetworkName | string;
    lender: "BAL" | "AAVE" | string;
    status: "PENDING" | "SIMULATING" | "SENT" | "CONFIRMED" | "REVERTED" | string;

    // route / metadata
    routeJson?: any;
    lane?: "private" | "public" | string;

    // tx & results
    txHash?: HexString | null;
    blockNumber?: number | null;
    gasUsed?: string | number | null;     // bigint serialized by API
    gasPriceWei?: string | number | null; // bigint serialized by API
    pnlWei?: string | number | null;
    pnlUsd?: number | null;

    // relationships
    opportunityId?: string;
};

/* =========================
 *     MANUAL EXECUTE RES
 * ========================= */
export type ExecuteResponse =
    | { queued: true; id: string; staleSeconds: number; note?: string }
    | { queued: false; reason: string };

/* =========================
 *    GENERIC API HELPERS
 * ========================= */
export type ApiList<T> = T[];
export type Paginated<T> = {
    items: T[];
    nextCursor?: string | null;
};