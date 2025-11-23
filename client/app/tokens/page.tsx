'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import { GlassPanel, SectionTitle, Table } from '@/components/glass';
import { BASE, ApiError } from '@/lib/api';
import type { TokenRecord } from '@/lib/types';
import { shortAddr } from '@/lib/format';

/** UI form model (independent from backend DTO) */
type Form = {
    chainId?: number;
    address: string;
    symbol: string;
    decimals: number;
    active: boolean;
    notes?: string;
    name?: string;
};

type Mode =
    | { kind: 'none' }
    | { kind: 'add' }
    | { kind: 'edit'; item: TokenRecord };

const emptyForm: Form = {
    chainId: 42161,
    address: '0x',
    symbol: '',
    decimals: 18,
    active: true,
    notes: '',
    name: '',
};

/* ----------------------- helpers ----------------------- */
function getAddr(t: TokenRecord): string {
    return String((t as any).address ?? '');
}
function getDecimals(t: TokenRecord): number {
    const d = (t as any).decimals;
    return typeof d === 'number' ? d : 18;
}
function getSymbol(t: TokenRecord): string {
    return String((t as any).symbol ?? '');
}
function getNotes(t: TokenRecord): string {
    return String((t as any).notes ?? '');
}
function getChainId(t: TokenRecord): number | undefined {
    const c = (t as any).chainId;
    return typeof c === 'number' ? c : undefined;
}
/** Derive "active" from various possible flags: active | allow | !block | !blocked */
function isActive(t: TokenRecord): boolean {
    const any = t as any;
    if (typeof any.active === 'boolean') return any.active;
    if (typeof any.allow === 'boolean') return any.allow;
    if (typeof any.block === 'boolean') return !any.block;
    if (typeof any.blocked === 'boolean') return !any.blocked;
    return true;
}

/* ---------- URL & fetch normalization to avoid /api/api ---------- */
function urlFor(path: string): string {
    const base = BASE.replace(/\/+$/, '');
    const p = path.startsWith('/') ? path : `/${path}`;
    if (base.endsWith('/api') && p.startsWith('/api/')) {
        return `${base}${p.slice(4)}`;
    }
    return `${base}${p}`;
}
function authHeaders(): Record<string, string> {
    const h: Record<string, string> = { 'Content-Type': 'application/json' };
    const admin = process.env.NEXT_PUBLIC_ADMIN_TOKEN;
    const op = process.env.NEXT_PUBLIC_OPERATOR_TOKEN;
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
            if (e instanceof ApiError && e.status === 404) continue;
            throw e;
        }
    }
    if (lastErr) throw lastErr;
    throw new Error('No endpoint matched');
}

/* ----------------------- Local API wrappers ----------------------- */
async function listTokensSafe(): Promise<TokenRecord[]> {
    const body: any = await safeApi<any>([
        // prefer upstream mounted under /api (common)
        '/api/tokens',
        // fallback if upstream is mounted at root
        '/tokens',
    ]);
    if (Array.isArray(body)) return body;
    if (Array.isArray(body?.tokens)) return body.tokens;
    return [];
}

async function addTokenSafe(payload: any) {
    return await safeApi<{ ok: true }>(['/api/tokens', '/tokens'], {
        method: 'POST',
        body: JSON.stringify(payload),
    });
}
async function updateTokenSafe(address: string, patch: any) {
    const pathA = `/api/tokens/${address}`;
    const pathB = `/tokens/${address}`;
    return await safeApi<{ ok: true }>([pathA, pathB], {
        method: 'PATCH',
        body: JSON.stringify(patch),
    });
}

/** Per-token price and snapshots (batch endpoints intentionally NOT used) */
type PriceResp = { ok?: boolean; priceUsd?: number | string; source?: string; at?: string };
type Snap = { priceUsd?: number | string; at?: string };

/** Robust numeric parse – handles strings and scientific notation */
function toNum(x: unknown): number {
    if (typeof x === 'number') return Number.isFinite(x) ? x : NaN;
    if (typeof x === 'string') {
        const n = Number(x);
        return Number.isFinite(n) ? n : NaN;
    }
    return NaN;
}

