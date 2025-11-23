'use client';

import { useEffect, useMemo, useState } from 'react';
import { useParams } from 'next/navigation';
import Link from 'next/link';
import { GlassPanel, SectionTitle, Table } from '@/components/glass';
import { ApiError, api, getOpportunities, manualExecute, execute } from '@/lib/api';
import type { ExecuteResponse, Opportunity } from '@/lib/types';
import { shortAddr, formatUsd } from '@/lib/format';
import { ArrowLeft, Loader2, ShieldAlert, Play } from 'lucide-react';

/* ---------- helpers to normalize server shapes (mirror lib/api.ts mapping) ---------- */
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
        createdAt: toIso(s.createdAt),
        network: 'arbitrumOne',
        tokenA: s.tokenA,
        tokenB: s.tokenB,
        feeAB: Number(s.feeAB ?? 0),
        feeBA: Number(s.feeBA ?? 0),
        useV2Second: !!(s.useV2Second ?? s.use_v2_second),
        amountInWei: String((s as any).amountInWei ?? s.amount_in_wei ?? ''),
        estOutWei: String((s as any).expectedOutWei ?? s.expected_out_wei ?? ''),
        estPnlWei: String((s as any).netProfitWei ?? s.net_profit_wei ?? ''),
        pnlUsd,
        source: s.source ?? 'scan:v1',
        riskLevel: riskLevel as any,
        riskScore: Number(s.riskScore ?? 0),
        lender: s.lender,
        __raw: s,
    } as any;
}

/** Try single-opportunity endpoints, then fall back to list-search */
async function fetchOpportunityById(id: string): Promise<Opportunity | null> {
    const paths = ['/api/opps', '/api/opportunities', '/opps', '/opportunities'];

    for (const base of paths) {
        try {
            const body: any = await api<any>(`${base}/${encodeURIComponent(id)}`);
            const obj =
                body?.opportunity ??
                body?.item ??
                (body && typeof body === 'object' && (body.id || body.createdAt) ? body : null);
            if (obj) return mapOppServerToUI(obj);
        } catch (e) {
            if (e instanceof ApiError && e.status === 404) {
                // try next shape
                continue;
            }
            // other errors are meaningful (auth, 5xx, etc.)
            throw e;
        }
    }

    // final fallback: search recent list
    const list = await getOpportunities(200);
    return list.find((x) => x.id === id) || null;
}

