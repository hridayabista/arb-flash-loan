'use client';

import { useEffect, useState } from 'react';
import { GlassPanel, SectionTitle, Button } from '@/components/glass';
import { autodiscover, runDiscovery, listQuoteable } from '@/lib/api';

type RunRes = { ok: true; discovered: number; tookMs: number } | null;
type AutoRes = { ok: true; upserted: number; tokens: any[] } | null;

export default function DiscoveryPage() {
    const [running, setRunning] = useState(false);
    const [autoing, setAutoing] = useState(false);
    const [r, setR] = useState<RunRes>(null);
    const [a, setA] = useState<AutoRes>(null);
    const [quoteableCount, setQuoteableCount] = useState<number | null>(null);
    const [err, setErr] = useState<string | null>(null);
    const [lastUpdated, setLastUpdated] = useState<string | null>(null);

    // Initial quoteable count on mount
    useEffect(() => {
        (async () => {
            try {
                const q = await listQuoteable().catch(() => []);
                setQuoteableCount(q.length);
                setLastUpdated(new Date().toISOString());
            } catch {
                // ignore initial errors
            }
        })();
    }, []);

    const refreshQuoteables = async () => {
        try {
            const q = await listQuoteable().catch(() => []);
            setQuoteableCount(q.length);
            setLastUpdated(new Date().toISOString());
        } catch (e) {
            setErr((e as Error).message);
        }
    };

    const doRun = async () => {
        setErr(null);
        setRunning(true);
        try {
            const res = await runDiscovery(); // POST /api/discovery/run
            setR(res);
            await refreshQuoteables();
        } catch (e) {
            setErr((e as Error).message);
        } finally {
            setRunning(false);
        }
    };

    const doAuto = async () => {
        setErr(null);
        setAutoing(true);
        try {
            const res = await autodiscover(); // POST /api/tokens/auto/discover
            setA(res);
            await refreshQuoteables();
        } catch (e) {
            setErr((e as Error).message);
        } finally {
            setAutoing(false);
        }
    };

    return (
        <div className="grid gap-4">
            <GlassPanel>
                <SectionTitle
                    title="Discovery"
                    subtitle="Index Aave/Balancer + hot DEX tokens, then refresh quoteable universe."
                    right={
                        <div className="text-xs text-white/60">
                            {lastUpdated ? `Updated: ${lastUpdated.replace('T', ' ').slice(0, 19)}Z` : ''}
                        </div>
                    }
                />

                <div className="flex flex-wrap items-center gap-3">
                    <Button disabled={running} onClick={doRun} aria-busy={running}>
                        {running ? 'Running…' : 'Run Discovery'}
                    </Button>

                    <Button variant="soft" disabled={autoing} onClick={doAuto} aria-busy={autoing}>
                        {autoing ? 'Autodiscovering…' : 'Autodiscover (env seeds)'}
                    </Button>

                    <Button variant="soft" onClick={refreshQuoteables}>
                        Refresh Quoteables
                    </Button>

                    {quoteableCount !== null && (
                        <div className="ml-auto text-sm text-white/70">
                            Quoteable tokens:&nbsp;<span className="text-white">{quoteableCount}</span>
                        </div>
                    )}
                </div>

                {err ? <div className="mt-3 text-sm text-rose-300">{err}</div> : null}

                <div className="mt-5 grid grid-cols-1 md:grid-cols-2 gap-4">
                    <div className="rounded-xl border border-white/10 p-4 bg-white/5">
                        <div className="text-sm font-semibold mb-1">Run Discovery</div>
                        {r ? (
                            <div className="text-sm text-white/80">
                                Discovered <b>{r.discovered}</b> pools/tokens in <b>{r.tookMs}</b> ms
                            </div>
                        ) : (
                            <div className="text-sm text-white/60">— not run yet —</div>
                        )}
                    </div>

                    <div className="rounded-xl border border-white/10 p-4 bg-white/5">
                        <div className="text-sm font-semibold mb-1">Autodiscover (seeds)</div>
                        {a ? (
                            <div className="text-sm text-white/80">
                                Upserted <b>{a.upserted}</b> tokens
                            </div>
                        ) : (
                            <div className="text-sm text-white/60">— not run yet —</div>
                        )}
                    </div>
                </div>
            </GlassPanel>
        </div>
    );
}