async function fetchPriceOnce(address: string): Promise<{ price: number | null; at?: string; source?: string }> {
    const body = await safeApi<PriceResp>(
        [
            `/api/tokens/${address}/price`,
            `/tokens/${address}/price`,
        ],
        { method: 'GET' }
    );
    const price = toNum(body?.priceUsd);
    return { price: Number.isFinite(price) ? price : null, at: body?.at, source: body?.source };
}

async function fetchSnapshots(address: string, limit = 120): Promise<Snap[]> {
    const body = await safeApi<{ ok?: boolean; snapshots?: Snap[] }>(
        [
            `/api/tokens/${address}/price/snapshots?limit=${limit}`,
            `/tokens/${address}/price/snapshots?limit=${limit}`,
        ],
        { method: 'GET' }
    );
    const arr = Array.isArray(body?.snapshots) ? body.snapshots : [];
    return arr;
}

/** Compute 24h % change from snapshots (fallback to 0 if insufficient data) */
function computeChange24h(snaps: Snap[]): number | null {
    if (!snaps.length) return null;
    // snapshots assumed newest-last; ensure sort by time
    const sorted = [...snaps].sort((a, b) => new Date(a.at || 0).getTime() - new Date(b.at || 0).getTime());
    const now = Date.now();
    const t24 = now - 24 * 60 * 60 * 1000;

    let firstIdx = 0;
    // pick earliest snapshot not older than ~24h window start (or just first)
    for (let i = 0; i < sorted.length; i++) {
        const ts = new Date(sorted[i].at || 0).getTime();
        if (ts >= t24) {
            firstIdx = i;
            break;
        }
    }
    const start = toNum(sorted[firstIdx]?.priceUsd);
    const end = toNum(sorted[sorted.length - 1]?.priceUsd);
    if (!Number.isFinite(start) || !Number.isFinite(end) || start === 0) return null;
    return (end - start) / start;
}

/** Dynamic USD formatter – preserves tiny values instead of rounding to 0 */
function formatUsdSmart(v: number | null | undefined): string {
    if (!Number.isFinite(v || NaN) || !v) return '$0.00';
    const abs = Math.abs(v);
    let max = 2;
    if (abs < 0.000001) max = 12;
    else if (abs < 0.00001) max = 10;
    else if (abs < 0.0001) max = 8;
    else if (abs < 0.01) max = 6;
    else if (abs < 1) max = 4;
    return `$${v.toLocaleString(undefined, { maximumFractionDigits: max })}`;
}
function formatPct(p: number | null | undefined): { text: string; cls: string } {
    if (!Number.isFinite(p || NaN)) return { text: '—', cls: '' };
    const pct = (p as number) * 100;
    const sign = pct > 0 ? '+' : '';
    const text = `${sign}${pct.toFixed(2)}%`;
    const cls = pct === 0 ? '' : pct > 0 ? 'text-emerald-400' : 'text-rose-400';
    return { text, cls };
}

/** simple async pool to limit concurrent per-token requests */
async function asyncPool<T, R>(limit: number, items: T[], task: (it: T, idx: number) => Promise<R>): Promise<R[]> {
    const ret: R[] = [];
    let i = 0;
    const running: Promise<void>[] = [];
    async function run(idx: number) {
        const r = await task(items[idx], idx);
        ret[idx] = r;
    }
    while (i < items.length) {
        while (running.length < limit && i < items.length) {
            const p = run(i);
            running.push(p.then(() => {
                const pos = running.indexOf(p as any);
                if (pos >= 0) running.splice(pos, 1);
            }));
            i++;
        }
        await Promise.race(running);
    }
    await Promise.all(running);
    return ret;
}

/* ----------------------- Page ----------------------- */

type PriceRow = {
    price: number | null;
    change24h: number | null;
    updatedAt?: string;
    source?: string;
};

function normalizeAddr(x: string): string {
    if (!x) return '';
    return x.trim();
}

