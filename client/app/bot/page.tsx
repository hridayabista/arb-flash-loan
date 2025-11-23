'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import { GlassPanel, SectionTitle, Table } from '@/components/glass';
import { formatUsd, shortAddr } from '@/lib/format';
import type { Execution, Opportunity, Settings } from '@/lib/types';
import {
    getSettings,
    updateSettings,
    getExecutions,
    openOppStream,
    // policy:
    getPolicySnapshot,
    patchPolicy,
    ApiError,
} from '@/lib/api';

type PresetKey = '15m' | '1h' | '3h' | '6h' | 'custom';

const PRESETS: Record<PresetKey, number> = {
    '15m': 15,
    '1h': 60,
    '3h': 180,
    '6h': 360,
    custom: 60,
};

type Risk = 'LOW' | 'MEDIUM' | 'HIGH';

type PolicySnapshot = {
    allowedRisks: Risk[];
    minProfitUsd: number;
    sweepThresholdUsd: number;
    gasCaps: Partial<Record<Risk, number>>; // gwei
    maxConcurrent: number;
    dailyProfitTargetUsd?: number | null;
    haltOnDrawdownUsd?: number | null;
    treasuryAddress?: string | null;
};

/** ---- Helpers to normalize backend differences ---- */
function parseRouteJson(exe: Execution): any {
    const raw = (exe as any)?.routeJson;
    if (!raw) return {};
    if (typeof raw === 'string') {
        try {
            return JSON.parse(raw);
        } catch {
            return {};
        }
    }
    if (typeof raw === 'object') return raw;
    return {};
}

/** Stable UTC time to avoid hydration mismatch */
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

const EXPLORER_TX: Record<string, string> = {
    arbitrumOne: 'https://arbiscan.io/tx/',
    arbitrumSepolia: 'https://sepolia.arbiscan.io/tx/',
};

