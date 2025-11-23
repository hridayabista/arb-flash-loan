'use client';

import { useEffect, useState } from 'react';
import { GlassPanel, SectionTitle } from '@/components/glass';
import { getSettings, updateSettings, getHealth, ApiError } from '@/lib/api';
import type { Settings, Health } from '@/lib/types';

export default function SettingsPage() {
    const [s, setS] = useState<Settings | null>(null);
    const [busy, setBusy] = useState(false);
    const [h, setH] = useState<Health | null>(null);

    useEffect(() => {
        (async () => {
            const [a, b] = await Promise.all([getSettings().catch(() => null), getHealth().catch(() => null)]);
            setS(a);
            setH(b);
        })();
    }, []);

    const patch = async (delta: Partial<Settings>) => {
        if (!s) return;
        try {
            setBusy(true);
            // sanitize numbers if present
            const nextShape: Partial<Settings> = { ...s, ...delta };
            if (typeof nextShape.minProfitUsd === 'string') nextShape.minProfitUsd = Number(nextShape.minProfitUsd);
            if (typeof nextShape.maxGasGwei === 'string') nextShape.maxGasGwei = Number(nextShape.maxGasGwei);
            const next = await updateSettings(nextShape);
            setS(next);
        } catch (e) {
            if (e instanceof ApiError) {
                if (e.status === 401 || e.status === 403) {
                    alert('Unauthorized: operator token required to update settings.');
                } else {
                    alert(e.body?.reason || e.message);
                }
            } else {
                alert((e as Error).message);
            }
        } finally {
            setBusy(false);
        }
    };

    if (!s) {
        return (
            <GlassPanel>
                <SectionTitle title="Settings" subtitle="Loading…" />
            </GlassPanel>
        );
    }

    return (
        <div className="space-y-6">
            <GlassPanel>
                <SectionTitle
                    title="Bot Settings"
                    subtitle={h ? `${h.network} • block #${h.blockNumber}` : '—'}
                    right={
                        <span
                            className={`rounded-full px-3 py-1 text-xs ${s.paused ? 'bg-amber-500/20 text-amber-300' : 'bg-emerald-500/20 text-emerald-300'
                                }`}
                        >
                            {s.paused ? 'Paused' : 'Running'}
                        </span>
                    }
                />

                <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                    <Card>
                        <Toggle
                            label="Pause bot"
                            checked={s.paused}
                            onChange={(v) => patch({ paused: v })}
                            help="Disable scanning/executing until resumed"
                            disabled={busy}
                        />

                        <Field label="Min Profit (USD)">
                            <input
                                type="number"
                                inputMode="decimal"
                                step="0.01"
                                value={s.minProfitUsd ?? 1.5}
                                onChange={(e) => setS({ ...s, minProfitUsd: Number(e.target.value) })}
                                className="w-full rounded-md bg-black/30 px-3 py-2 ring-1 ring-white/10"
                            />
                        </Field>

                        <Field label="Max Gas (Gwei)">
                            <input
                                type="number"
                                inputMode="decimal"
                                step="0.1"
                                value={s.maxGasGwei ?? 0}
                                onChange={(e) => setS({ ...s, maxGasGwei: Number(e.target.value) })}
                                className="w-full rounded-md bg-black/30 px-3 py-2 ring-1 ring-white/10"
                            />
                        </Field>

                        <div className="flex items-center gap-3">
                            <button
                                onClick={() =>
                                    patch({
                                        minProfitUsd: Number(s.minProfitUsd ?? 0),
                                        maxGasGwei: Number(s.maxGasGwei ?? 0),
                                    })
                                }
                                disabled={busy}
                                className="rounded-md bg-emerald-600/80 px-4 py-2 text-sm hover:bg-emerald-600 disabled:opacity-50"
                            >
                                Save Limits
                            </button>
                        </div>
                    </Card>

                    <Card>
                        <Field label="Lender">
                            <select
                                value={s.lender ?? 'BAL'}
                                onChange={(e) => patch({ lender: e.target.value as any })}
                                className="w-full rounded-md bg-black/30 px-3 py-2 ring-1 ring-white/10"
                                disabled={busy}
                            >
                                <option value="BAL">Balancer</option>
                                <option value="AAVE">Aave</option>
                            </select>
                        </Field>

                        <Toggle
                            label="Private transactions"
                            checked={!!s.privateTx}
                            onChange={(v) => patch({ privateTx: v })}
                            help="Submit via private relay instead of public mempool"
                            disabled={busy}
                        />

                        <Toggle
                            label="Backrun only"
                            checked={!!s.backrunOnly}
                            onChange={(v) => patch({ backrunOnly: v })}
                            help="Only execute when tied to a target pending tx"
                            disabled={busy}
                        />
                    </Card>
                </div>
            </GlassPanel>
        </div>
    );
}

function Card({ children }: { children: React.ReactNode }) {
    return <div className="rounded-lg border border-white/10 bg-white/[0.02] p-4 space-y-3">{children}</div>;
}

function Field({ label, children }: { label: string; children: React.ReactNode }) {
    return (
        <label className="flex flex-col gap-1">
            <span className="text-xs text-white/60">{label}</span>
            {children}
        </label>
    );
}

function Toggle({
    label,
    checked,
    onChange,
    help,
    disabled,
}: {
    label: string;
    checked: boolean;
    onChange: (v: boolean) => void;
    help?: string;
    disabled?: boolean;
}) {
    return (
        <div className="flex items-start justify-between gap-4">
            <div>
                <div className="text-sm">{label}</div>
                {help ? <div className="text-xs text-white/50">{help}</div> : null}
            </div>
            <button
                onClick={() => onChange(!checked)}
                disabled={disabled}
                className={`h-7 w-12 rounded-full transition ${checked ? 'bg-emerald-600' : 'bg-white/10'} ring-1 ring-white/10 relative`}
                aria-pressed={checked}
            >
                <span
                    className={`absolute top-0.5 h-6 w-6 rounded-full bg-white transition ${checked ? 'right-0.5' : 'left-0.5'}`}
                />
            </button>
        </div>
    );
}
