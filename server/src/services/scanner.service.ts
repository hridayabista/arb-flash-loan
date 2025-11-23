import { prisma } from "../lib/prisma";
import { env } from "../config/env";
import { quoteUniV3 } from "../adapters/dex/uniV3Quoter";
import { quoteCamelotV2Path } from "../adapters/dex/camelotV2Quoter";
import {
  FEE_TIERS,
  QUOTE_AMOUNT_ETH_WEI,
  SLIPPAGE_BPS_BY_BUCKET,
  FLASH_FEE_BPS,
} from "../config/constants";
import { provider } from "../lib/ethers";
import { ethers } from "ethers";
import { getGasQuote } from "./gas-oracle";
import { assessRisk } from "./risk.service";
import { getUsdPriceAndSnapshot, ensureFreshUsdSnapshots } from "../services/price.service";
import { evaluatePolicy } from "./policy.service";
// NOTE: We'll import SSE lazily as `any` later to be resilient to differing shapes.
// import sse from "../stream/sse";
import { listQuoteableTokens } from "./telemetry.service";

type Route = {
  tokenA: string;        // base / borrowed token (we borrow A)
  tokenB: string;        // quote token (USDC here)
  feeAB: number;         // UniV3 A->B
  feeBA: number;         // UniV3 B->A (0 if Camelot v2 second hop)
  useV2Second: boolean;  // true => Camelot v2 B->A
};

function applyBps(x: bigint, bps: number): bigint {
  return (x * BigInt(10_000 - Math.max(0, bps))) / 10_000n;
}

function clampSlippageByBucket(
  bucket: "LOW" | "MEDIUM" | "HIGH",  
  bps: number,
  setting: any | null
): number {
  if (!setting) return bps;
  const caps = {
    LOW: Number((setting as any).slippageMaxLowBps ?? 9999),
    MEDIUM: Number((setting as any).slippageMaxMedBps ?? 9999),
    HIGH: Number((setting as any).slippageMaxHighBps ?? 9999),
  };
  const cap = caps[bucket];
  return Math.min(bps, cap);
}

async function sseBroadcast(payload: any) {
  try {
    const mod: any = await import("../stream/sse");
    const sse: any = mod?.default ?? mod;
    if (sse?.broadcast) sse.broadcast("opportunity", payload);
  } catch {
    /* ignore SSE issues */
  }
}

