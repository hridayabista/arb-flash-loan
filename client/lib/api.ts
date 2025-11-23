// client/lib/api.ts
import type {
    Health,
    Settings,
    TokenRecord,
    TokenUpsertPayload,
    Opportunity,
    ExecuteResponse,
    WalletBalances,
    StatsSummary,
    Execution,
    ExecutionEvent,
} from "@/lib/types";

/** Base URL — WITHOUT trailing slash and WITHOUT /api suffix.
 *  In our setup this should be `/api/proxy` so the server-side proxy injects tokens.
 */
export const BASE = (
    process.env.NEXT_PUBLIC_API_BASE ||
    process.env.NEXT_PUBLIC_API_BASE_URL ||
    "http://localhost:4000"
).replace(/\/+$/, "");

/** Are we using the local proxy (good: tokens are injected server-side)? */
const USING_PROXY = BASE.startsWith("/api/proxy");

/** DEV-ONLY token exposure (do NOT use in production builds without proxying).
 *  We keep these for direct-to-backend dev, but if USING_PROXY is true
 *  we will NOT add any Authorization header from the browser.
 */
const TOKENS = {
    VIEWER: process.env.NEXT_PUBLIC_VIEWER_TOKEN || "",
    OPERATOR: process.env.NEXT_PUBLIC_OPERATOR_TOKEN || "",
    ADMIN: process.env.NEXT_PUBLIC_ADMIN_TOKEN || "",
};

/* ============ Core helpers ============ */
export class ApiError extends Error {
    status: number;
    body?: any;
    constructor(message: string, status: number, body?: any) {
        super(message);
        this.status = status;
        this.body = body;
    }
}

/** Normalize path to avoid /api/api duplication when BASE already ends with /api */
function joinUrl(path: string): string {
    const base = BASE.replace(/\/+$/, "");
    const p = path.startsWith("/") ? path : `/${path}`;
    if (base.endsWith("/api") && p.startsWith("/api/")) {
        // drop one /api
        return `${base}${p.slice(4)}`;
    }
    return `${base}${p}`;
}

/** Heuristic role picker for auth header */
function pickRole(path: string, method: string | undefined): "viewer" | "operator" | "admin" | "none" {
    const m = (method || "GET").toUpperCase();
    if (m === "GET") return "viewer";

    // Normalize so checks work for both /api/* and /* forms
    const p = path.toLowerCase();

    const needsOperator =
        p.includes("/settings") ||
        p.includes("/policy") ||
        p.includes("/opps/scan") ||
        p.includes("/opportunities/scan") ||
        p.includes("/exec/") ||
        p.endsWith("/execute") ||
        p.includes("/tokens/") ||
        p.endsWith("/breakers/ack");

    if (needsOperator) return "operator";

    return "viewer";
}

/** Make Authorization header if not already present */
function authHeaderFor(path: string, method: string | undefined, headers?: HeadersInit): Record<string, string> {
    // If the app is calling our own proxy, DO NOT add client-side tokens.
    if (USING_PROXY) return {};

    // If caller already provided Authorization, respect it
    const hasAuth =
        (headers && typeof headers === "object" && "Authorization" in (headers as any)) ||
        (headers && typeof headers === "object" && "authorization" in (headers as any));

    if (hasAuth) return {};

    const role = pickRole(path, method);
    const token =
        role === "operator"
            ? TOKENS.OPERATOR
            : role === "admin"
                ? TOKENS.ADMIN
                : role === "viewer"
                    ? TOKENS.VIEWER
                    : "";

    return token ? { Authorization: `Bearer ${token}` } : {};
}

/** Fetch wrapper that parses JSON and throws ApiError on !ok */
export async function api<T>(path: string, init?: RequestInit): Promise<T> {
    const headers: HeadersInit = {
        "Content-Type": "application/json",
        ...(init?.headers || {}),
        ...authHeaderFor(path, init?.method, init?.headers),
    };

    const res = await fetch(joinUrl(path), { cache: "no-store", ...init, headers });

    const text = await res.text();
    let body: any = undefined;
    try {
        body = text ? JSON.parse(text) : undefined;
    } catch {
        body = text;
    }

    if (!res.ok) {
        throw new ApiError(
            (body && (body.error || body.message)) || res.statusText,
            res.status,
            body
        );
    }
    return body as T;
}