export default function SmartBotPage() {
    const [settings, setSettings] = useState<Settings | null>(null);
    const [running, setRunning] = useState(false);

    const [preset, setPreset] = useState<PresetKey>('1h');
    const [customMinutes, setCustomMinutes] = useState<number>(60);

    const [countdownSec, setCountdownSec] = useState<number>(0);
    const [executions, setExecutions] = useState<Execution[]>([]);
    const [recentOpps, setRecentOpps] = useState<Opportunity[]>([]);
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState<string | null>(null);

    // policy state
    const [policy, setPolicy] = useState<PolicySnapshot | null>(null);
    const [policyBusy, setPolicyBusy] = useState(false);
    const [policyMsg, setPolicyMsg] = useState<string | null>(null);

    const tickRef = useRef<ReturnType<typeof setInterval> | null>(null);
    const pollRef = useRef<ReturnType<typeof setInterval> | null>(null);

    const selectedMinutes = useMemo(
        () => (preset === 'custom' ? Math.max(1, Math.floor(customMinutes || 1)) : PRESETS[preset]),
        [preset, customMinutes]
    );

    // Load settings, executions, and policy
    useEffect(() => {
        const init = async () => {
            try {
                const [s, ex] = await Promise.all([getSettings(), getExecutions(20).catch(() => [])]);
                setSettings(s);
                const isRunning = !s.paused;
                setRunning(isRunning);
                if (isRunning && countdownSec === 0) {
                    setCountdownSec(selectedMinutes * 60);
                }
                setExecutions(ex);
            } catch (e: any) {
                setError(e?.message ?? 'Failed to load settings');
            }

            try {
                const p = await getPolicySnapshot().catch(() => null as any);
                if (p) setPolicy(p);
            } catch {
                /* tolerate missing policy endpoint */
            }
        };
        init();
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);

    // Live opportunities (SSE)
    useEffect(() => {
        const closer = openOppStream((o) => {
            setRecentOpps((prev) => {
                const byId = new Map(prev.map((x) => [x.id, x]));
                byId.set(o.id, o);
                return Array.from(byId.values())
                    .sort((a, b) => +new Date(b.createdAt) - +new Date(a.createdAt))
                    .slice(0, 20);
            });
        });
        return () => {
            try {
                typeof closer === 'function' ? closer() : (closer as any)?.close?.();
            } catch { }
        };
    }, []);

    // Poll executions while running (every 5s), otherwise every 20s
    useEffect(() => {
        const poll = async () => {
            try {
                const ex = await getExecutions(20);
                setExecutions(ex);
            } catch {
                /* ignore transient errors */
            }
        };

        if (pollRef.current) clearInterval(pollRef.current);

        poll(); // immediate
        pollRef.current = setInterval(poll, running ? 5000 : 20000);
        return () => {
            if (pollRef.current) clearInterval(pollRef.current);
        };
    }, [running]);

    // Countdown ticking
    useEffect(() => {
        if (!running) {
            if (tickRef.current) clearInterval(tickRef.current);
            tickRef.current = null;
            return;
        }
        if (countdownSec <= 0) return;

        tickRef.current = setInterval(() => {
            setCountdownSec((prev) => {
                const next = prev - 1;
                if (next <= 0) {
                    stopBot();
                    return 0;
                }
                return next;
            });
        }, 1000);
        return () => {
            if (tickRef.current) clearInterval(tickRef.current);
        };
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [running, countdownSec]);

    async function startBot() {
        setBusy(true);
        setError(null);
        try {
            const s = await updateSettings({ paused: false });
            setSettings(s);
            setRunning(true);
            setCountdownSec(selectedMinutes * 60);
        } catch (e: any) {
            if (e instanceof ApiError && (e.status === 401 || e.status === 403)) {
                setError('Unauthorized: operator token required to start the bot.');
            } else {
                setError(e?.message ?? 'Failed to start bot');
            }
        } finally {
            setBusy(false);
        }
    }

    async function stopBot() {
        setBusy(true);
        setError(null);
        try {
            const s = await updateSettings({ paused: true });
            setSettings(s);
            setRunning(false);
            setCountdownSec(0);
        } catch (e: any) {
            if (e instanceof ApiError && (e.status === 401 || e.status === 403)) {
                setError('Unauthorized: operator token required to stop the bot.');
            } else {
                setError(e?.message ?? 'Failed to stop bot');
            }
        } finally {
            setBusy(false);
        }
    }

    const hhmmss = (s: number) => {
        const h = Math.floor(s / 3600);
        const m = Math.floor((s % 3600) / 60);
        const sec = s % 60;
        const pad = (n: number) => n.toString().padStart(2, '0');
        return `${pad(h)}:${pad(m)}:${pad(sec)}`;
    };

    // ====== Policy handling ======
    function toggleRisk(r: Risk) {
        if (!policy) return;
        const set = new Set(policy.allowedRisks);
        if (set.has(r)) set.delete(r);
        else set.add(r);
        setPolicy({ ...policy, allowedRisks: Array.from(set) });
    }

    function setBucketCap(r: Risk, v: number) {
        if (!policy) return;
        const gasCaps = { ...(policy.gasCaps || {}) };
        gasCaps[r] = Number.isFinite(v) && v >= 0 ? Math.floor(v) : 0;
        setPolicy({ ...policy, gasCaps });
    }

    async function savePolicy() {
        if (!policy) return;
        setPolicyBusy(true);
        setPolicyMsg(null);
        try {
            await patchPolicy({
                allowedRisksCsv: policy.allowedRisks.join(','),
                minProfitUsd: policy.minProfitUsd,
                sweepThresholdUsd: policy.sweepThresholdUsd,
                gasCaps: policy.gasCaps,
                maxConcurrent: policy.maxConcurrent,
                dailyProfitTargetUsd: policy.dailyProfitTargetUsd ?? null,
                haltOnDrawdownUsd: policy.haltOnDrawdownUsd ?? null,
                treasuryAddress: policy.treasuryAddress ?? null,
            });
            const snap = await getPolicySnapshot();
            setPolicy(snap);
            setPolicyMsg('Saved ✓');
            setTimeout(() => setPolicyMsg(null), 1200);
        } catch (e: any) {
            if (e instanceof ApiError && (e.status === 401 || e.status === 403)) {
                setPolicyMsg('Unauthorized: operator/admin token required to save policy.');
            } else {
                setPolicyMsg(e?.message ?? 'Failed to save policy');
            }
        } finally {
            setPolicyBusy(false);
        }
    }

    async function saveRuntimeSettings(patch: Partial<Settings>) {
        setPolicyBusy(true);
        setPolicyMsg(null);
        try {
            const s = await updateSettings(patch);
            setSettings(s);
            setPolicyMsg('Runtime settings saved ✓');
            setTimeout(() => setPolicyMsg(null), 1200);
        } catch (e: any) {
            if (e instanceof ApiError && (e.status === 401 || e.status === 403)) {
                setPolicyMsg('Unauthorized: operator token required to update runtime settings.');
            } else {
                setPolicyMsg(e?.message ?? 'Failed to save runtime settings');
            }
        } finally {
            setPolicyBusy(false);
        }
    }

    return (
        <div className="grid grid-cols-1 gap-6">
            {/* Controls */}
            <GlassPanel>
                <SectionTitle
                    title="Smart Bot"
                    subtitle="Start/Stop the MEV bot with a timed run window."
                    right={
                        <span
                            className={`text-xs px-2 py-1 rounded-full ${running ? 'bg-emerald-500/20 text-emerald-200' : 'bg-white/10 text-white/70'
                                }`}
                        >
                            {running ? 'RUNNING' : 'PAUSED'}
                        </span>
                    }
                />

                {/* Presets + Custom */}
                <div className="flex flex-wrap gap-3 items-center">
                    {(['15m', '1h', '3h', '6h'] as PresetKey[]).map((k) => (
                        <button
                            key={k}
                            onClick={() => setPreset(k)}
                            className={`px-3 py-2 rounded-lg border transition ${preset === k ? 'border-white/30 bg-white/10' : 'border-white/10 hover:border-white/20'
                                }`}
                        >
                            {k.toUpperCase()}
                        </button>
                    ))}

                    <div
                        className={`flex items-center gap-2 px-3 py-2 rounded-lg border ${preset === 'custom' ? 'border-white/30 bg-white/10' : 'border-white/10'
                            }`}
                    >
                        <label className="text-sm text-white/70">Custom (minutes)</label>
                        <input
                            type="number"
                            min={1}
                            value={customMinutes}
                            onChange={(e) => {
                                setPreset('custom');
                                setCustomMinutes(parseInt(e.target.value || '1', 10));
                            }}
                            className="bg-transparent outline-none border-b border-white/20 px-1 w-20 text-right"
                        />
                    </div>

                    <div className="ml-auto flex items-center gap-3">
                        {!running ? (
                            <button
                                onClick={startBot}
                                disabled={busy}
                                className="px-4 py-2 rounded-lg bg-emerald-500/20 hover:bg-emerald-500/30 border border-emerald-400/40 text-emerald-200 disabled:opacity-50"
                            >
                                {busy ? 'Starting…' : `Start (${selectedMinutes} min)`}
                            </button>
                        ) : (
                            <button
                                onClick={stopBot}
                                disabled={busy}
                                className="px-4 py-2 rounded-lg bg-rose-500/20 hover:bg-rose-500/30 border border-rose-400/40 text-rose-200 disabled:opacity-50"
                            >
                                {busy ? 'Stopping…' : 'Stop'}
                            </button>
                        )}
                    </div>
                </div>

                {/* Countdown & Notes */}
                <div className="mt-4 flex items-center justify-between flex-wrap gap-3">
                    <div className="text-white/70">
                        {running ? (
                            <span>
                                Time remaining:&nbsp;<span className="text-white">{hhmmss(countdownSec)}</span>
                            </span>
                        ) : (
                            <span>Bot is paused.</span>
                        )}
                    </div>
                    {error && <div className="text-rose-300 text-sm">{error}</div>}
                </div>
            </GlassPanel>

            {/* Safeguards & Policy */}
            <GlassPanel>
                <SectionTitle
                    title="Safeguards & Policy"
                    subtitle="Risk buckets, min profit, gas caps, concurrency, and lane preferences."
                    right={<span className="text-xs text-white/60">{policyMsg || ''}</span>}
                />

                {/* Allowed risks */}
                <div className="flex flex-wrap items-center gap-4">
                    <div className="text-sm text-white/70">Allowed buckets:</div>
                    {(['LOW', 'MEDIUM', 'HIGH'] as Risk[]).map((r) => {
                        const checked = !!policy?.allowedRisks?.includes(r);
                        return (
                            <label key={r} className="flex items-center gap-2 text-sm">
                                <input
                                    type="checkbox"
                                    checked={checked}
                                    onChange={() => toggleRisk(r)}
                                    className="accent-white/80"
                                />
                                {r}
                            </label>
                        );
                    })}
                </div>

                {/* Thresholds */}
                <div className="mt-4 grid grid-cols-1 md:grid-cols-3 gap-4">
                    <div className="flex items-center gap-2">
                        <label className="text-sm text-white/70 w-40">Min Profit (USD)</label>
                        <input
                            type="number"
                            value={policy?.minProfitUsd ?? 0}
                            onChange={(e) =>
                                setPolicy((p) => (p ? { ...p, minProfitUsd: Number(e.target.value || 0) } : p))
                            }
                            className="bg-transparent outline-none border-b border-white/20 px-1 w-32 text-right"
                            min={0}
                            step="0.01"
                        />
                    </div>
                    <div className="flex items-center gap-2">
                        <label className="text-sm text-white/70 w-40">Sweep threshold (USD)</label>
                        <input
                            type="number"
                            value={policy?.sweepThresholdUsd ?? 0}
                            onChange={(e) =>
                                setPolicy((p) => (p ? { ...p, sweepThresholdUsd: Number(e.target.value || 0) } : p))
                            }
                            className="bg-transparent outline-none border-b border-white/20 px-1 w-32 text-right"
                            min={0}
                            step="0.01"
                        />
                    </div>
                    <div className="flex items-center gap-2">
                        <label className="text-sm text-white/70 w-40">Max concurrent execs</label>
                        <input
                            type="number"
                            value={policy?.maxConcurrent ?? 1}
                            onChange={(e) =>
                                setPolicy((p) => (p ? { ...p, maxConcurrent: Math.max(1, Number(e.target.value || 1)) } : p))
                            }
                            className="bg-transparent outline-none border-b border-white/20 px-1 w-32 text-right"
                            min={1}
                            step={1}
                        />
                    </div>
                </div>

                {/* Per-bucket gas caps */}
                <div className="mt-4 grid grid-cols-1 md:grid-cols-3 gap-4">
                    {(['LOW', 'MEDIUM', 'HIGH'] as Risk[]).map((r) => (
                        <div key={r} className="flex items-center gap-2">
                            <label className="text-sm text-white/70 w-40">{r} gas cap (gwei)</label>
                            <input
                                type="number"
                                value={(policy?.gasCaps?.[r] ?? 0).toString()}
                                onChange={(e) => setBucketCap(r, Number(e.target.value || 0))}
                                className="bg-transparent outline-none border-b border-white/20 px-1 w-32 text-right"
                                min={0}
                                step={1}
                            />
                        </div>
                    ))}
                </div>

                {/* Runtime: lane & max gas */}
                <div className="mt-4 grid grid-cols-1 md:grid-cols-3 gap-4">
                    <div className="flex items-center gap-2">
                        <label className="text-sm text-white/70 w-40">Max Gas (gwei)</label>
                        <input
                            type="number"
                            value={settings?.maxGasGwei ?? 0}
                            onChange={(e) => saveRuntimeSettings({ maxGasGwei: Number(e.target.value || 0) })}
                            className="bg-transparent outline-none border-b border-white/20 px-1 w-32 text-right"
                            min={0}
                            step={1}
                        />
                    </div>
                    <div className="flex items-center gap-2">
                        <label className="text-sm text-white/70 w-40">Private Tx</label>
                        <input
                            type="checkbox"
                            checked={!!settings?.privateTx}
                            onChange={(e) => saveRuntimeSettings({ privateTx: e.target.checked })}
                            className="accent-white/80"
                        />
                    </div>
                    <div className="flex items-center gap-2">
                        <label className="text-sm text-white/70 w-40">Backrun only</label>
                        <input
                            type="checkbox"
                            checked={!!settings?.backrunOnly}
                            onChange={(e) => saveRuntimeSettings({ backrunOnly: e.target.checked })}
                            className="accent-white/80"
                        />
                    </div>
                </div>

                <div className="mt-5 flex gap-3">
                    <button
                        onClick={savePolicy}
                        disabled={policyBusy}
                        className="px-4 py-2 rounded-lg bg-white/10 hover:bg-white/15 border border-white/20 disabled:opacity-50"
                    >
                        {policyBusy ? 'Saving…' : 'Save Policy'}
                    </button>
                </div>
            </GlassPanel>

            {/* Executions feed */}
            <GlassPanel>
                <SectionTitle title="Recent Executions" subtitle="Newest first (auto-refresh while running)." />
                <Table>
                    <thead className="bg-white/5">
                        <tr className="text-left">
                            <th className="px-4 py-2">When</th>
                            <th className="px-4 py-2">Lender</th>
                            <th className="px-4 py-2">Base</th>
                            <th className="px-4 py-2">Repay (wei)</th>
                            <th className="px-4 py-2">PnL (wei)</th>
                            <th className="px-4 py-2">Status</th>
                            <th className="px-4 py-2">Tx</th>
                        </tr>
                    </thead>
                    <tbody>
                        {executions.length ? (
                            executions.map((e) => {
                                const rj = parseRouteJson(e);
                                const baseAddr: string | null = rj?.tokenA || rj?.base || rj?.route?.tokenA || null;
                                const repayWei: string | null =
                                    (e as any).repayWei ??
                                    (e as any).repayAmountWei ??
                                    rj?.repayWei ??
                                    null;
                                const pnlWei: string | null =
                                    (e as any).pnlWei != null ? String((e as any).pnlWei) : (e as any).netProfitWei != null ? String((e as any).netProfitWei) : null;
                                const txHash: string | null = (e as any).txHash ?? (e as any).tx_hash ?? null;

                                const statusRaw: string = (e as any).status || (e as any).state || '';
                                const statusLower = statusRaw.toLowerCase();
                                const tone =
                                    statusLower === 'success' || statusRaw === 'CONFIRMED'
                                        ? 'bg-emerald-500/20 text-emerald-200'
                                        : statusLower === 'failed' || statusRaw === 'REVERTED'
                                            ? 'bg-rose-500/20 text-rose-200'
                                            : 'bg-white/10 text-white/70';

                                const network = (e as any).network ?? 'arbitrumOne';
                                const explorer = EXPLORER_TX[network] || EXPLORER_TX.arbitrumOne;

                                return (
                                    <tr key={e.id} className="border-t border-white/10">
                                        <td className="px-4 py-2 text-white/70">{timeISODateUTC((e as any).createdAt)}</td>
                                        <td className="px-4 py-2">{(e as any).lender ?? '—'}</td>
                                        <td className="px-4 py-2">{baseAddr ? shortAddr(baseAddr) : '—'}</td>
                                        <td className="px-4 py-2">{repayWei ?? '—'}</td>
                                        <td className="px-4 py-2">{pnlWei ?? '—'}</td>
                                        <td className="px-4 py-2">
                                            <span className={`px-2 py-0.5 rounded-full text-xs ${tone}`}>
                                                {statusRaw || '—'}
                                            </span>
                                        </td>
                                        <td className="px-4 py-2">
                                            {txHash ? (
                                                <a
                                                    href={`${explorer}${txHash}`}
                                                    target="_blank"
                                                    rel="noreferrer"
                                                    className="text-sky-300 hover:underline"
                                                >
                                                    {shortAddr(txHash)}
                                                </a>
                                            ) : (
                                                '—'
                                            )}
                                        </td>
                                    </tr>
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
            </GlassPanel>

            {/* Live Opportunities */}
            <GlassPanel>
                <SectionTitle
                    title="Live Opportunities (last 20)"
                    subtitle="Streamed via SSE. These mirror on-chain min-outs & TTL used by the executor."
                />
                <Table>
                    <thead className="bg-white/5">
                        <tr className="text-left">
                            <th className="px-4 py-2">When</th>
                            <th className="px-4 py-2">Base</th>
                            <th className="px-4 py-2">Quote</th>
                            <th className="px-4 py-2">Route</th>
                            <th className="px-4 py-2 text-right">Est. PnL (USD)</th>
                        </tr>
                    </thead>
                    <tbody>
                        {recentOpps.length ? (
                            recentOpps.map((o) => (
                                <tr key={o.id} className="border-t border-white/10">
                                    <td className="px-4 py-2 text-white/70">{timeISODateUTC(o.createdAt)}</td>
                                    <td className="px-4 py-2">{shortAddr(o.tokenA)}</td>
                                    <td className="px-4 py-2">{shortAddr(o.tokenB)}</td>
                                    <td className="px-4 py-2 text-white/70">
                                        {o.feeAB !== 0 ? 'UniV3' : 'CamelotV2'} → {o.useV2Second ? 'CamelotV2' : 'UniV3'}
                                    </td>
                                    <td className="px-4 py-2 text-right">{formatUsd(o.pnlUsd)}</td>
                                </tr>
                            ))
                        ) : (
                            <tr>
                                <td colSpan={5} className="px-4 py-6 text-center text-white/60">
                                    Waiting for stream…
                                </td>
                            </tr>
                        )}
                    </tbody>
                </Table>
            </GlassPanel>
        </div>
    );
}