export async function scanOnce(): Promise<string[]> {
  // Candidate tokens (enabled, not paused, and on ALLOW list)
  const tokens = await listQuoteableTokens();

  // If you keep an explicit allow list in DB, honor it; otherwise this set will be empty and we’ll fall back to all tokens.
  const allowIds = new Set(
    (await prisma.tokenList.findMany({ where: { kind: "ALLOW" }, select: { tokenId: true } }))
      .map((x) => x.tokenId)
  );

  const baseCandidates = allowIds.size
    ? tokens.filter((t) => allowIds.has(t.id))
    : tokens.slice();

  // Anchors
  const usdc = tokens.find((t) => t.address.toLowerCase() === env.USDC.toLowerCase());
  const maybeWeth = tokens.find((t) => t.address.toLowerCase() === env.WETH.toLowerCase());
  if (!usdc) return [];

  // Runtime context
  const [gas, blockNumber, setting] = await Promise.all([
    getGasQuote(),
    provider.getBlockNumber(),
    prisma.setting.findFirst({ where: { chainId: env.CHAIN_ID } }),
  ]);

  // Quote TTL & deadline config
  const quoteTtlMs = Number((setting as any)?.quoteTtlMs ?? 1500);
  const deadlineSecs = Number((setting as any)?.deadlineSecs ?? 60);

  // Freshness SLO: hard guard at ≤30s regardless of env (env may be stricter)
  const FRESH_MAX_SEC = Math.min(Number(env.PRICE_FRESHNESS_SEC || 30), 30);

  const created: string[] = [];

  for (const A of baseCandidates) {
    if (A.address.toLowerCase() === usdc.address.toLowerCase()) continue;

    // ── HARD FRESHNESS GUARD (≤30s): ensure USD snapshots for tokens used in quotes ──
    try {
      const freshness = await ensureFreshUsdSnapshots(
        [A.address, usdc.address],
        FRESH_MAX_SEC
      );

      const okA = freshness[A.address.toLowerCase()]?.fresh === true;
      const okUSDC = freshness[usdc.address.toLowerCase()]?.fresh === true;

      if (!okA || !okUSDC) {
        // Inform listeners that we skipped due to price freshness
        await sseBroadcast({
          type: "skip",
          code: "priceFreshness",
          tokenA: A.address,
          tokenB: usdc.address,
          details: {
            freshA: !!okA,
            freshUSDC: !!okUSDC,
            maxAgeSec: FRESH_MAX_SEC
          }
        });
        continue;
      }
    } catch {
      // If we failed to ensure freshness for any reason, skip to preserve SLO guarantees.
      await sseBroadcast({
        type: "skip",
        code: "priceFreshnessError",
        tokenA: A.address,
        tokenB: usdc.address
      });
      continue;
    }

    // ── Start quote clock (freshness) ───────────────────────────────────────────
    const quoteStartedAtMs = Date.now();

    // ── Hop #1: UniV3 A -> USDC (pick best fee) ───────────────────────────────
    let bestOutFirst: { fee: number; out: bigint } | null = null;

    for (const fee of FEE_TIERS) {
      const out = await quoteUniV3(A.address, usdc.address, fee, QUOTE_AMOUNT_ETH_WEI).catch(() => null);
      if (out && out > 0n) {
        if (!bestOutFirst || out > bestOutFirst.out) bestOutFirst = { fee, out };
      }
    }
    if (!bestOutFirst) continue;

    // ── Hop #2: CONTRACT-PARITY for second hop ─────────────────────────────────
    // UniV3 (USDC -> A), try best fee
    let bestBackUni: { fee: number; out: bigint } | null = null;
    for (const fee of FEE_TIERS) {
      const out = await quoteUniV3(usdc.address, A.address, fee, bestOutFirst.out).catch(() => null);
      if (out && out > 0n) {
        if (!bestBackUni || out > bestBackUni.out) bestBackUni = { fee, out };
      }
    }

    // Camelot DIRECT pair ONLY (2-token path [USDC, A]) to match on-chain router
    const backCamelot = await quoteCamelotV2Path([usdc.address, A.address], bestOutFirst.out).catch(() => null);

    let finalOutWei: bigint | null = null;
    let route: Route | null = null;

    if (bestBackUni && (!backCamelot || bestBackUni.out >= backCamelot)) {
      finalOutWei = bestBackUni.out;
      route = {
        tokenA: A.address,
        tokenB: usdc.address,
        feeAB: bestOutFirst.fee,
        feeBA: bestBackUni.fee,
        useV2Second: false,
      };
    } else if (backCamelot && backCamelot > 0n) {
      finalOutWei = backCamelot;
      route = {
        tokenA: A.address,
        tokenB: usdc.address,
        feeAB: bestOutFirst.fee,
        feeBA: 0,
        useV2Second: true,
      };
    }
    if (!route || !finalOutWei) continue;

    // Staleness guard: invalidate if observation cardinality changed or liquidity jumped >100bps since quote start
    const since = new Date(quoteStartedAtMs);
    let stale = false;
    try {
      const snaps = await prisma.poolSnapshot.findMany({
        where: {
          at: { gte: since },
          // pool: { chainId: env.CHAIN_ID },
        },
        orderBy: { at: "asc" },
        select: { meta: true, at: true, liquidityUsd: true },
      });

      if (snaps.length >= 2) {
        const first = snaps[0], last = snaps[snaps.length - 1];
        const obs0 = (first.meta as any)?.observationCardinality || 0;
        const obs1 = (last.meta as any)?.observationCardinality || 0;
        if (obs1 !== obs0) stale = true;

        const tvl0 = Number(first.liquidityUsd ?? 0);
        const tvl1 = Number(last.liquidityUsd ?? 0);
        if (tvl0 > 0 && Math.abs((tvl1 - tvl0) / tvl0) > 0.01) stale = true; // 100 bps
      }
    } catch {
      // ignore snapshot read errors for staleness guard
    }
    if (stale) {
      await sseBroadcast({
        type: "skip",
        code: "poolStale",
        tokenA: A.address,
        tokenB: usdc.address
      });
      continue;
    }

    // ── Risk assessment (score + bucket + suggested slippage/minProfit) ────────
    const risk = await assessRisk({
      tokenA: route.tokenA,
      tokenB: route.tokenB,
      feeAB: route.feeAB,
    });
    const primaryBucket = risk.level as "LOW" | "MEDIUM" | "HIGH";

    // ── Slippage: from risk engine or table, clamped by Setting caps ──────────
    const baseSlippageBps = SLIPPAGE_BPS_BY_BUCKET[primaryBucket] ?? risk.slippageBps;
    const slippageBps = clampSlippageByBucket(primaryBucket, baseSlippageBps, setting);

    // ── Quote freshness (TTL + optional pool observation change) ──────────────
    const ageMs = Date.now() - quoteStartedAtMs;
    const forceStaleByPool = !!(risk as any).breakdown?.poolObsCardinalityChanged;
    const isFresh = ageMs <= quoteTtlMs && !forceStaleByPool;
    if (!isFresh) {
      await sseBroadcast({
        type: "skip",
        code: "ttlStale",
        tokenA: route.tokenA,
        tokenB: route.tokenB,
        details: { ageMs, ttlMs: quoteTtlMs, forceStaleByPool }
      });
      continue;
    }

    // ── Apply slippage to both hops (contract-accurate minimums) ──────────────
    const outFirstMinWei = applyBps(bestOutFirst.out, slippageBps);
    const outFinalMinWei = applyBps(finalOutWei, slippageBps);

    // ── PnL model ─────────────────────────────────────────────────────────────
    const borrowWei = QUOTE_AMOUNT_ETH_WEI;
    const flashFeeWei = (borrowWei * BigInt(FLASH_FEE_BPS)) / 10_000n;
    const repayWei = borrowWei + flashFeeWei;

    const netTokens = finalOutWei - repayWei;

    const GAS_LIMIT_EST = 600_000n;
    const gasCostWei = (gas.legacyWei ?? 0n) * GAS_LIMIT_EST;
    const l1DataFeeWei = gas.l1DataFeeWei ?? 0n;

    const netProfitWei = netTokens - gasCostWei - l1DataFeeWei;

    // USD valuation — uses oracle pipeline
    const pxA = await getUsdPriceAndSnapshot(A.address).catch(() => ({
      priceUsd: 0,
      source: "MANUAL" as const,
    }));
    const decimalsA = A.decimals ?? 18;
    const scale = 10 ** Math.min(decimalsA, 18);
    const netProfitUsd = (Number(netProfitWei) / scale) * Number(pxA.priceUsd || 0);

    // Network fee USD (optional)
    let networkFeeUsd: number | null = null;
    try {
      if (maybeWeth) {
        const pxEth = await getUsdPriceAndSnapshot(maybeWeth.address);
        networkFeeUsd = (Number(gasCostWei + l1DataFeeWei) / 1e18) * Number(pxEth.priceUsd || 0);
      }
    } catch {
      networkFeeUsd = null;
    }

    // ── Centralized Policy evaluation (allowed buckets, min profit, concurrency, daily targets, routing)
    const policy = await evaluatePolicy({
      tokenA: A,
      riskLevel: primaryBucket,
      netProfitUsd,
    });

    const eligible = policy.eligible;

    // Deadline (tight)
    const now = Math.floor(Date.now() / 1000);
    const deadline = now + Math.max(15, Math.min(300, deadlineSecs));

    // Idempotency per block
    const routeStr = JSON.stringify({
      chainId: env.CHAIN_ID,
      ...route,
      amountInWei: borrowWei.toString(),
      blockNumber,
      deadline,
    });
    const routeHash = ethers.keccak256(ethers.toUtf8Bytes(routeStr));

    // Persist (always store with reason so rejections are auditable)
    const opp = await prisma.opportunity.create({
      data: {
        chainId: env.CHAIN_ID,
        lender: ((setting as any)?.lender ?? "BAL") as any,
        source: "scan:v1",

        tokenA: route.tokenA,
        tokenB: route.tokenB,
        feeAB: route.feeAB,
        feeBA: route.feeBA,
        useV2Second: route.useV2Second,

        amountInWei: borrowWei,
        expectedOutWei: finalOutWei,
        outFirstMinWei,
        outFinalMinWei,
        deadline,

        flashFeeWei,
        gasCostWei,
        l1DataFeeWei,
        netProfitWei,

        netProfitUsd,
        riskScore: (risk as any).score,
        riskLevel: primaryBucket,
        isProfitable: eligible, // pipeline filters on this
        reason: eligible ? "eligible" : (policy.reason ?? "policyReject"),

        routeHash,
        blockNumber,

        meta: {
          policy: {
            riskLevel: primaryBucket,
            minProfitUsd: policy.minProfitUsd,
            gasCapGwei: policy.gasCapGwei,
            autoExecEligible: policy.autoExecEligible,
            profitRouting: policy.profitRouting,
            eligible: policy.eligible,
            reason: policy.reason,
            reasonCode: (policy as any).reasonCode ?? null,
          },
          slippage: {
            chosenBps: slippageBps,
            engineBps: risk.slippageBps,
            tableBps: SLIPPAGE_BPS_BY_BUCKET[primaryBucket],
          },
          quote: {
            startedAtMs: quoteStartedAtMs,
            ageMs,
            ttlMs: quoteTtlMs,
            fresh: isFresh,
            forceStaleByPool,
          },
          riskBreakdown: risk.breakdown,
          fees: {
            networkFeeWei: (gasCostWei + l1DataFeeWei).toString(),
            networkFeeUsd: networkFeeUsd,
          },
        } as any,
      },
    });

    // Optional SSE
    try {
      // lazy import as any to tolerate different module shapes
      const mod: any = await import("../stream/sse");
      const sse: any = mod?.default ?? mod;
      if (sse?.broadcast) {
        // Prisma.JsonValue → cast before accessing .policy
        const metaAny = (opp as any).meta;
        const policyMeta = metaAny && typeof metaAny === "object" ? (metaAny as any).policy : undefined;

        sse.broadcast("opportunity", {
          type: "opportunity",
          id: opp.id,
          tokenA: opp.tokenA,
          tokenB: opp.tokenB,
          feeAB: opp.feeAB,
          feeBA: opp.feeBA,
          useV2Second: opp.useV2Second,
          amountInWei: (opp as any).amountInWei?.toString?.() ?? String((opp as any).amountInWei),
          outFirstMinWei: (opp as any).outFirstMinWei?.toString?.() ?? String((opp as any).outFirstMinWei),
          outFinalMinWei: (opp as any).outFinalMinWei?.toString?.() ?? String((opp as any).outFinalMinWei),
          expectedOutWei: (opp as any).expectedOutWei?.toString?.() ?? String((opp as any).expectedOutWei),
          lender: opp.lender,
          risk: opp.riskLevel,
          riskScore: opp.riskScore,
          netProfitUsd: Number(opp.netProfitUsd),
          networkFeeWei:
            ((opp as any).gasCostWei + (opp as any).l1DataFeeWei).toString?.() ??
            String((opp as any).gasCostWei + (opp as any).l1DataFeeWei),
          networkFeeUsd: networkFeeUsd,
          ttl: deadline - now,
          blockNumber: opp.blockNumber,
          eligible: !!policyMeta?.eligible,
          reason: policyMeta?.reason ?? null,
          reasonCode: policyMeta?.reasonCode ?? (policyMeta?.eligible ? "eligible" : "policyReject"),
          policy: policyMeta,
        });
      }
    } catch {
      /* ignore SSE issues */
    }
  
    created.push(opp.id);
  }

  return created;
}