/* Little helper to try multiple paths (handles 404 fallbacks) */
async function apiTryMany<T>(paths: string[], init?: RequestInit): Promise<T> {
    let lastErr: any = null;
    for (const p of paths) {
        try {
            return await api<T>(p, init);
        } catch (e) {
            lastErr = e;
            if (e instanceof ApiError && e.status === 404) continue; // try next
            throw e;
        }
    }
    if (lastErr) throw lastErr;
    throw new Error("No endpoint matched");
}

/* =========================================
 *            Health / Runtime / KPIs
 * ========================================= */
export async function getHealth(): Promise<Health> {
    try {
        return await apiTryMany<Health>(["/api/health", "/health"]);
    } catch {
        // Final graceful fallback so the navbar doesn't explode
        return { status: "down", network: "arbitrumOne", blockNumber: 0 } as Health;
    }
}

/** Optional: runtime details (chain, block, gas) */
export async function getRuntime(): Promise<{
    chainId: number;
    network: string;
    blockNumber: number;
    gasGwei?: number;
    [k: string]: any;
}> {
    return await api<any>("/api/settings/runtime");
}

/** Coerce various KPI payload shapes into StatsSummary */
function coerceStatsSummary(anyBody: any): StatsSummary {
    const src =
        anyBody?.summary ||
        anyBody?.kpis ||
        anyBody?.stats ||
        anyBody?.data ||
        anyBody;

    return {
        totalProfitUsd: Number(src?.totalProfitUsd ?? 0),
        todayProfitUsd: Number(src?.todayProfitUsd ?? 0),
        totalTrades: Number(src?.totalTrades ?? 0),
        todayTrades: Number(src?.todayTrades ?? 0),
        winRatePct: Number(src?.winRatePct ?? 0),
        lastExecAt: src?.lastExecAt ?? null,
    };
}

export async function getStatsSummary(): Promise<StatsSummary> {
    try {
        const a = await api<any>("/api/analytics/kpis");
        return coerceStatsSummary(a);
    } catch {
        try {
            const b = await api<any>("/api/stats/summary");
            return coerceStatsSummary(b);
        } catch (e) {
            if (e instanceof ApiError && (e.status === 404 || e.status === 501)) {
                return {
                    totalProfitUsd: 0,
                    todayProfitUsd: 0,
                    totalTrades: 0,
                    todayTrades: 0,
                    winRatePct: 0,
                    lastExecAt: null,
                };
            }
            throw e;
        }
    }
}

/* =========================================
 *              Settings (bot runtime)
 * ========================================= */
export async function getSettings(): Promise<Settings> {
    const res = await apiTryMany<{ ok: true; settings: Settings }>(["/api/settings", "/settings"]);
    return res.settings;
}
export async function updateSettings(patch: Partial<Settings>): Promise<Settings> {
    const res = await apiTryMany<{ ok: true; settings: Settings }>(
        ["/api/settings", "/settings"],
        { method: "PATCH", body: JSON.stringify(patch) }
    );
    return res.settings;
}

/* Convenience: "bot" start/stop use the paused flag under the hood */
export async function startBot(): Promise<Settings> {
    return updateSettings({ paused: false });
}
export async function stopBot(): Promise<Settings> {
    return updateSettings({ paused: true });
}

/* =========================================
 *          Policy (risk & routing)
 * ========================================= */
export type PolicySnapshot = {
    allowedRisks: Array<"LOW" | "MEDIUM" | "HIGH">;
    minProfitUsd: number;
    sweepThresholdUsd: number;
    gasCaps: Partial<Record<"LOW" | "MEDIUM" | "HIGH", number>>; // gwei
    maxConcurrent: number;
    dailyProfitTargetUsd?: number | null;
    haltOnDrawdownUsd?: number | null;
    treasuryAddress?: string | null;
    raw?: any;
};