/* ---------- Page ---------- */
export default function ExecuteByIdPage() {
    const params = useParams<{ id: string }>();
    const id = (params?.id as string) || '';

    const [opp, setOpp] = useState<Opportunity | null>(null);
    const [loading, setLoading] = useState<boolean>(true);
    const [force, setForce] = useState<boolean>(false);
    const [submitting, setSubmitting] = useState<boolean>(false);
    const [result, setResult] = useState<ExecuteResponse | null>(null);
    const [error, setError] = useState<string | null>(null);
    const [hasQueued, setHasQueued] = useState<boolean>(false);

    useEffect(() => {
        if (!id) {
            setError('Missing opportunity id');
            setLoading(false);
            return;
        }
        (async () => {
            setLoading(true);
            setError(null);
            try {
                const o = await fetchOpportunityById(id);
                setOpp(o);
                if (!o) setError('Opportunity not found. It may have expired.');
            } catch (e) {
                setError(e instanceof Error ? e.message : 'Failed to load opportunity');
            } finally {
                setLoading(false);
            }
        })();
    }, [id]);

    const routeLabel = useMemo(() => {
        if (!opp) return '—';
        const leg1 = opp.feeAB !== 0 ? 'UniV3' : 'CamelotV2';
        const leg2 = opp.useV2Second ? 'CamelotV2' : 'UniV3';
        return `${leg1} → ${leg2}`;
    }, [opp]);

    const onExecute = async () => {
        if (!opp) return;
        setSubmitting(true);
        setError(null);
        setResult(null);
        try {
            let r: ExecuteResponse | undefined;

            // if user toggled Force, go straight to manual route so we can pass { force }
            if (force) {
                r = await manualExecute(opp.id, true);
            } else {
                // prefer path-style execute first, then fall back to manual
                try {
                    r = await execute(opp.id);
                } catch (e) {
                    if (e instanceof ApiError && (e.status === 404 || e.status === 405 || e.status === 501)) {
                        r = await manualExecute(opp.id, false);
                    } else {
                        throw e;
                    }
                }
            }

            setResult(r!);
            if (r?.queued) setHasQueued(true);
        } catch (e) {
            if (e instanceof ApiError) {
                if (e.status === 401 || e.status === 403) {
                    setResult({ queued: false, reason: 'Unauthorized: operator token required to execute.' });
                } else if (e.status === 409) {
                    setHasQueued(true);
                    setResult({ queued: false, reason: e.body?.reason || 'Already queued/reserved' });
                } else if (e.status === 423) {
                    setResult({ queued: false, reason: 'Bot is paused or breaker is tripped. Resume/ack required.' });
                } else if (e.status === 404) {
                    setResult({ queued: false, reason: 'Opportunity is stale/missing.' });
                } else {
                    setResult({ queued: false, reason: e.body?.reason || e.message });
                }
            } else {
                setResult({ queued: false, reason: (e as Error).message });
            }
        } finally {
            setSubmitting(false);
        }
    };

    return (
        <div className="space-y-6">
            <div className="flex items-center justify-between">
                <Link href="/scanner" className="inline-flex items-center gap-2 text-sm text-white/70 hover:text-white">
                    <ArrowLeft className="h-4 w-4" />
                    Back to Scanner
                </Link>
            </div>

            <GlassPanel>
                <SectionTitle
                    title="Manual Execution"
                    subtitle={opp ? `Opportunity • ${new Date(opp.createdAt).toLocaleString()}` : loading ? 'Loading…' : '—'}
                    right={
                        opp ? (
                            <div className="text-right">
                                <div className="text-sm text-white/60">Est. PnL</div>
                                <div className="text-lg font-semibold">{formatUsd(opp.pnlUsd)}</div>
                            </div>
                        ) : null
                    }
                />

                {/* Safety note */}
                <div className="mt-2 rounded-lg border border-amber-400/20 bg-amber-500/10 p-3 text-sm text-amber-200 ring-1 ring-amber-400/30">
                    <div className="flex items-start gap-2">
                        <ShieldAlert className="mt-0.5 h-4 w-4 flex-none" />
                        <p>
                            The executor re-quotes the route and enforces on-chain slippage &amp; min-profit. If price moved or
                            gas/caps fail, the tx will not be sent.
                        </p>
                    </div>
                </div>

                {/* Details */}
                <div className="mt-4 overflow-hidden rounded-lg border border-white/10">
                    <Table>
                        <thead className="bg-white/[0.04] text-slate-300">
                            <tr>
                                <th className="px-4 py-2 text-left font-medium">Field</th>
                                <th className="px-4 py-2 text-left font-medium">Value</th>
                            </tr>
                        </thead>
                        <tbody className="divide-y divide-white/5">
                            <Row name="ID" value={id || '—'} />
                            <Row name="Network" value={opp?.network || '—'} />
                            <Row name="Base (tokenA)" value={opp ? shortAddr(opp.tokenA) : '—'} />
                            <Row name="Quote (tokenB)" value={opp ? shortAddr(opp.tokenB) : '—'} />
                            <Row name="Route" value={routeLabel} />
                            <Row name="Estimated PnL (USD)" value={opp ? formatUsd(opp.pnlUsd) : '—'} />
                            <Row name="Source" value={opp?.source || '—'} />
                            <Row name="Created" value={opp ? new Date(opp.createdAt).toLocaleString() : '—'} />
                        </tbody>
                    </Table>
                </div>

                {/* Controls */}
                <div className="mt-4 flex flex-wrap items-center justify-between gap-3">
                    <label className="flex items-center gap-2 text-sm text-white/80">
                        <input
                            type="checkbox"
                            className="h-4 w-4"
                            checked={force}
                            onChange={(e) => setForce(e.target.checked)}
                        />
                        Force send if near-stale (let executor attempt anyway)
                    </label>

                    <button
                        onClick={onExecute}
                        disabled={!opp || submitting || hasQueued}
                        className="inline-flex items-center gap-2 rounded-lg bg-emerald-600/80 px-4 py-2 text-sm text-white hover:bg-emerald-600 disabled:opacity-50"
                    >
                        {submitting ? <Loader2 className="h-4 w-4 animate-spin" /> : <Play className="h-4 w-4" />}
                        {hasQueued ? 'Queued' : 'Execute'}
                    </button>
                </div>

                {/* Result / Error */}
                {result ? (
                    <div
                        className={`mt-4 rounded-lg p-3 text-sm ring-1 ${result.queued
                                ? 'border-emerald-400/20 bg-emerald-500/10 text-emerald-200 ring-emerald-400/30'
                                : 'border-rose-400/20 bg-rose-500/10 text-rose-200 ring-rose-400/30'
                            }`}
                    >
                        {result.queued ? (
                            <>
                                Queued: <strong>true</strong> • id: <strong>{'id' in result ? (result as any).id : ''}</strong> • stale window:{' '}
                                <strong>{'staleSeconds' in result ? `${(result as any).staleSeconds}s` : ''}</strong>
                                {'note' in result && (result as any).note ? (
                                    <>
                                        {' '}
                                        • note: <em>{(result as any).note}</em>
                                    </>
                                ) : null}
                            </>
                        ) : (
                            <>
                                Queued: <strong>false</strong> • reason: <strong>{'reason' in result ? (result as any).reason : 'unknown'}</strong>
                            </>
                        )}
                    </div>
                ) : null}

                {error ? (
                    <div className="mt-3 rounded-lg border border-rose-400/20 bg-rose-500/10 p-3 text-sm text-rose-200 ring-1 ring-rose-400/30">
                        {error}
                    </div>
                ) : null}
            </GlassPanel>
        </div>
    );
}

function Row({ name, value }: { name: string; value: string }) {
    return (
        <tr className="hover:bg-white/[0.02]">
            <td className="px-4 py-2 text-white/70">{name}</td>
            <td className="px-4 py-2">{value}</td>
        </tr>
    );
}
