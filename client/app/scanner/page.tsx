'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import { GlassPanel, SectionTitle, Table } from '@/components/glass';
import type { Opportunity, ExecuteResponse } from '@/lib/types';
import { formatUsd, shortAddr } from '@/lib/format';
import { BASE, ApiError } from '@/lib/api';
import { Loader2, Play, ShieldCheck, ShieldAlert, Shield, Radio } from 'lucide-react';

/* ---------- Stable time formatting (prevents hydration mismatch) ---------- */
function timeHHMMSSutc(x: unknown): string {
    try {
        if (!x) return '—';
        const d = new Date(x as any);
        if (isNaN(d.getTime())) return '—';
        // UTC HH:MM:SS, deterministic on server and client
        return d.toISOString().slice(11, 19) + 'Z';
    } catch {
        return '—';
    }
}
function timeISODateUTC(x: unknown): string {
    try {
        if (!x) return '—';
        const d = new Date(x as any);
        if (isNaN(d.getTime())) return '—';
        return d.toISOString().slice(0, 19).replace('T', ' ') + 'Z';
    } catch {
        return '—';
    }
}

/* ---------- URL, auth & fetch helpers (fix /api/api and add tokens) ---------- */
function urlFor(path: string): string {
    const base = BASE.replace(/\/+$/, '');
    const p = path.startsWith('/') ? path : `/${path}`;
    if (base.endsWith('/api') && p.startsWith('/api/')) {
        // Base already has /api; drop duplicate
        return `${base}${p.slice(4)}`;
    }
    return `${base}${p}`;
}
function authHeaders(): Record<string, string> {
    const h: Record<string, string> = { 'Content-Type': 'application/json' };
    const op = process.env.NEXT_PUBLIC_OPERATOR_TOKEN;
    const admin = process.env.NEXT_PUBLIC_ADMIN_TOKEN;
    const view = process.env.NEXT_PUBLIC_VIEWER_TOKEN;
    if (op) h.Authorization = `Bearer ${op}`;
    else if (admin) h.Authorization = `Bearer ${admin}`;
    else if (view) h.Authorization = `Bearer ${view}`;
    return h;
}
async function tryFetch<T>(path: string, init?: RequestInit): Promise<T> {
    const res = await fetch(urlFor(path), {
        cache: 'no-store',
        headers: { ...authHeaders(), ...(init?.headers || {}) },
        ...init,
    });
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
async function safeApi<T>(paths: string[], init?: RequestInit): Promise<T> {
    let lastErr: any = null;
    for (const p of paths) {
        try {
            return await tryFetch<T>(p, init);
        } catch (e) {
            lastErr = e;
            if (e instanceof ApiError && e.status === 404) continue; // try next candidate
            throw e; // bubble non-404s
        }
    }
    if (lastErr) throw lastErr;
    throw new Error('No endpoint matched');
}

/* ---------- Mapping helpers (tolerate backend shape drift) ---------- */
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
    const riskLevel = (s.riskLevel || s.risk || '').toString().toUpperCase();
    return {
        id: s.id,
        createdAt: toIso(s.createdAt ?? s.seenAt ?? s.time),
        network: 'arbitrumOne',
        tokenA: s.tokenA ?? s.base ?? s.token0 ?? s.a,
        tokenB: s.tokenB ?? s.quote ?? s.token1 ?? s.b,
        feeAB: Number(s.feeAB ?? s.fee_a_b ?? 0),
        feeBA: Number(s.feeBA ?? s.fee_b_a ?? 0),
        useV2Second: !!s.useV2Second,
        amountInWei: String((s as any).amountInWei ?? (s as any).amount_in ?? ''),
        estOutWei: String((s as any).expectedOutWei ?? (s as any).est_out ?? ''),
        estPnlWei: String((s as any).netProfitWei ?? (s as any).pnl_wei ?? ''),
        pnlUsd,
        source: s.source ?? 'scan:v1',
        riskLevel: riskLevel as any,
        riskScore: Number(s.riskScore ?? s.risk_score ?? 0),
        lender: s.lender ?? s.flashLender ?? undefined,
        __raw: s,
    } as any;
}