export async function getPolicySnapshot(): Promise<PolicySnapshot> {
    try {
        const r = await api<{ ok: true; policy: PolicySnapshot }>("/api/policy");
        return r.policy;
    } catch (e) {
        if (e instanceof ApiError && (e.status === 404 || e.status === 501)) {
            // Sensible defaults if not wired yet
            return {
                allowedRisks: ["LOW", "MEDIUM"],
                minProfitUsd: 1,
                sweepThresholdUsd: 20,
                gasCaps: {},
                maxConcurrent: 1,
                dailyProfitTargetUsd: null,
                haltOnDrawdownUsd: null,
                treasuryAddress: null,
            };
        }
        throw e;
    }
}

export async function patchPolicy(
    patch: Partial<PolicySnapshot> & { allowedRisksCsv?: string }
): Promise<PolicySnapshot> {
    const body: any = { ...patch };
    if (!body.allowedRisksCsv && Array.isArray(body.allowedRisks)) {
        body.allowedRisksCsv = body.allowedRisks.join(",");
    }
    const r = await api<{ ok: true; policy: PolicySnapshot }>("/api/policy", {
        method: "PATCH",
        body: JSON.stringify(body),
    });
    return r.policy;
}

/* =========================================
 *          Discovery / Autodiscovery
 * ========================================= */
export function runDiscovery(body?: { aaveTokens?: string[]; balancerTokens?: string[] }) {
    return api<{ ok: true; discovered: number; tookMs: number }>(
        "/api/discovery/run",
        { method: "POST", body: JSON.stringify(body ?? {}) }
    );
}
export async function autodiscover() {
    const res = await apiTryMany<{ ok: true; upserted: number; tokens: TokenRecord[] }>(
        ["/api/tokens/auto/discover", "/tokens/auto/discover"],
        { method: "POST" }
    );
    return res;
}

/* =========================================
 *                Tokens
 * ========================================= */
export async function listTokens(): Promise<TokenRecord[]> {
    const out = await apiTryMany<{ ok: true; tokens: TokenRecord[] | any[] }>(["/api/tokens", "/tokens"]);
    return Array.isArray((out as any).tokens) ? (out as any).tokens : (out as any);
}

export async function listQuoteable(): Promise<
    Array<{
        id?: string;
        address: string;
        symbol?: string;
        name?: string;
        decimals?: number;
        lastPrice?: number | null;
        lastPriceAt?: string | null;
    }>
> {
    const out = await apiTryMany<{ ok: true; tokens: any[] }>(["/api/tokens/quoteable", "/tokens/quoteable"]);
    return out.tokens ?? [];
}

export async function addToken(payload: TokenUpsertPayload): Promise<any> {
    const body: any = {
        address: payload.address,
        symbol: (payload as any).symbol,
        decimals: (payload as any).decimals,
        chainId: (payload as any).chainId,
        tags: (payload as any).tags ?? undefined,
        allow: (payload as any).allow ?? undefined,
        block: (payload as any).block ?? undefined,
        minLiquidityUsd: (payload as any).minLiquidityUsd ?? undefined,
        paused: (payload as any).paused ?? undefined,
        notes: (payload as any).notes ?? undefined,
    };
    return await apiTryMany<any>(
        ["/api/tokens", "/tokens"],
        { method: "POST", body: JSON.stringify(body) }
    );
}

export async function updateToken(
    address: string,
    patch: Partial<TokenUpsertPayload> & {
        allow?: boolean;
        block?: boolean;
        paused?: boolean;
        minLiquidityUsd?: number;
        minProfitUsdOverride?: number;
        allowedRisksCsvOverride?: string;
        autoExecEligible?: boolean;
        notes?: string;
    }
) {
    return await apiTryMany<{ ok: true }>(
        [`/api/tokens/${address}`, `/tokens/${address}`],
        { method: "PATCH", body: JSON.stringify(patch) }
    );
}

export async function getToken(address: string) {
    const res = await apiTryMany<{ ok: true; token: any }>([`/api/tokens/${address}`, `/tokens/${address}`]);
    return res.token;
}
export async function getTokenPrice(address: string) {
    const res = await apiTryMany<{ ok: true; priceUsd: number; source: "CHAINLINK" | "ROUTER_MID" | "MANUAL" }>(
        [`/api/tokens/${address}/price`, `/tokens/${address}/price`]
    );
    return res;
}
export async function getPriceSnapshots(address: string, limit = 50) {
    const res = await apiTryMany<{
        ok: true;
        snapshots: Array<{ id: string; priceUsd: number; at: string; source: string }>;
    }>([
        `/api/tokens/${address}/price/snapshots?limit=${encodeURIComponent(limit)}`,
        `/tokens/${address}/price/snapshots?limit=${encodeURIComponent(limit)}`,
    ]);
    return res.snapshots;
}

