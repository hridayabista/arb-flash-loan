'use client';

import { useEffect, useRef, useState } from 'react';
import { ethers } from 'ethers';
import { GlassPanel, KPI, SectionTitle, Table } from '@/components/glass';
import {
  getStatsSummary,
  getWalletBalances,
  getOpportunities,
  streamOpportunities,
  addTokenToWallet,
} from '@/lib/api';
import type { StatsSummary, WalletBalances, Opportunity, Address } from '@/lib/types';
import { formatUsd, formatToken, shortAddr } from '@/lib/format';

type Net = 'arbitrumSepolia' | 'arbitrumOne';
const NET_EVENT = 'wallet-net-changed';
const ZERO_ADDRESS: Address = '0x0000000000000000000000000000000000000000';

/* ---------- Stable UTC time (avoids hydration mismatch) ---------- */
function timeHHMMSSutc(x: unknown): string {
  try {
    if (!x) return '—';
    const d = new Date(x as any);
    if (isNaN(d.getTime())) return '—';
    return d.toISOString().slice(11, 19) + 'Z'; // HH:MM:SSZ
  } catch {
    return '—';
  }
}

export default function DashboardPage() {
  const [summary, setSummary] = useState<StatsSummary | null>(null);
  const [wallet, setWallet] = useState<WalletBalances | null>(null);
  const [opps, setOpps] = useState<Opportunity[]>([]);
  const [loading, setLoading] = useState(true);
  const [net, setNet] = useState<Net>(() => {
    if (typeof window === 'undefined') return 'arbitrumSepolia';
    return (localStorage.getItem('wallet.net') as Net) || 'arbitrumSepolia';
  });

  // keep only last 10 items, unique by id
  const upsertOpp = (o: Opportunity) => {
    setOpps((prev) => {
      const byId = new Map(prev.map((x) => [x.id, x]));
      byId.set(o.id, o);
      const arr = Array.from(byId.values())
        .sort((a, b) => +new Date(b.createdAt) - +new Date(a.createdAt))
        .slice(0, 10);
      return arr;
    });
  };

  const cancelRef = useRef<null | (() => void)>(null);

  /** Fallback: read ETH balance from MetaMask if server returns nothing */
  async function tryClientWalletSnapshot(): Promise<WalletBalances | null> {
    try {
      if (typeof window === 'undefined') return null;
      const eth = (window as any).ethereum;
      if (!eth?.request) return null;

      const provider = new ethers.BrowserProvider(eth);
      // request accounts (user may deny)
      const accounts: string[] = await provider.send('eth_requestAccounts', []);
      const address = (accounts?.[0] ?? '') as Address;
      if (!address) return null;

      const [balBN, netInfo] = await Promise.all([provider.getBalance(address), provider.getNetwork()]);
      const chainId = Number(netInfo.chainId);
      const bal = balBN.toString();

      const snapshot: WalletBalances = {
        address,
        chainId,
        balances: [
          {
            token: 'ETH',
            symbol: 'ETH',
            decimals: 18,
            balance: bal,
            usd: undefined,
          },
        ],
        usdTotal: 0,
      };
      return snapshot;
    } catch {
      return null;
    }
  }

  const load = async (whichNet: Net) => {
    setLoading(true);
    try {
      // stats
      const s: StatsSummary =
        (await getStatsSummary().catch(
          () =>
          ({
            totalProfitUsd: 0,
            todayProfitUsd: 0,
            totalTrades: 0,
            todayTrades: 0,
            winRatePct: 0,
            lastExecAt: null,
          } as StatsSummary)
        )) || null!;
      setSummary(s);

      // server wallet (primary)
      const fallbackWallet: WalletBalances = {
        address: ZERO_ADDRESS,
        chainId: whichNet === 'arbitrumOne' ? 42161 : 421614,
        balances: [],
        usdTotal: 0,
      };

      const w = (await getWalletBalances({ network: whichNet }).catch(
        () => fallbackWallet
      )) as WalletBalances;

      // if server returns no balances, try client wallet (MetaMask) as a nice UI fallback
      let effectiveWallet: WalletBalances = w;
      if (!w?.balances?.length) {
        const mm = await tryClientWalletSnapshot();
        if (mm) effectiveWallet = mm;
      }
      setWallet(effectiveWallet);

      // opportunities (slice locally to 10)
      const oRaw: Opportunity[] = (await getOpportunities().catch(() => [])) as Opportunity[];
      setOpps(oRaw.slice(0, 10));
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    load(net);

    // Live stream (SSE/poll). Accept either a function or object with .close()
    try {
      cancelRef.current?.();
      const closer = streamOpportunities((o) => upsertOpp(o), () => { });
      const cancel =
        typeof closer === 'function'
          ? closer
          : () => {
            try {
              (closer as any)?.close?.();
            } catch { }
          };
      cancelRef.current = cancel;
    } catch {
      // ignore
    }

    const onChange = (e: CustomEvent) => {
      const n = e?.detail as Net;
      if (!n) return;
      setNet(n);
      load(n);
    };
    window.addEventListener(NET_EVENT, onChange as any);

    return () => {
      window.removeEventListener(NET_EVENT, onChange as any);
      try {
        cancelRef.current?.();
      } catch { }
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const today = summary?.todayProfitUsd ?? 0;
  const total = summary?.totalProfitUsd ?? 0;

  const canWatchAssets =
    typeof window !== 'undefined' && !!(window as any)?.ethereum?.request;

  async function handleAddTokenToWallet(addr: string, symbol: string, decimals = 18) {
    try {
      await addTokenToWallet({ address: addr, symbol, decimals });
    } catch (e) {
      console.warn('wallet_watchAsset failed', e);
    }
  }

  return (
    <div className="grid grid-cols-1 gap-6">
      {/* KPI Row */}
      <div className="grid grid-cols-1 gap-4 md:grid-cols-4">
        <KPI label="Today's Profit" value={formatUsd(today)} positive={today > 0} negative={today < 0} />
        <KPI label="Total Profit" value={formatUsd(total)} positive={total > 0} negative={total < 0} />
        <KPI label="Today Trades" value={(summary?.todayTrades ?? 0).toString()} />
        <KPI label="Win Rate" value={`${(summary?.winRatePct ?? 0).toFixed(1)}%`} />
      </div>

      {/* Wallet */}
      <GlassPanel>
        <SectionTitle
          title="Wallet Balances"
          subtitle={
            wallet?.address
              ? `Address: ${shortAddr(wallet.address)}`
              : 'No wallet data yet'
          }
          right={
            <div className="flex items-center gap-3">
              <div className="text-sm text-white/60">
                {wallet?.usdTotal ? formatUsd(wallet.usdTotal) : ''}
              </div>
              <button
                onClick={() => load(net)}
                className="text-xs px-3 py-1 rounded-md bg-white/10 hover:bg-white/15 border border-white/10"
              >
                Refresh
              </button>
            </div>
          }
        />
        <Table>
          <thead className="bg-white/5">
            <tr className="text-left">
              <th className="px-4 py-2">Token</th>
              <th className="px-4 py-2">Address</th>
              <th className="px-4 py-2">Balance</th>
              <th className="px-4 py-2 text-right">USD</th>
              <th className="px-4 py-2 text-right w-24">Wallet</th>
            </tr>
          </thead>
          <tbody>
            {wallet?.balances?.length ? (
              wallet.balances.map((b) => {
                const isNative = b.token === 'ETH';
                const tokenAddr = isNative ? '' : String(b.token);
                return (
                  <tr key={`${String(b.token)}-${b.symbol}`} className="border-t border-white/10">
                    <td className="px-4 py-2">{b.symbol}</td>
                    <td className="px-4 py-2 text-white/70">
                      {isNative ? '—' : shortAddr(tokenAddr as Address)}
                    </td>
                    <td className="px-4 py-2">{formatToken(b.balance, b.decimals)}</td>
                    <td className="px-4 py-2 text-right">{b.usd !== undefined ? formatUsd(b.usd) : '—'}</td>
                    <td className="px-4 py-2 text-right">
                      {!isNative && canWatchAssets ? (
                        <button
                          onClick={() => handleAddTokenToWallet(tokenAddr, b.symbol, b.decimals)}
                          className="text-xs px-2 py-1 rounded-md bg-white/10 hover:bg-white/15 border border-white/10"
                          title="Add to MetaMask"
                        >
                          Add
                        </button>
                      ) : (
                        <span className="text-xs text-white/40">—</span>
                      )}
                    </td>
                  </tr>
                );
              })
            ) : (
              <tr>
                <td colSpan={5} className="px-4 py-6 text-center text-white/60">
                  {loading ? 'Loading balances…' : 'No balances to display.'}
                </td>
              </tr>
            )}
          </tbody>
        </Table>
      </GlassPanel>

      {/* Recent Opportunities */}
      <GlassPanel>
        <SectionTitle
          title="Recent Opportunities"
          subtitle="Live feed (last 10). Execute from Scanner for full controls."
          right={
            <button
              onClick={() => load(net)}
              className="text-xs px-3 py-1 rounded-md bg-white/10 hover:bg-white/15 border border-white/10"
            >
              Refresh
            </button>
          }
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
            {opps.length ? (
              opps.map((o) => (
                <tr key={o.id} className="border-t border-white/10">
                  <td className="px-4 py-2 text-white/70">
                    {timeHHMMSSutc(o.createdAt)}
                  </td>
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
                  {loading ? 'Loading…' : 'No opportunities yet.'}
                </td>
              </tr>
            )}
          </tbody>
        </Table>
      </GlassPanel>
    </div>
  );
}