/* ---------- Scanner API (page-scoped, resilient) ---------- */
async function getOpportunitiesSafe(params?: { profitable?: boolean; limit?: number }): Promise<Opportunity[]> {
    const q = new URLSearchParams();
    if (typeof params?.limit === 'number') q.set('limit', String(params.limit));
    if (params?.profitable) q.set('profitable', 'true');

    const paths = [
        `/api/opps${q.size ? `?${q}` : ''}`,
        `/api/opportunities${q.size ? `?${q}` : ''}`,
        `/opps${q.size ? `?${q}` : ''}`,
        `/opportunities${q.size ? `?${q}` : ''}`,
    ];

    const body: any = await safeApi<any>(paths);
    const arr: any[] = Array.isArray(body)
        ? body
        : Array.isArray(body?.opportunities)
            ? body.opportunities
            : Array.isArray(body?.items)
                ? body.items
                : [];
    return arr.map(mapOppServerToUI);
}

async function scanOnceSafe(): Promise<string[]> {
    const body = await safeApi<{ ok: true; created: number; ids: string[] }>(
        ['/api/opps/scan', '/api/opportunities/scan', '/opps/scan', '/opportunities/scan'],
        { method: 'POST', body: JSON.stringify({}) }
    );
    return body?.ids ?? [];
}

async function runDiscoverySafe(): Promise<void> {
    try {
        await safeApi<{ ok: true; discovered?: number; tookMs?: number }>(
            ['/api/discovery/run', '/discovery/run'],
            { method: 'POST', body: JSON.stringify({}) }
        );
    } catch (e) {
        // Fallback: some servers only expose token autodiscovery
        await safeApi<{ ok: true }>(['/api/tokens/auto/discover', '/tokens/auto/discover'], {
            method: 'POST',
            body: JSON.stringify({}),
        });
    }
}

async function executePathFirstSafe(oppId: string): Promise<ExecuteResponse> {
    try {
        const r1 = await safeApi<{ ok: boolean; executionId: string; status: string }>(
            [`/api/exec/${encodeURIComponent(oppId)}`, `/exec/${encodeURIComponent(oppId)}`],
            { method: 'POST', body: JSON.stringify({}) }
        );
        if (r1?.executionId) {
            return { queued: true, id: r1.executionId, staleSeconds: 0 };
        }
    } catch (e) {
        if (!(e instanceof ApiError) || ![404, 405, 501].includes(e.status)) throw e;
    }

    // Legacy/manual body route
    const r2 = await safeApi<{ ok: boolean; executionId?: string; status?: string; reason?: string }>(
        ['/api/execute', '/execute'],
        { method: 'POST', body: JSON.stringify({ id: oppId, force: false }) }
    );
    if (r2?.executionId) return { queued: true, id: r2.executionId, staleSeconds: 0 };
    return { queued: false, reason: r2?.['reason'] || 'unknown' };
}