/* =========================================
 *       Wallet (balances & helpers)
 * ========================================= */
export async function getWalletBalances(opts?: { network?: "arbitrumSepolia" | "arbitrumOne"; chainId?: number }) {
    let qs = "";
    if (opts?.network) qs = `?network=${encodeURIComponent(opts.network)}`;
    else if (typeof opts?.chainId === "number") qs = `?chainId=${opts.chainId}`;

    try {
        return await apiTryMany<WalletBalances>(
            [`/api/wallet/balances${qs}`, `/wallet/balances${qs}`]
        );
    } catch (e) {
        if (e instanceof ApiError && e.status === 404) {
            // Graceful fallback until wired
            return {
                address: "0x0000000000000000000000000000000000000000" as any,
                chainId: 42161,
                balances: [],
                usdTotal: 0,
            };
        }
        throw e;
    }
}

export async function addTokenToWallet(params: { address: string; symbol: string; decimals: number; image?: string }) {
    const w = (globalThis as any).ethereum;
    if (!w?.request) throw new Error("No injected wallet found");
    return await w.request({
        method: "wallet_watchAsset",
        params: {
            type: "ERC20",
            options: params,
        },
    });
}

/* =========================================
 *           Breakers (status/ack)
 * ========================================= */
export type BreakersStatus = {
    tripped: boolean;
    paused?: boolean;
    reason?: string | null;
    fails?: number;
    maxFails?: number;
    lastTripAt?: string | null;
    [k: string]: any;
};

export async function getBreakerStatus(): Promise<BreakersStatus> {
    return await apiTryMany<BreakersStatus>(["/api/breakers/status", "/breakers/status"]);
}

export async function ackBreaker(): Promise<{ ok: true }> {
    return await apiTryMany<{ ok: true }>(
        ["/api/breakers/ack", "/breakers/ack"],
        { method: "POST", body: JSON.stringify({}) }
    );
}

/* =========================================
 *       Opportunities (mapping)
 * ========================================= */
function toIso(x: any): string {
    try {
        if (!x) return new Date().toISOString();
        const d = new Date(x);
        return isNaN(d.getTime()) ? new Date().toISOString() : d.toISOString();
    } catch {
        return new Date().toISOString();
    }
}

function mapOppServerToUI(s: any): Opportunity {
    const pnlUsd = Number(s.pnlUsd ?? s.netProfitUsd ?? s.net_profit_usd ?? 0);
    const riskLevel = (s.riskLevel || s.risk || "").toString().toUpperCase();
    return {
        id: s.id,
        createdAt: toIso(s.createdAt ?? s.seenAt ?? s.time),
        network: "arbitrumOne",
        tokenA: s.tokenA ?? s.base ?? s.token0 ?? s.a,
        tokenB: s.tokenB ?? s.quote ?? s.token1 ?? s.b,
        feeAB: Number(s.feeAB ?? s.fee_a_b ?? 0),
        feeBA: Number(s.feeBA ?? s.fee_b_a ?? 0),
        useV2Second: !!(s.useV2Second ?? s.use_v2_second),
        amountInWei: String((s as any).amountInWei ?? s.amount_in_wei ?? ""),
        estOutWei: String((s as any).expectedOutWei ?? s.expected_out_wei ?? ""),
        estPnlWei: String((s as any).netProfitWei ?? s.net_profit_wei ?? ""),
        pnlUsd,
        source: s.source ?? "scan:v1",
        riskLevel: riskLevel as any,
        riskScore: Number(s.riskScore ?? s.risk_score ?? 0),
        lender: s.lender ?? s.flashLender ?? undefined,
        __raw: s,
    } as any;
}

/* =========================================
 *    Opportunities & Scanner endpoints
 * ========================================= */

