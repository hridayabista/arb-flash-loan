'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { GlassPanel, SectionTitle, Table, Button } from '@/components/glass';
import { listQuoteable, getTokenPrice } from '@/lib/api';
import { shortAddr } from '@/lib/format';

type Row = {
    address: string;
    symbol?: string;
    name?: string;
    decimals?: number;
    lastPrice?: number | null;
    lastPriceAt?: string | null;
};

/* stable UTC time (prevents hydration mismatch) */
function timeHHMMSSutc(x: unknown): string {
    try {
        if (!x) return '—';
        const d = new Date(x as any);
        if (isNaN(d.getTime())) return '—';
        return d.toISOString().slice(11, 19) + 'Z';
    } catch {
        return '—';
    }
}

export default function QuoteableTokensPage() {
    const [rows, setRows] = useState<Row[]>([]);
    const [loading, setLoading] = useState(true);
    const [refreshing, setRefreshing] = useState<string | null>(null);

    const load = async () => {
        setLoading(true);
        try {
            const t = await listQuoteable();
            setRows(t);
        } catch (e) {
            alert((e as Error).message);
        } finally {
            setLoading(false);
        }
    };

    useEffect(() => {
        load();
    }, []);

    const refresh = async (addr: string) => {
        setRefreshing(addr);
        try {
            await getTokenPrice(addr);
            await load();
        } catch (e) {
            alert((e as Error).message);
        } finally {
            setRefreshing(null);
        }
    };

    return (
        <div className="grid gap-4">
            <GlassPanel>
                <SectionTitle
                    title="Quoteable Tokens"
                    subtitle="Hygiene-filtered set the scanner/executor will use"
                    right={<Link href="/discovery" className="text-sm text-white/70 hover:text-white">Discovery →</Link>}
                />

                <div className="overflow-hidden rounded-lg border border-white/10">
                    <Table>
                        <thead className="bg-white/[0.04]">
                            <tr className="text-left">
                                <th className="px-4 py-2">Symbol</th>
                                <th className="px-4 py-2">Address</th>
                                <th className="px-4 py-2">Last Price</th>
                                <th className="px-4 py-2">Last Seen (UTC)</th>
                                <th className="px-4 py-2 w-32">Actions</th>
                            </tr>
                        </thead>
                        <tbody className="divide-y divide-white/10">
                            {loading ? (
                                <tr>
                                    <td colSpan={5} className="px-4 py-6 text-center text-white/60">Loading…</td>
                                </tr>
                            ) : rows.length === 0 ? (
                                <tr>
                                    <td colSpan={5} className="px-4 py-6 text-center text-white/60">No tokens</td>
                                </tr>
                            ) : rows.map(r => (
                                <tr key={r.address}>
                                    <td className="px-4 py-2">{r.symbol ?? '—'}</td>
                                    <td className="px-4 py-2 font-mono">{shortAddr(r.address)}</td>
                                    <td className="px-4 py-2">
                                        {r.lastPrice != null ? `$${r.lastPrice.toFixed(6)}` : '—'}
                                    </td>
                                    <td className="px-4 py-2 text-white/70">
                                        {r.lastPriceAt ? timeHHMMSSutc(r.lastPriceAt) : '—'}
                                    </td>
                                    <td className="px-4 py-2">
                                        <Button
                                            size="sm"
                                            variant="soft"
                                            disabled={refreshing === r.address}
                                            onClick={() => refresh(r.address)}
                                        >
                                            {refreshing === r.address ? 'Refreshing…' : 'Refresh price'}
                                        </Button>
                                    </td>
                                </tr>
                            ))}
                        </tbody>
                    </Table>
                </div>
            </GlassPanel>
        </div>
    );
} 