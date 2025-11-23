'use client';

import { Fragment, useEffect, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import { GlassPanel, SectionTitle, Table } from '@/components/glass';
import { getExecutions, BASE } from '@/lib/api';
import { formatToken, shortAddr } from '@/lib/format';
import { Loader2, ExternalLink, RefreshCw } from 'lucide-react';

/** Shape compatible with your backend Execution model. */
type ExecutionRow = {
    id: string;
    createdAt: string;
    network: string;
    lender?: string;
    base?: string;           // base token (address or symbol)
    routeJson?: string;      // stringified route
    repayWei?: string;       // total repay in wei
    pnlWei?: string;         // profit/loss in wei (can be negative)
    txHash?: string | null;
    status: 'queued' | 'pending' | 'success' | 'failed' | string;
    reason?: string | null;
    gasUsed?: string | null;
    gasPrice?: string | null; // wei
};

const EXPLORER_TX: Record<string, string> = {
    arbitrumOne: 'https://arbiscan.io/tx/',
    arbitrumSepolia: 'https://sepolia.arbiscan.io/tx/',
};

/* ----- Stable UTC time display to avoid hydration mismatches ----- */
function timeUTC(x: unknown): string {
    try {
        if (!x) return '—';
        const d = new Date(x as any);
        if (isNaN(d.getTime())) return '—';
        // YYYY-MM-DD HH:mm:ssZ
        return d.toISOString().slice(0, 19).replace('T', ' ') + 'Z';
    } catch {
        return '—';
    }
}

type StatusFilter = 'all' | 'success' | 'failed' | 'pending' | 'queued';

/** Normalize various backend execution shapes into our row */
function mapExecServerToRow(e: any): ExecutionRow {
    const id = e.id ?? e.execId ?? e.executionId ?? '';
    // timestamps may be createdAt, created_at, time, etc.
    const createdAt =
        e.createdAt ??
        e.created_at ??
        e.time ??
        (e.blockTime ? new Date(e.blockTime * 1000).toISOString() : new Date().toISOString());
    const network = e.network ?? e.chain ?? e.chainName ?? 'arbitrumOne';
    const lender = e.lender ?? e.flashLender ?? e.provider ?? undefined;
    const base = e.base ?? e.tokenA ?? e.asset ?? undefined;
    const routeJson =
        e.routeJson ??
        (typeof e.route === 'string' ? e.route : e.route ? JSON.stringify(e.route) : undefined);
    const repayWei = e.repayWei ?? e.totalRepayWei ?? e.totalRepay ?? undefined;
    const pnlWei = e.pnlWei ?? e.netProfitWei ?? e.net_profit_wei ?? e.pnl_wei ?? undefined;
    const txHash = e.txHash ?? e.tx_hash ?? e.hash ?? null;
    const status = (e.status ?? e.state ?? e.result ?? 'pending') as ExecutionRow['status'];
    const reason = e.reason ?? e.error ?? e.message ?? null;
    const gasUsed = e.gasUsed ?? e.gas_used ?? e.receipt?.gasUsed ?? null;
    const gasPrice =
        e.gasPrice ?? e.gas_price ?? e.receipt?.effectiveGasPrice ?? e.tx?.gasPrice ?? null;

    return {
        id: String(id),
        createdAt: new Date(createdAt).toISOString(),
        network: String(network),
        lender: lender ? String(lender) : undefined,
        base: base ? String(base) : undefined,
        routeJson: routeJson ? String(routeJson) : undefined,
        repayWei: repayWei != null ? String(repayWei) : undefined,
        pnlWei: pnlWei != null ? String(pnlWei) : undefined,
        txHash: txHash ? String(txHash) : null,
        status: status || 'pending',
        reason: reason != null ? String(reason) : null,
        gasUsed: gasUsed != null ? String(gasUsed) : null,
        gasPrice: gasPrice != null ? String(gasPrice) : null,
    };
}

export default function ExecutionsPage() {
    const [rows, setRows] = useState<ExecutionRow[]>([]);
    const [loading, setLoading] = useState(true);
    const [status, setStatus] = useState<StatusFilter>('all');
    const [expanded, setExpanded] = useState<Record<string, boolean>>({});
    const [auto, setAuto] = useState<boolean>(true);

    const timerRef = useRef<ReturnType<typeof setInterval> | null>(null);

    const load = async () => {
        setLoading(true);
        try {
            const data: any = await getExecutions(200);
            const raw: any[] = Array.isArray(data)
                ? data
                : Array.isArray(data?.executions)
                    ? data.executions
                    : Array.isArray(data?.items)
                        ? data.items
                        : [];
            const items: ExecutionRow[] = raw.map(mapExecServerToRow);
            // newest first
            items.sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());
            setRows(items);
        } finally {
            setLoading(false);
        }
    };

    useEffect(() => {
        load();
    }, []);

    // Auto refresh every 7.5s (gentle) if enabled
    useEffect(() => {
        if (timerRef.current) {
            clearInterval(timerRef.current);
            timerRef.current = null;
        }
        if (auto) {
            timerRef.current = setInterval(() => {
                load().catch(() => void 0);
            }, 7500);
        }
        return () => {
            if (timerRef.current) clearInterval(timerRef.current);
        };
    }, [auto]);

    const filtered = useMemo(() => {
        if (status === 'all') return rows;
        const want = status.toLowerCase();
        return rows.filter((r) => (r.status || '').toLowerCase() === want);
    }, [rows, status]);

    // Dev-only export helper (uses NEXT_PUBLIC_VIEWER_TOKEN if present)
    const onExportCsv = async () => {
        try {
            const params = new URLSearchParams();
            if (status !== 'all') params.set('status', status);
            params.set('limit', '5000');
            const url = `${BASE}/api/executions/export.csv?${params.toString()}`;

            const headers: Record<string, string> = {};
            const viewer = process.env.NEXT_PUBLIC_VIEWER_TOKEN || '';
            if (viewer) headers['Authorization'] = `Bearer ${viewer}`;

            const res = await fetch(url, { headers });
            if (!res.ok) throw new Error(`Export failed (${res.status})`);
            const blob = await res.blob();
            const href = URL.createObjectURL(blob);
            const a = document.createElement('a');
            a.href = href;
            a.download = `executions_${status}_${Date.now()}.csv`;
            document.body.appendChild(a);
            a.click();
            a.remove();
            URL.revokeObjectURL(href);
        } catch (e: any) {
            alert(e?.message || 'Export failed');
        }
    };

    return (
        <div className="space-y-6">
            <GlassPanel>
                <SectionTitle
                    title="Executions"
                    subtitle="Recent executor jobs (queued, mined, or failed)."
                    right={
                        <div className="flex items-center gap-3">
                            <StatusSelector value={status} onChange={setStatus} />
                            <label className="inline-flex items-center gap-2 text-sm text-white/80">
                                <input
                                    type="checkbox"
                                    className="accent-white/80"
                                    checked={auto}
                                    onChange={(e) => setAuto(e.target.checked)}
                                />
                                Auto refresh
                            </label>
                            <button
                                onClick={load}
                                className="inline-flex items-center gap-2 rounded-md bg-white/5 px-3 py-1.5 text-sm text-white/80 ring-1 ring-white/10 hover:bg-white/10"
                                title="Refresh now"
                            >
                                <RefreshCw className="h-4 w-4" />
                                Refresh
                            </button>
                            <button
                                onClick={onExportCsv}
                                className="inline-flex items-center gap-2 rounded-md bg-white/5 px-3 py-1.5 text-sm text-white/80 ring-1 ring-white/10 hover:bg-white/10"
                                title="Download CSV export"
                            >
                                Export CSV
                            </button>
                        </div>
                    }
                />

                <div className="overflow-hidden rounded-lg border border-white/10">
                    <Table>
                        <thead className="bg-white/[0.04]">
                            <tr className="text-left">
                                <th className="px-4 py-2">When (UTC)</th>
                                <th className="px-4 py-2">Network</th>
                                <th className="px-4 py-2">Status</th>
                                <th className="px-4 py-2">PnL (ETH)</th>
                                <th className="px-4 py-2">Gas</th>
                                <th className="px-4 py-2">Tx</th>
                                <th className="px-4 py-2 text-right">Details</th>
                            </tr>
                        </thead>
                        <tbody>
                            {loading ? (
                                <tr>
                                    <td colSpan={7} className="px-4 py-6 text-center text-white/60">
                                        <Loader2 className="mr-2 inline h-4 w-4 animate-spin" />
                                        Loading…
                                    </td>
                                </tr>
                            ) : filtered.length ? (
                                filtered.map((r) => {
                                    const pnlEth = r.pnlWei != null ? formatToken(r.pnlWei, 18) : '—';
                                    const gas =
                                        r.gasUsed && r.gasPrice
                                            ? // gasPrice is in wei → gwei
                                            `${Number(r.gasUsed).toLocaleString()} @ ${Math.round(
                                                (Number(r.gasPrice) / 1e9) * 1000
                                            ) / 1000} gwei`
                                            : r.gasUsed
                                                ? `${Number(r.gasUsed).toLocaleString()}`
                                                : '—';
                                    const explorer = EXPLORER_TX[r.network] || '';
                                    const txLink = r.txHash ? `${explorer}${r.txHash}` : '';

                                    return (
                                        <Fragment key={r.id}>
                                            <tr className="border-t border-white/10 hover:bg-white/[0.02]">
                                                <td className="px-4 py-2 text-white/70">{timeUTC(r.createdAt)}</td>
                                                <td className="px-4 py-2">{r.network}</td>
                                                <td className="px-4 py-2">
                                                    <StatusPill status={r.status} />
                                                </td>
                                                <td
                                                    className={`px-4 py-2 ${pnlEth.startsWith('-') ? 'text-rose-300' : 'text-emerald-300'}`}
                                                >
                                                    {pnlEth}
                                                </td>
                                                <td className="px-4 py-2 text-white/70">{gas}</td>
                                                <td className="px-4 py-2">
                                                    {r.txHash ? (
                                                        <a
                                                            href={txLink}
                                                            target="_blank"
                                                            rel="noreferrer"
                                                            className="inline-flex items-center gap-1 text-sm text-sky-300 hover:text-sky-200"
                                                        >
                                                            {shortAddr(r.txHash)}
                                                            <ExternalLink className="h-3.5 w-3.5" />
                                                        </a>
                                                    ) : (
                                                        <span className="text-white/50">—</span>
                                                    )}
                                                </td>
                                                <td className="px-4 py-2 text-right">
                                                    <button
                                                        onClick={() => setExpanded((m) => ({ ...m, [r.id]: !m[r.id] }))}
                                                        className="rounded-md bg-white/5 px-3 py-1 text-sm text-white/80 ring-1 ring-white/10 hover:bg-white/10"
                                                    >
                                                        {expanded[r.id] ? 'Hide' : 'Show'}
                                                    </button>
                                                </td>
                                            </tr>

                                            {expanded[r.id] ? (
                                                <tr className="border-t border-white/10">
                                                    <td colSpan={7} className="px-4 py-3">
                                                        <DetailsCard row={r} />
                                                    </td>
                                                </tr>
                                            ) : null}
                                        </Fragment>
                                    );
                                })
                            ) : (
                                <tr>
                                    <td colSpan={7} className="px-4 py-6 text-center text-white/60">
                                        No executions yet.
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

/* ---------- components ---------- */

function StatusSelector({
    value,
    onChange,
}: {
    value: StatusFilter;
    onChange: (v: StatusFilter) => void;
}) {
    return (
        <div className="inline-flex items-center gap-2">
            <span className="text-sm text-white/60">Status</span>
            <select
                value={value}
                onChange={(e) => onChange(e.target.value as StatusFilter)}
                className="rounded-md bg-white/5 px-2 py-1 text-sm text-gray-500 ring-1 ring-white/10"
            >
                <option value="all">All</option>
                <option value="success">Success</option>
                <option value="failed">Failed</option>
                <option value="pending">Pending</option>
                <option value="queued">Queued</option>
            </select>
        </div>
    );
}

function StatusPill({ status }: { status: string }) {
    const s = (status || '').toLowerCase();
    const cls =
        s === 'success'
            ? 'bg-emerald-500/20 text-emerald-200 border-emerald-400/30'
            : s === 'failed'
                ? 'bg-rose-500/20 text-rose-200 border-rose-400/30'
                : s === 'pending' || s === 'queued'
                    ? 'bg-amber-500/20 text-amber-200 border-amber-400/30'
                    : 'bg-white/10 text-white/80 border-white/20';
    const label = s ? s[0].toUpperCase() + s.slice(1) : '—';
    return <span className={`px-2 py-0.5 text-xs rounded-full border ${cls}`}>{label}</span>;
}

function DetailsCard({ row }: { row: ExecutionRow }) {
    const route = safeParse<any>(row.routeJson);
    return (
        <div className="rounded-lg border border-white/10 bg-gradient-to-br from-white/[0.06] to-white/[0.02] p-3">
            <div className="grid grid-cols-1 md:grid-cols-3 gap-3 text-sm">
                <KV name="ID" value={row.id} mono />
                <KV name="Lender" value={row.lender || '—'} />
                <KV name="Base" value={row.base ? shortAddr(row.base) : '—'} mono />
                <KV name="Repay (wei)" value={row.repayWei ?? '—'} mono />
                <KV name="Reason" value={row.reason || '—'} />
                <KV name="Route (JSON)" value={route ? 'see below' : '—'} />
            </div>

            {route ? (
                <pre className="mt-3 max-h-60 overflow-auto rounded-md bg-black/40 p-3 text-xs text-white/80">
                    {JSON.stringify(route, null, 2)}
                </pre>
            ) : null}

            <div className="mt-3">
                <Link
                    href={`/execute/${row.id}`}
                    className="inline-flex items-center gap-2 rounded-md bg-white/5 px-3 py-1.5 text-xs text-white/80 ring-1 ring-white/10 hover:bg-white/10"
                    title="Open live execution stream"
                >
                    Open detail
                </Link>
            </div>
        </div>
    );
}

function KV({ name, value, mono = false }: { name: string; value: string; mono?: boolean }) {
    return (
        <div>
            <div className="text-xs text-white/60">{name}</div>
            <div className={`text-white/90 ${mono ? 'font-mono' : ''}`}>{value}</div>
        </div>
    );
}

function safeParse<T = any>(s?: string | null): T | null {
    if (!s) return null;
    try {
        return JSON.parse(s) as T;
    } catch {
        return null;
    }
}