/** Kick a single scan — tries multiple paths so you're covered. */
export async function scanOnce(): Promise<string[]> {
    const res = await apiTryMany<{ ok: true; created: number; ids: string[] }>(
        ["/api/opps/scan", "/api/opportunities/scan", "/opps/scan", "/opportunities/scan"],
        { method: "POST", body: JSON.stringify({}) }
    );
    return res.ids || [];
}

/**
 * Flexible:
 *  - getOpportunities(100)
 *  - getOpportunities({ limit: 100, profitable: true })
 */
export async function getOpportunities(
    limitOrParams?: number | { profitable?: boolean; limit?: number }
): Promise<Opportunity[]> {
    const params = typeof limitOrParams === "number" ? { limit: limitOrParams } : (limitOrParams ?? {});
    const q = new URLSearchParams();
    if (typeof params.limit === "number") q.set("limit", String(params.limit));
    if (params.profitable) q.set("profitable", "true");

    const body: any = await apiTryMany<any>([
        `/api/opps${q.size ? `?${q}` : ""}`,
        `/api/opportunities${q.size ? `?${q}` : ""}`,
        `/opps${q.size ? `?${q}` : ""}`,
        `/opportunities${q.size ? `?${q}` : ""}`,
    ]);

    const arr: any[] = Array.isArray(body)
        ? body
        : Array.isArray(body?.opportunities)
            ? body.opportunities
            : Array.isArray(body?.items)
                ? body.items
                : [];

    return arr.map(mapOppServerToUI);
}

/** Subscribe to opportunity stream with graceful fallbacks */
export function openOppStream(
    onMsg: (o: Opportunity) => void,
    onStatus?: (s: string) => void
): () => void {
    let es: EventSource | null = null;
    let timer: any = null;
    let closed = false;
    const tried = new Set<string>();

    // bounded dedupe store (avoids unbounded Set growth)
    const seen = new Map<string, number>();
    const markSeen = (id: string) => {
        seen.set(id, Date.now());
        if (seen.size > 1000) {
            const entries = [...seen.entries()].sort((a, b) => a[1] - b[1]);
            for (let i = 0; i < Math.floor(entries.length * 0.3); i++) {
                seen.delete(entries[i][0]);
            }
        }
    };
    const hasSeen = (id: string) => seen.has(id);

    const deliver = (raw: any) => {
        const obj = raw?.data && raw?.type ? raw.data : raw;
        if (!obj) return;
        const mapped = mapOppServerToUI(obj);
        if (!mapped?.id || hasSeen(mapped.id)) return;
        markSeen(mapped.id);
        onMsg(mapped);
    };

    const startPolling = () => {
        if (closed) return;
        onStatus?.("polling");
        const tick = async () => {
            if (closed) return;
            try {
                const list = await getOpportunities({ profitable: true, limit: 50 });
                for (const o of list) deliver(o);
            } catch {
                /* ignore transient errors */
            } finally {
                if (!closed) timer = setTimeout(tick, 1750);
            }
        };
        tick();
    };

    const trySSE = (absUrl: string, next: () => void) => {
        if (closed || tried.has(absUrl)) return next();
        tried.add(absUrl);

        if (typeof window === "undefined" || !(window as any).EventSource) {
            return next();
        }

        try {
            es = new EventSource(absUrl);
            es.addEventListener("open", () => onStatus?.("sse-open"));

            const handleError = () => {
                onStatus?.("sse-error");
                try { es?.close(); } catch { }
                es = null;
                if (!closed) next();
            };

            es.addEventListener("error", handleError);

            const handleAny = (ev: MessageEvent) => {
                try {
                    const parsed = JSON.parse(ev.data);
                    deliver(parsed);
                } catch { }
            };

            es.addEventListener("message", handleAny);
            es.addEventListener("opportunity", handleAny);
        } catch {
            next();
        }
    };

    // Build absolute candidates with joinUrl (so /api/api is never produced)
    const u1 = joinUrl("/sse?channel=opportunity");
    const u2 = joinUrl("/api/sse?channel=opportunity");
    const u3 = joinUrl("/api/opportunities/stream");
    const u4 = joinUrl("/opportunities/stream");

    const step4 = () => startPolling();
    const step3 = () => trySSE(u4, step4);
    const step2b = () => trySSE(u3, step3);
    const step2a = () => trySSE(u2, step2b);
    const step1 = () => trySSE(u1, step2a);

    step1();

    return () => {
        closed = true;
        try { es?.close(); } catch { }
        if (timer) clearTimeout(timer);
    };
}