/* ---------- SSE stream (tries root /sse first, then API), then polling ---------- */
function openOppStreamSmart(
    onMsg: (o: Opportunity) => void,
    onStatus?: (s: string) => void
): () => void {
    let es: EventSource | null = null;
    let timer: any = null;
    let closed = false;

    // bounded dedupe
    const seen = new Map<string, number>();
    const markSeen = (id: string) => {
        seen.set(id, Date.now());
        if (seen.size > 1000) {
            const entries = [...seen.entries()].sort((a, b) => a[1] - b[1]);
            for (let i = 0; i < Math.floor(entries.length * 0.3); i++) seen.delete(entries[i][0]);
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
        onStatus?.('polling');
        const tick = async () => {
            if (closed) return;
            try {
                const list = await getOpportunitiesSafe({ profitable: true, limit: 50 });
                for (const o of list) deliver(o);
            } catch {
                /* swallow transient errors */
            } finally {
                if (!closed) timer = setTimeout(tick, 1750);
            }
        };
        tick();
    };

    const trySSE = (url: string, next: () => void) => {
        if (closed) return next();
        if (typeof window === 'undefined' || !(window as any).EventSource) return next();

        try {
            es = new EventSource(url);
            es.addEventListener('open', () => onStatus?.('sse-open'));
            es.addEventListener('error', () => {
                onStatus?.('sse-error');
                try { es?.close(); } catch { }
                es = null;
                if (!closed) next();
            });
            const handleAny = (ev: MessageEvent) => {
                try {
                    const parsed = JSON.parse(ev.data);
                    deliver(parsed);
                } catch { }
            };
            es.addEventListener('message', handleAny);
            es.addEventListener('opportunity', handleAny);
        } catch {
            next();
        }
    };

    // Build candidates:
    const urls: string[] = [];
    // root first (covers BASE='/api' case)
    if (typeof window !== 'undefined') {
        urls.push(`${window.location.origin}/sse?channel=opportunity`);
    }
    // api-aware joins
    urls.push(urlFor('/sse?channel=opportunity'));
    urls.push(urlFor('/api/sse?channel=opportunity'));
    urls.push(urlFor('/api/opportunities/stream'));
    urls.push(urlFor('/opportunities/stream'));

    // iterate
    let idx = 0;
    const next = () => {
        if (idx >= urls.length) return startPolling();
        const u = urls[idx++];
        trySSE(u, next);
    };
    next();

    return () => {
        closed = true;
        try { es?.close(); } catch { }
        if (timer) clearTimeout(timer);
    };
}

/* ---------- Sorting / risk helpers ---------- */
type SortKey = 'time' | 'pnl' | 'route';
type RiskLevel = 'low' | 'medium' | 'high';

function routeLabel(o: Opportunity) {
    return `${o.feeAB !== 0 ? 'UniV3' : 'CamelotV2'} → ${o.useV2Second ? 'CamelotV2' : 'UniV3'}`;
}

/** Prefer backend risk (LOW/MEDIUM/HIGH); fallback to heuristic if missing. */
function deriveRisk(o: Opportunity): { level: RiskLevel; pct: number } {
    const backendLevel = (o as any).riskLevel as 'LOW' | 'MEDIUM' | 'HIGH' | undefined;
    const backendScore = typeof (o as any).riskScore === 'number' ? (o as any).riskScore : undefined;

    if (backendLevel) {
        const lvl: RiskLevel = backendLevel === 'LOW' ? 'low' : backendLevel === 'HIGH' ? 'high' : 'medium';
        // Convert 0..100 to confidence pct (lower score => safer). Invert: 100 - score.
        const pct = typeof backendScore === 'number' ? Math.max(0, Math.min(100, 100 - backendScore)) : 70;
        return { level: lvl, pct };
    }

    // Fallback heuristic
    const pnl = Math.max(0, o.pnlUsd || 0);
    const now = Date.now();
    const seen = new Date(o.createdAt).getTime() || now;
    const ageSec = Math.max(0, (now - seen) / 1000);
    const pnlScore = Math.max(0, Math.min(1, pnl / 10));
    const freshness = ageSec <= 15 ? 1 : ageSec <= 60 ? 0.7 : ageSec <= 180 ? 0.4 : 0.2;
    const leg1 = o.feeAB !== 0 ? 'UniV3' : 'CamelotV2';
    const leg2 = o.useV2Second ? 'CamelotV2' : 'UniV3';
    const routerScore = leg1 === 'UniV3' && leg2 === 'UniV3' ? 1.0 : leg1 === 'UniV3' || leg2 === 'UniV3' ? 0.9 : 0.8;
    const conf = 0.5 * pnlScore + 0.3 * freshness + 0.2 * routerScore;
    const pct = Math.round(conf * 100);
    const level: RiskLevel = conf >= 0.7 ? 'low' : conf >= 0.4 ? 'medium' : 'high';
    return { level, pct };
}

// Rank so that low risk + higher pnl rises to the top
function rankScore(o: Opportunity) {
    const { level } = deriveRisk(o);
    const riskWeight = level === 'low' ? 1.25 : level === 'medium' ? 1.0 : 0.7;
    return (o.pnlUsd ?? 0) * riskWeight;
}

function RiskPill({ level, pct }: { level: RiskLevel; pct: number }) {
    const cls =
        level === 'low'
            ? 'bg-emerald-500/20 text-emerald-200 border-emerald-400/30'
            : level === 'high'
                ? 'bg-rose-500/20 text-rose-200 border-rose-400/30'
                : 'bg-amber-500/20 text-amber-200 border-amber-400/30';
    return (
        <span className={`px-2 py-0.5 text-xs rounded-full border ${cls}`}>
            {level} ({pct}%)
        </span>
    );
}

export default function ScannerPage() {
    const [items, setItems] = useState<Opportunity[]>([]);
    const [loading, setLoading] = useState(true);
    const [sortBy, setSortBy] = useState<SortKey>('time');
    const [desc, setDesc] = useState(true);
    const [executingId, setExecutingId] = useState<string | null>(null);
    const [queuedIds, setQueuedIds] = useState<Set<string>>(new Set());
    const [sseStatus, setSseStatus] = useState<'idle' | 'sse-open' | 'polling' | 'sse-error'>('idle');

    const stopRef = useRef<null | (() => void)>(null);

    useEffect(() => {
        let alive = true;
        (async () => {
            try {
                setLoading(true);
                const first = await getOpportunitiesSafe({ limit: 100 });
                if (!alive) return;
                setItems(first);
            } finally {
                if (alive) setLoading(false);
            }
        })();

        // Live stream (SSE or polling fallback)
        const stopper = openOppStreamSmart(
            (o: Opportunity) => {
                setItems((prev) => {
                    if (!o?.id) return prev;
                    if (prev.some((x) => x.id === o.id)) return prev;
                    return [o as Opportunity, ...prev].slice(0, 250);
                });
            },
            (status) => setSseStatus((status as any) || 'idle')
        );

        stopRef.current = () => {
            try {
                if (typeof (stopper as any) === 'function') {
                    (stopper as any)();
                } else {
                    (stopper as any)?.close?.();
                }
            } catch { }
        };

        return () => {
            alive = false;
            stopRef.current?.();
        };
    }, []);

    const best = useMemo(() => {
        if (!items.length) return null;
        return [...items].sort((a, b) => rankScore(b) - rankScore(a))[0] ?? null;
    }, [items]);

    const { lowTop, medTop, highTop } = useMemo(() => {
        const low: Opportunity[] = [];
        const med: Opportunity[] = [];
        const high: Opportunity[] = [];
        for (const it of items) {
            const lvl = deriveRisk(it).level;
            if (lvl === 'low') low.push(it);
            else if (lvl === 'high') high.push(it);
            else med.push(it);
        }
        low.sort((a, b) => b.pnlUsd - a.pnlUsd);
        med.sort((a, b) => b.pnlUsd - a.pnlUsd);
        high.sort((a, b) => b.pnlUsd - a.pnlUsd);
        return { lowTop: low.slice(0, 3), medTop: med.slice(0, 3), highTop: high.slice(0, 3) };
    }, [items]);

    const sorted = useMemo(() => {
        const arr = [...items];
        arr.sort((a, b) => {
            if (sortBy === 'pnl') return (a.pnlUsd - b.pnlUsd) * (desc ? -1 : 1);
            if (sortBy === 'route') {
                const rA = routeLabel(a);
                const rB = routeLabel(b);
                return rA.localeCompare(rB) * (desc ? -1 : 1);
            }
            return (new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime()) * (desc ? -1 : 1);
        });
        return arr;
    }, [items, sortBy, desc]);

    const executeQuick = async (id: string) => {
        setExecutingId(id);
        try {
            const res = await executePathFirstSafe(id);

            if (res && (res as any).queued) {
                setQueuedIds((prev) => {
                    const next = new Set(prev);
                    next.add(id);
                    return next;
                });
                alert(
                    `Queued ✔  id=${(res as any).id}  (staleWindow=${(res as any).staleSeconds}s)` +
                    ((res as any).note ? `\n\n${(res as any).note}` : '')
                );
            } else {
                alert((res as any)?.reason || 'Not queued');
            }
        } catch (e) {
            if (e instanceof ApiError) {
                if (e.status === 401 || e.status === 403) {
                    alert('Unauthorized. Operator token required for execute. (Dev: set NEXT_PUBLIC_OPERATOR_TOKEN or use server proxy)');
                } else if (e.status === 409) {
                    setQueuedIds((prev) => new Set(prev).add(id));
                    alert('Already queued or currently reserved by executor. Check the Executions page.');
                } else if (e.status === 423) {
                    alert('Bot is paused or breaker is tripped. Resume/ack required.');
                } else if (e.status === 404) {
                    alert('This opportunity is no longer available (stale/expired).');
                } else {
                    alert(e.body?.reason || e.message);
                }
            } else {
                alert((e as Error).message);
            }
        } finally {
            setExecutingId(null);
        }
    };

    const ssePill =
        sseStatus === 'sse-open'
            ? { text: 'Live (SSE)', cls: 'bg-emerald-500/15 text-emerald-200 ring-emerald-400/30' }
            : sseStatus === 'polling'
                ? { text: 'Polling', cls: 'bg-amber-500/15 text-amber-200 ring-amber-400/30' }
                : sseStatus === 'sse-error'
                    ? { text: 'SSE error', cls: 'bg-rose-500/15 text-rose-200 ring-rose-400/30' }
                    : { text: 'Idle', cls: 'bg-white/10 text-white/70 ring-white/20' };

    return (
        <div className="space-y-6">
            {/* Top: Best Opportunity */}
            <GlassPanel>
                <SectionTitle
                    title="Best Opportunity"
                    subtitle="Weighted by risk (favoring low) and profit."
                    right={
                        <div className={`flex items-center gap-2 rounded-md px-2 py-1 text-xs ring-1 ${ssePill.cls}`}>
                            <Radio className="h-3.5 w-3.5" />
                            <span>{ssePill.text}</span>
                        </div>
                    }
                />
                {best ? (
                    <div className="grid grid-cols-1 md:grid-cols-4 gap-4">
                        <div className="md:col-span-3 rounded-xl border border-white/10 bg-gradient-to-br from-white/[0.06] to-white/[0.02] p-4">
                            <div className="flex items-center justify-between">
                                <div className="text-lg font-semibold">{formatUsd(best.pnlUsd)}</div>
                                {(() => {
                                    const r = deriveRisk(best);
                                    return <RiskPill level={r.level} pct={r.pct} />;
                                })()}
                            </div>
                            <div className="mt-2 text-white/80">
                                Route: <span className="text-white/90">{routeLabel(best)}</span>
                            </div>
                            <div className="mt-1 text-sm text-white/70">
                                Base: {shortAddr(best.tokenA)} &nbsp;•&nbsp; Quote: {shortAddr(best.tokenB)}
                            </div>
                            <div className="mt-1 text-xs text-white/50">Seen (UTC): {timeISODateUTC(best.createdAt)}</div>
                        </div>
                        <div className="flex md:flex-col gap-2">
                            <button
                                onClick={() => executeQuick(best.id)}
                                disabled={executingId === best.id || queuedIds.has(best.id)}
                                className="inline-flex flex-1 items-center justify-center gap-2 rounded-lg bg-emerald-500/15 px-3 py-2 text-sm text-emerald-200 ring-1 ring-emerald-400/30 hover:bg-emerald-500/20 disabled:opacity-50"
                            >
                                {executingId === best.id ? <Loader2 className="h-4 w-4 animate-spin" /> : <Play className="h-4 w-4" />}
                                {queuedIds.has(best.id) ? 'Queued' : 'Execute'}
                            </button>
                            <Link
                                href={`/execute/${best.id}`}
                                className="inline-flex flex-1 items-center justify-center gap-2 rounded-lg bg-white/5 px-3 py-2 text-sm text-white/80 ring-1 ring-white/10 hover:bg-white/10"
                            >
                                <ShieldCheck className="h-4 w-4" />
                                Review
                            </Link>
                        </div>
                    </div>
                ) : (
                    <div className="py-6 text-center text-white/60">{loading ? 'Finding opportunities…' : 'No candidates yet.'}</div>
                )}
            </GlassPanel>

            {/* Buckets: Low / Medium / High */}
            <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
                <BucketCard
                    title="Low Risk"
                    icon={<Shield className="h-4 w-4" />}
                    color="emerald"
                    items={lowTop}
                    executingId={executingId}
                    queuedIds={queuedIds}
                    onExecute={executeQuick}
                />
                <BucketCard
                    title="Medium Risk"
                    icon={<Shield className="h-4 w-4" />}
                    color="amber"
                    items={medTop}
                    executingId={executingId}
                    queuedIds={queuedIds}
                    onExecute={executeQuick}
                />
                <BucketCard
                    title="High Risk"
                    icon={<ShieldAlert className="h-4 w-4" />}
                    color="rose"
                    items={highTop}
                    executingId={executingId}
                    queuedIds={queuedIds}
                    onExecute={executeQuick}
                />
            </div>

            {/* Full List */}
            <GlassPanel>
                <SectionTitle
                    title="All Opportunities"
                    subtitle="Live stream + history. Execute hands off to the guarded backend executor."
                    right={
                        <div className="flex items-center gap-3">
                            {/* Kickstart tools */}
                            <button
                                onClick={async () => {
                                    try {
                                        const ids = await scanOnceSafe();
                                        alert(`Scan queued ✓ (${ids.length} new)`);
                                    } catch (e: any) {
                                        alert(e?.message ?? 'Scan failed');
                                    }
                                }}
                                className="rounded-md bg-white/5 px-3 py-1 text-sm text-white/80 ring-1 ring-white/10 hover:bg-white/10"
                                title="Trigger one scan on the backend"
                            >
                                Scan once
                            </button>
                            <button
                                onClick={async () => {
                                    try {
                                        await runDiscoverySafe();
                                        alert('Discovery kicked off ✓');
                                    } catch (e: any) {
                                        alert(e?.message ?? 'Discovery failed');
                                    }
                                }}
                                className="rounded-md bg-white/5 px-3 py-1 text-sm text-white/80 ring-1 ring-white/10 hover:bg-white/10"
                                title="Re-discover tokens & pools"
                            >
                                Discovery
                            </button>

                            <SortControl value={sortBy} onChange={setSortBy} />
                            <button
                                onClick={() => setDesc((d) => !d)}
                                className="rounded-md bg-white/5 px-3 py-1 text-sm text-white/80 ring-1 ring-white/10 hover:bg-white/10"
                                title="Toggle sort direction"
                            >
                                {desc ? 'Desc' : 'Asc'}
                            </button>
                        </div>
                    }
                />

                <div className="overflow-hidden rounded-lg border border-white/10">
                    <Table>
                        <thead className="bg-white/[0.04]">
                            <tr className="text-left">
                                <th className="px-4 py-2">When (UTC)</th>
                                <th className="px-4 py-2">Base</th>
                                <th className="px-4 py-2">Quote</th>
                                <th className="px-4 py-2">Route</th>
                                <th className="px-4 py-2">Risk</th>
                                <th className="px-4 py-2 text-right">Est. PnL (USD)</th>
                                <th className="px-4 py-2 text-right">Actions</th>
                            </tr>
                        </thead>
                        <tbody>
                            {sorted.length ? (
                                sorted.map((o) => {
                                    const r = deriveRisk(o);
                                    const isQueued = queuedIds.has(o.id);
                                    return (
                                        <tr key={o.id} className="border-t border-white/10 hover:bg-white/[0.02]">
                                            <td className="px-4 py-2 text-white/70">{timeHHMMSSutc(o.createdAt)}</td>
                                            <td className="px-4 py-2">{shortAddr(o.tokenA)}</td>
                                            <td className="px-4 py-2">{shortAddr(o.tokenB)}</td>
                                            <td className="px-4 py-2 text-white/70">{routeLabel(o)}</td>
                                            <td className="px-4 py-2">
                                                <RiskPill level={r.level} pct={r.pct} />
                                            </td>
                                            <td className="px-4 py-2 text-right font-medium">{formatUsd(o.pnlUsd)}</td>
                                            <td className="px-4 py-2 text-right">
                                                <div className="flex items-center justify-end gap-2">
                                                    <button
                                                        onClick={() => executeQuick(o.id)}
                                                        disabled={executingId === o.id || isQueued}
                                                        className="inline-flex items-center gap-2 rounded-md bg-emerald-500/15 px-3 py-1.5 text-xs text-emerald-300 ring-1 ring-emerald-400/30 hover:bg-emerald-500/20 disabled:opacity-50"
                                                        title={isQueued ? 'Already queued' : 'Quick execute (will re-quote with safety checks)'}
                                                    >
                                                        {executingId === o.id ? (
                                                            <Loader2 className="h-3.5 w-3.5 animate-spin" />
                                                        ) : (
                                                            <Play className="h-3.5 w-3.5" />
                                                        )}
                                                        {isQueued ? 'Queued' : 'Execute'}
                                                    </button>
                                                    <Link
                                                        className="inline-flex items-center gap-2 rounded-md bg-white/5 px-3 py-1.5 text-xs text-white/80 ring-1 ring-white/10 hover:bg-white/10"
                                                        href={`/execute/${o.id}`}
                                                        title="Manual review & finalization"
                                                    >
                                                        <ShieldCheck className="h-3.5 w-3.5" />
                                                        Review
                                                    </Link>
                                                </div>
                                            </td>
                                        </tr>
                                    );
                                })
                            ) : (
                                <tr>
                                    <td colSpan={7} className="px-4 py-6 text-center text-white/60">
                                        {loading ? 'Loading…' : 'No opportunities yet.'}
                                    </td>
                                </tr>
                            )}
                        </tbody>
                    </Table>
                </div>
            </GlassPanel>
        </div>
    );
}

function BucketCard({
    title,
    icon,
    color,
    items,
    executingId,
    queuedIds,
    onExecute,
}: {
    title: string;
    icon: React.ReactNode;
    color: 'emerald' | 'amber' | 'rose';
    items: Opportunity[];
    executingId: string | null;
    queuedIds: Set<string>;
    onExecute: (id: string) => void;
}) {
    const ring = color === 'emerald' ? 'ring-emerald-400/30' : color === 'rose' ? 'ring-rose-400/30' : 'ring-amber-400/30';

    return (
        <GlassPanel>
            <div className="mb-3 flex items-center justify-between">
                <div className="flex items-center gap-2 text-white/85">
                    {icon}
                    <span className="font-semibold">{title}</span>
                </div>
                <span className="text-xs text-white/50">{items.length ? `Top ${items.length}` : '—'}</span>
            </div>
            <div className="space-y-3">
                {items.length ? (
                    items.map((o) => {
                        const r = deriveRisk(o);
                        const isQueued = queuedIds.has(o.id);
                        return (
                            <div key={o.id} className="rounded-lg border border-white/10 bg-white/[0.04] p-3">
                                <div className="flex items-center justify-between">
                                    <div className="text-sm font-medium">{formatUsd(o.pnlUsd)}</div>
                                    <RiskPill level={r.level} pct={r.pct} />
                                </div>
                                <div className="mt-1 text-xs text-white/70">{routeLabel(o)}</div>
                                <div className="mt-1 text-[11px] text-white/50">
                                    {shortAddr(o.tokenA)} → {shortAddr(o.tokenB)} &nbsp;•&nbsp; {timeHHMMSSutc(o.createdAt)}
                                </div>
                                <div className="mt-2 flex items-center gap-2">
                                    <button
                                        onClick={() => onExecute(o.id)}
                                        disabled={executingId === o.id || isQueued}
                                        className={`inline-flex items-center gap-2 rounded-md px-2.5 py-1.5 text-xs text-white/85 ring-1 ${ring} bg-white/5 hover:bg-white/10 disabled:opacity-50`}
                                        title={isQueued ? 'Already queued' : 'Quick execute'}
                                    >
                                        {executingId === o.id ? (
                                            <Loader2 className="h-3.5 w-3.5 animate-spin" />
                                        ) : (
                                            <Play className="h-3.5 w-3.5" />
                                        )}
                                        {isQueued ? 'Queued' : 'Execute'}
                                    </button>
                                    <Link
                                        href={`/execute/${o.id}`}
                                        className="inline-flex items-center gap-2 rounded-md bg-white/5 px-2.5 py-1.5 text-xs text-white/80 ring-1 ring-white/10 hover:bg-white/10"
                                    >
                                        <ShieldCheck className="h-3.5 w-3.5" />
                                        Review
                                    </Link>
                                </div>
                            </div>
                        );
                    })
                ) : (
                    <div className="py-6 text-center text-white/60">No items yet.</div>
                )}
            </div>
        </GlassPanel>
    );
}

function SortControl({ value, onChange }: { value: 'time' | 'pnl' | 'route'; onChange: (v: 'time' | 'pnl' | 'route') => void }) {
    return (
        <div className="inline-flex items-center gap-2">
            <span className="text-sm text-white/60">Sort</span>
            <select
                value={value}
                onChange={(e) => onChange(e.target.value as any)}
                className="rounded-md bg-white/5 px-2 py-1 text-sm text-white/90 ring-1 ring-white/10"
            >
                <option value="time">Time</option>
                <option value="pnl">PnL</option>
                <option value="route">Route</option>
            </select>
        </div>
    );
}