export default function TokensPage() {
    const [items, setItems] = useState<TokenRecord[]>([]);
    const [loading, setLoading] = useState(true);
    const [mode, setMode] = useState<Mode>({ kind: 'none' });
    const [form, setForm] = useState<Form>(emptyForm);
    const [busy, setBusy] = useState(false);
    const [filter, setFilter] = useState('');
    const [autorefresh, setAutorefresh] = useState(true);
    const [prices, setPrices] = useState<Record<string, PriceRow>>({});

    const timerRef = useRef<number | null>(null);

    const load = async () => {
        setLoading(true);
        try {
            const rows = await listTokensSafe();
            setItems(rows ?? []);
        } catch (e) {
            alert((e as Error).message);
        } finally {
            setLoading(false);
        }
    };

    async function refreshPrices(current: TokenRecord[]) {
        const addrs = current.map(getAddr).filter(Boolean);
        if (addrs.length === 0) return;

        // fetch price + snapshots per token (limit concurrency a bit)
        const results = await asyncPool(4, addrs, async (addr) => {
            try {
                const [p, snaps] = await Promise.all([fetchPriceOnce(addr), fetchSnapshots(addr, 120).catch(() => [])]);
                const change24h = computeChange24h(snaps);
                return {
                    addr,
                    price: p.price,
                    change24h,
                    updatedAt: p.at || (snaps.length ? snaps[snaps.length - 1].at : undefined),
                    source: p.source,
                };
            } catch {
                return { addr, price: null, change24h: null, updatedAt: undefined, source: undefined };
            }
        });

        const map: Record<string, PriceRow> = { ...prices };
        for (const r of results) {
            map[r.addr] = {
                price: r.price,
                change24h: r.change24h,
                updatedAt: r.updatedAt,
                source: r.source,
            };
        }
        setPrices(map);
    }

    useEffect(() => {
        load();
    }, []);

    // refresh prices when items change
    useEffect(() => {
        if (!items.length) return;
        refreshPrices(items);
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [items]);

    // auto refresh
    useEffect(() => {
        if (timerRef.current) {
            window.clearInterval(timerRef.current);
            timerRef.current = null;
        }
        if (autorefresh) {
            timerRef.current = window.setInterval(() => {
                if (items.length) refreshPrices(items);
            }, 15_000); // 15s refresh
        }
        return () => {
            if (timerRef.current) window.clearInterval(timerRef.current);
        };
    }, [autorefresh, items]);

    const startAdd = () => {
        setMode({ kind: 'add' });
        setForm(emptyForm);
    };

    const startEdit = (item: TokenRecord) => {
        setMode({ kind: 'edit', item });
        setForm({
            chainId: getChainId(item) ?? 42161,
            address: getAddr(item),
            symbol: getSymbol(item),
            decimals: getDecimals(item),
            active: isActive(item),
            notes: getNotes(item),
            name: '',
        });
    };

    const cancel = () => {
        setMode({ kind: 'none' });
        setForm(emptyForm);
    };

    const submit = async () => {
        try {
            setBusy(true);
            const bodyAddr = normalizeAddr(form.address);
            const bodySymbol = (form.symbol || '').trim();
            const bodyDecimals = Number.isFinite(form.decimals) ? form.decimals : 18;
            const bodyChainId = typeof form.chainId === 'number' ? form.chainId : 42161;

            if (!bodyAddr || !bodyAddr.startsWith('0x') || bodyAddr.length !== 42) {
                alert('Please enter a valid ERC-20 address (0x… 42 chars).');
                setBusy(false);
                return;
            }
            if (!bodySymbol) {
                alert('Please enter a token symbol.');
                setBusy(false);
                return;
            }

            if (mode.kind === 'add') {
                await addTokenSafe({
                    address: bodyAddr as any,
                    symbol: bodySymbol,
                    decimals: bodyDecimals,
                    chainId: bodyChainId,
                    ...(form.notes ? { notes: form.notes } : {}),
                    ...(typeof form.active === 'boolean' ? { allow: form.active } : {}),
                } as any);
            } else if (mode.kind === 'edit') {
                const addrPath = normalizeAddr(getAddr(mode.item));
                await updateTokenSafe(addrPath as any, {
                    symbol: bodySymbol,
                    decimals: bodyDecimals,
                    chainId: bodyChainId,
                    ...(form.notes ? { notes: form.notes } : { notes: '' }),
                    ...(typeof form.active === 'boolean' ? { allow: form.active } : {}),
                } as any);
            }

            await load();
            cancel();
        } catch (e) {
            if (e instanceof ApiError && (e.status === 401 || e.status === 403)) {
                alert('Unauthorized: operator/admin token is required to modify tokens.');
            } else {
                alert((e as Error).message);
            }
        } finally {
            setBusy(false);
        }
    };

    const blockToken = async (address: string) => {
        if (!confirm('Block this token? This hides it from scanner/executor.')) return;
        try {
            await updateTokenSafe(address as any, { block: true } as any);
            await load();
        } catch (e) {
            if (e instanceof ApiError && (e.status === 401 || e.status === 403)) {
                alert('Unauthorized: operator/admin token is required to block tokens.');
            } else {
                alert((e as Error).message);
            }
        }
    };

    const toggleActive = async (row: TokenRecord) => {
        try {
            const next = !isActive(row);
            await updateTokenSafe(getAddr(row) as any, { allow: next } as any);
            await load();
        } catch (e) {
            if (e instanceof ApiError && (e.status === 401 || e.status === 403)) {
                alert('Unauthorized: operator/admin token is required to update allow/active.');
            } else {
                alert((e as Error).message);
            }
        }
    };

    const filtered = useMemo(() => {
        if (!filter) return items;
        const q = filter.toLowerCase();
        return items.filter((i) =>
            getSymbol(i).toLowerCase().includes(q) ||
            getNotes(i).toLowerCase().includes(q) ||
            getAddr(i)?.toLowerCase().includes(q)
        );
    }, [items, filter]);

    return (
        <div className="grid gap-4">
            <GlassPanel>
                <SectionTitle
                    title="Tokens"
                    subtitle="Registry used by discovery, pricing, and scanner."
                    right={
                        <div className="flex items-center gap-3">
                            <label className="flex items-center gap-2 text-sm text-white/80">
                                <input
                                    type="checkbox"
                                    className="accent-white/80"
                                    checked={autorefresh}
                                    onChange={(e) => setAutorefresh(e.target.checked)}
                                />
                                Auto refresh
                            </label>
                            <input
                                placeholder="Search…"
                                className="h-10 w-48 rounded-lg bg-white/5 px-3 text-sm outline-none border border-white/10"
                                value={filter}
                                onChange={(e) => setFilter(e.target.value)}
                            />
                            <button
                                onClick={() => { load(); if (items.length) refreshPrices(items); }}
                                className="rounded-md bg-white/5 px-3 py-2 text-sm text-white/80 ring-1 ring-white/10 hover:bg-white/10"
                            >
                                Refresh
                            </button>
                            <button
                                onClick={startAdd}
                                className="rounded-md bg-emerald-500/10 px-3 py-2 text-sm text-emerald-300 ring-1 ring-emerald-400/30 hover:bg-emerald-500/20"
                            >
                                + Add
                            </button>
                        </div>
                    }
                />

                {/* table */}
                <div className="overflow-hidden rounded-lg border border-white/10">
                    <Table>
                        <thead className="bg-white/[0.04]">
                            <tr className="text-left">
                                <th className="px-4 py-2">Symbol</th>
                                <th className="px-4 py-2">Address</th>
                                <th className="px-4 py-2">Decimals</th>
                                <th className="px-4 py-2">Price</th>
                                <th className="px-4 py-2">Δ24h</th>
                                <th className="px-4 py-2">Updated</th>
                                <th className="px-4 py-2">Active</th>
                                <th className="px-4 py-2">Notes</th>
                                <th className="px-4 py-2 w-40">Actions</th>
                            </tr>
                        </thead>
                        <tbody className="divide-y divide-white/10">
                            {loading ? (
                                <tr>
                                    <td colSpan={9} className="px-4 py-6 text-center text-white/60">
                                        Loading…
                                    </td>
                                </tr>
                            ) : filtered.length === 0 ? (
                                <tr>
                                    <td colSpan={9} className="px-4 py-6 text-center text-white/60">
                                        No tokens
                                    </td>
                                </tr>
                            ) : (
                                filtered.map((t) => {
                                    const addr = getAddr(t);
                                    const priceRow = prices[addr];
                                    const priceText = formatUsdSmart(priceRow?.price ?? null);
                                    const ch = formatPct(priceRow?.change24h ?? null);
                                    return (
                                        <tr key={(t as any).id ?? addr}>
                                            <td className="px-4 py-2">{getSymbol(t) || '—'}</td>
                                            <td className="px-4 py-2 font-mono">{shortAddr(addr)}</td>
                                            <td className="px-4 py-2">{getDecimals(t)}</td>
                                            <td className="px-4 py-2">{priceText}</td>
                                            <td className={`px-4 py-2 ${ch.cls}`}>{ch.text}</td>
                                            <td className="px-4 py-2">
                                                {priceRow?.updatedAt ? new Date(priceRow.updatedAt).toISOString() : '—'}
                                            </td>
                                            <td className="px-4 py-2">
                                                <label className="inline-flex items-center gap-2 text-sm">
                                                    <input
                                                        type="checkbox"
                                                        className="accent-white/80"
                                                        checked={isActive(t)}
                                                        onChange={() => toggleActive(t)}
                                                        title="Toggle allow/active"
                                                    />
                                                    {isActive(t) ? 'yes' : 'no'}
                                                </label>
                                            </td>
                                            <td className="px-4 py-2 text-white/70">{getNotes(t) || '—'}</td>
                                            <td className="px-4 py-2">
                                                <div className="flex items-center gap-2">
                                                    <button
                                                        className="rounded-md bg-white/5 px-2 py-1 text-xs hover:bg-white/10"
                                                        onClick={() => startEdit(t)}
                                                    >
                                                        Edit
                                                    </button>
                                                    <button
                                                        className="rounded-md bg-rose-500/10 px-2 py-1 text-xs text-rose-300 ring-1 ring-rose-400/30 hover:bg-rose-500/20"
                                                        onClick={() => blockToken(addr)}
                                                    >
                                                        Block
                                                    </button>
                                                </div>
                                            </td>
                                        </tr>
                                    );
                                })
                            )}
                        </tbody>
                    </Table>
                </div>

                {/* editor */}
                {mode.kind !== 'none' && (
                    <div className="mt-4 p-4 rounded-xl border border-white/10 bg-white/5">
                        <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                            <Input
                                label="Address"
                                value={form.address}
                                onChange={(e) => setForm({ ...form, address: e.target.value })}
                            />
                            <Input
                                label="Symbol"
                                value={form.symbol}
                                onChange={(e) => setForm({ ...form, symbol: e.target.value })}
                            />
                            <Input
                                label="Decimals"
                                value={String(form.decimals ?? 18)}
                                onChange={(e) => setForm({ ...form, decimals: Number(e.target.value) || 18 })}
                            />
                            <Input
                                label="Chain ID"
                                value={String(form.chainId ?? '')}
                                onChange={(e) => {
                                    const v = e.target.value.trim();
                                    setForm({ ...form, chainId: v ? Number(v) : undefined });
                                }}
                            />
                            <Input
                                label="Notes"
                                value={form.notes ?? ''}
                                onChange={(e) => setForm({ ...form, notes: e.target.value })}
                            />
                            <Input
                                label="Name (UI only)"
                                value={form.name ?? ''}
                                onChange={(e) => setForm({ ...form, name: e.target.value })}
                            />
                            <label className="flex items-center gap-2 text-sm mt-1">
                                <input
                                    type="checkbox"
                                    className="accent-white/80"
                                    checked={!!form.active}
                                    onChange={(e) => setForm({ ...form, active: e.target.checked })}
                                />
                                Active (maps to allow)
                            </label>
                        </div>

                        <div className="mt-3 flex items-center gap-3">
                            <button
                                onClick={submit}
                                disabled={busy}
                                className="rounded-md bg-emerald-500/10 px-4 py-2 text-sm text-emerald-300 ring-1 ring-emerald-400/30 hover:bg-emerald-500/20"
                            >
                                {busy ? 'Saving…' : 'Save'}
                            </button>
                            <button
                                onClick={cancel}
                                className="rounded-md bg-white/5 px-4 py-2 text-sm hover:bg-white/10"
                            >
                                Cancel
                            </button>
                        </div>
                    </div>
                )}
            </GlassPanel>
        </div>
    );
}

/* mini input component to keep file self-contained */
function Input({
    label,
    value,
    onChange,
}: {
    label: string;
    value: string;
    onChange: (e: React.ChangeEvent<HTMLInputElement>) => void;
}) {
    return (
        <label className="block">
            <div className="text-xs mb-1 text-white/70">{label}</div>
            <input
                className="h-10 w-full rounded-lg bg-white/5 px-3 text-sm outline-none border border-white/10"
                value={value}
                onChange={onChange}
            />
        </label>
    );
}