export const streamOpportunities = openOppStream;

/* =========================================
 *            Executions
 * ========================================= */
export async function getExecutions(limit = 100): Promise<Execution[]> {
    try {
        const data = await apiTryMany<{ ok: true; executions: Execution[] }>(
            [`/api/executions?limit=${encodeURIComponent(limit)}`, `/executions?limit=${encodeURIComponent(limit)}`]
        );
        return data.executions || [];
    } catch (e) {
        if (e instanceof ApiError && (e.status === 404 || e.status === 501)) return [];
        throw e;
    }
}

export async function getExecution(id: string): Promise<Execution> {
    const data = await apiTryMany<{ ok: true; execution: Execution }>(
        [`/api/executions/${id}`, `/executions/${id}`]
    );
    return data.execution;
}

export async function getExecutionEvents(id: string): Promise<ExecutionEvent[]> {
    const data = await apiTryMany<{ ok: true; events: ExecutionEvent[] }>(
        [`/api/executions/${id}/events`, `/executions/${id}/events`]
    );
    return data.events || [];
}

/** Start execution for an opportunity — prefer path style, then legacy body route. */
export async function execute(oppId: string): Promise<ExecuteResponse> {
    try {
        const r1 = await apiTryMany<{ ok: boolean; executionId: string; status: string }>(
            [`/api/exec/${oppId}`, `/exec/${oppId}`],
            { method: "POST", body: JSON.stringify({}) }
        );
        if (r1?.executionId) {
            return { queued: true, id: r1.executionId, staleSeconds: 0 };
        }
    } catch (e) {
        if (!(e instanceof ApiError) || ![404, 405, 501].includes(e.status)) throw e;
    }

    // Legacy/manual body route
    const r2 = await apiTryMany<{ ok: boolean; executionId?: string; status?: string; reason?: string }>(
        ["/api/execute", "/execute"],
        { method: "POST", body: JSON.stringify({ id: oppId, force: false }) }
    );
    if (r2?.executionId) return { queued: true, id: r2.executionId, staleSeconds: 0 };
    return { queued: false, reason: r2?.reason || "unknown" };
}

/** Legacy helper exposed explicitly */
export async function manualExecute(id: string, force = false) {
    const res = await apiTryMany<{ ok: boolean; executionId: string; status: string }>(
        ["/api/execute", "/execute"],
        { method: "POST", body: JSON.stringify({ id, force }) }
    );
    if (res && (res as any).executionId) {
        return { queued: true, id: (res as any).executionId, staleSeconds: 0 } as ExecuteResponse;
    }
    return { queued: false, reason: "unknown" } as ExecuteResponse;
}

/** SSE stream for a specific execution with fallbacks */
export function openExecStream(
    executionId: string,
    onEvent: (ev: ExecutionEvent) => void,
    onStatus?: (s: string) => void
): () => void {
    let es: EventSource | null = null;

    const start = (absUrl: string, isFallback = false) => {
        try {
            es = new EventSource(absUrl);
            es.addEventListener("open", () => onStatus?.("sse-open"));
            es.addEventListener("error", () => {
                onStatus?.("sse-error");
                try { es?.close(); } catch { }
                es = null;
                if (!isFallback) {
                    start(joinUrl(`/api/executions/${encodeURIComponent(executionId)}/stream`), true);
                }
            });
            es.addEventListener("execution", (ev: MessageEvent) => {
                try {
                    const obj = JSON.parse(ev.data);
                    onEvent(obj as ExecutionEvent);
                } catch { }
            });
            es.addEventListener("message", (ev: MessageEvent) => {
                try {
                    const obj = JSON.parse(ev.data);
                    onEvent(obj as ExecutionEvent);
                } catch { }
            });
        } catch {
            // last resort: caller may poll getExecutionEvents
        }
    };

    if (typeof window !== "undefined" && (window as any).EventSource) {
        start(joinUrl(`/sse?channel=exec&execId=${encodeURIComponent(executionId)}`));
    }

    return () => {
        try { es?.close(); } catch { }
    };
}
