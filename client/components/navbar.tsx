'use client';

import { useEffect, useMemo, useState } from 'react';
import { getHealth, getSettings } from '@/lib/api';
import type { Health, Settings } from '@/lib/types';
import { useInterval } from '@/lib/hooks';
import { cx } from './glass';

function Chip({
    children,
    tone = 'neutral',
}: {
    children: React.ReactNode;
    tone?: 'neutral' | 'good' | 'warn';
}) {
    const styles = {
        neutral: 'bg-white/8 border-white/10',
        good: 'bg-emerald-400/10 border-emerald-300/20 text-emerald-100',
        warn: 'bg-amber-400/10 border-amber-300/20 text-amber-100',
    }[tone];
    return <span className={cx('text-xs px-2.5 py-1 rounded-lg border', styles)}>{children}</span>;
}

const NET_KEY = 'wallet.net';
type Net = 'arbitrumSepolia' | 'arbitrumOne';

function chainNameFromId(id?: number | string) {
    const n = typeof id === 'string' ? parseInt(id, 16) || parseInt(id, 10) : id;
    if (n === 42161) return 'arbitrumOne';
    if (n === 421614) return 'arbitrumSepolia';
    return `chain:${n ?? '?'}`;
}

export default function Navbar() {
    const [mounted, setMounted] = useState(false);
    const [health, setHealth] = useState<Health | null>(null);
    const [settings, setSettings] = useState<Settings | null>(null);
    const [walletNet, setWalletNet] = useState<Net>(() => {
        if (typeof window === 'undefined') return 'arbitrumSepolia';
        return (localStorage.getItem(NET_KEY) as Net) || 'arbitrumSepolia';
    });

    // injected wallet state
    const [mmAddress, setMmAddress] = useState<string | null>(null);
    const [mmChainId, setMmChainId] = useState<number | null>(null);

    useEffect(() => setMounted(true), []);

    const hasWallet = useMemo(() => {
        if (!mounted) return false;
        return !!(globalThis as any)?.ethereum?.request;
    }, [mounted]);

    const load = async () => {
        try {
            const [h, s] = await Promise.all([
                getHealth().catch(() => null as any),
                getSettings().catch(() => null as any),
            ]);
            setHealth(h);
            setSettings(s);
        } catch { }
    };

    useEffect(() => {
        load();
    }, []);
    useInterval(load, 10_000);

    function changeNet(n: Net) {
        setWalletNet(n);
        if (typeof window !== 'undefined') {
            localStorage.setItem(NET_KEY, n);
            window.dispatchEvent(new CustomEvent('wallet-net-changed', { detail: n }));
        }
    }

    async function connectWallet() {
        if (!mounted) return;
        const eth = (globalThis as any).ethereum;
        if (!eth?.request) return;
        try {
            const accounts: string[] = await eth.request({ method: 'eth_requestAccounts' });
            const addr = accounts?.[0] || null;
            setMmAddress(addr);

            const chainIdHex: string = await eth.request({ method: 'eth_chainId' });
            const cid = parseInt(chainIdHex, 16);
            setMmChainId(cid);

            if (cid === 42161) changeNet('arbitrumOne');
            else if (cid === 421614) changeNet('arbitrumSepolia');
        } catch (e) {
            console.warn('wallet connect failed', e);
        }
    }

    useEffect(() => {
        if (!mounted) return;
        const eth = (globalThis as any).ethereum;
        if (!eth?.on) return;

        const onAccountsChanged = (accs: string[]) => {
            setMmAddress(accs?.[0] || null);
        };
        const onChainChanged = (chainIdHex: string) => {
            const cid = parseInt(chainIdHex, 16);
            setMmChainId(cid);
            if (cid === 42161) changeNet('arbitrumOne');
            else if (cid === 421614) changeNet('arbitrumSepolia');
        };

        eth.on('accountsChanged', onAccountsChanged);
        eth.on('chainChanged', onChainChanged);
        return () => {
            try {
                eth.removeListener?.('accountsChanged', onAccountsChanged);
                eth.removeListener?.('chainChanged', onChainChanged);
            } catch { }
        };
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [mounted]);

    const chainLabel = chainNameFromId(mmChainId ?? undefined);

    return (
        <header className="sticky top-0 z-30 backdrop-blur supports-[backdrop-filter]:bg-black/20 border-b border-white/10">
            <div className="px-4 md:px-6 h-14 flex items-center justify-between">
                <div className="font-semibold">Flash MEV Dashboard</div>
                <div className="flex items-center gap-3">
                    <div className="hidden md:flex items-center gap-2">
                        {!health ? (
                            <Chip tone="warn">No backend</Chip>
                        ) : (
                            <Chip tone="neutral">
                                {health.network} • block&nbsp;#{health.blockNumber?.toLocaleString?.() ?? health.blockNumber}
                            </Chip>
                        )}
                        {settings ? (
                            <Chip tone={settings.paused ? 'warn' : 'good'}>{settings.paused ? 'Paused' : 'Running'}</Chip>
                        ) : null}
                    </div>

                    {/* Wallet status / connect — SSR-safe */}
                    <div className="flex items-center gap-2">
                        {!mounted ? (
                            <Chip tone="neutral">Wallet</Chip>
                        ) : hasWallet ? (
                            mmAddress ? (
                                <>
                                    <Chip tone="neutral">{chainLabel}</Chip>
                                    <Chip tone="good">
                                        {mmAddress.slice(0, 6)}…{mmAddress.slice(-4)}
                                    </Chip>
                                </>
                            ) : (
                                <button
                                    onClick={connectWallet}
                                    className="text-xs px-3 py-1 rounded-lg bg-white/10 hover:bg-white/15 border border-white/10"
                                >
                                    Connect Wallet
                                </button>
                            )
                        ) : (
                            <Chip tone="warn">No wallet</Chip>
                        )}
                    </div>

                    {/* Backend wallet network picker (affects /wallet/balances) */}
                    <div className="glass rounded-lg border-white/10 px-2 py-1">
                        <label className="text-xs mr-2 text-white/70">Wallet net</label>
                        <select
                            value={walletNet}
                            onChange={(e) => changeNet(e.target.value as Net)}
                            className="bg-transparent text-gray-400 text-sm focus:outline-none"
                        >
                            <option value="arbitrumSepolia">Arbitrum Sepolia</option>
                            <option value="arbitrumOne">Arbitrum One</option>
                        </select>
                    </div>
                </div>
            </div>
        </header>
    );
}
