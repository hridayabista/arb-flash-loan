import { Request, Response } from "express";
import { prisma } from "../lib/prisma";
import { env } from "../config/env";
import {
    addOrUpdateToken,
    listTokens as listTokensService,
    autodiscoverTokens,
} from "../services/token.service";
import { getUsdPriceAndSnapshot } from "../services/price.service";

function bad(res: Response, e: any) {
    const msg = e?.message || "internal error";
    const code = typeof e?.status === "number" ? e.status : 500;
    res.status(code).json({ ok: false, error: msg });
}

// POST /tokens/auto/discover
export async function autodiscover(_req: Request, res: Response) {
    try {
        const out = await autodiscoverTokens();
        res.json({ ok: true, upserted: out.length, tokens: out });
    } catch (e) {
        bad(res, e);
    }
}

// GET /tokens
export async function list(_req: Request, res: Response) {
    try {
        const tokens = await listTokensService();
        res.json({ ok: true, tokens });
    } catch (e) {
        bad(res, e);
    }
}

// POST /tokens (manual add)
export async function add(req: Request, res: Response) {
    try {
        const { address, overrides, tags, allow, block, minLiquidityUsd, paused, notes } = req.body || {};
        if (!address) return res.status(400).json({ ok: false, error: "address required" });

        const result = await addOrUpdateToken({
            address,
            overrides,
            tags,
            allow,
            block,
            minLiquidityUsd,
            paused,
            notes,
        });

        res.json({ ok: true, ...result });
    } catch (e) {
        bad(res, e);
    }
}

// GET /tokens/:address
export async function inspect(req: Request, res: Response) {
    try {
        const address = req.params.address.toLowerCase();

        // In your schema, Token.address is @unique -> use where: { address }
        const t = await prisma.token.findUnique({
            where: { address },
            include: {
                // relation names per your schema
                PriceSnapshot: { orderBy: { at: "desc" }, take: 1 },
                TokenList: true,
                TokenTag: true,
            },
        });
        if (!t) return res.status(404).json({ ok: false, error: "token not found" });

        const last = t.PriceSnapshot[0];
        res.json({
            ok: true,
            token: {
                id: t.id,
                chainId: t.chainId,
                address: t.address,
                symbol: t.symbol,
                name: t.name,
                decimals: t.decimals,
                paused: t.paused,
                minLiquidityUsd: t.minLiquidityUsd != null ? Number(t.minLiquidityUsd) : null,
                tags: t.TokenTag.map((x) => x.tag),
                allow: !!t.TokenList.find((l) => l.kind === "ALLOW"),
                block: !!t.TokenList.find((l) => l.kind === "BLOCK"),
                priceUsd: last?.priceUsd ?? null,
            },
        });
    } catch (e) {
        bad(res, e);
    }
}

// PATCH /tokens/:address  (hygiene + per-token policy overrides)
export async function patch(req: Request, res: Response) {
    try {
        const address = req.params.address.toLowerCase();
        const {
            paused,
            minLiquidityUsd,
            allow,
            block,
            notes,

            // policy overrides (optional)
            minProfitUsdOverride,
            allowedRisksCsvOverride,
            autoExecEligible,
        } = req.body || {};

        // NOTE: use `as any` to tolerate older DBs without these columns yet.
        const createData: any = {
            chainId: env.CHAIN_ID,
            address,
            name: "",
            symbol: "",
            decimals: 18,
            enabled: true,
            paused: !!paused,
            minLiquidityUsd: typeof minLiquidityUsd === "number" ? minLiquidityUsd : null,
            notes: notes ?? null,

            minProfitUsdOverride:
                typeof minProfitUsdOverride === "number" ? minProfitUsdOverride : null,
            allowedRisksCsvOverride:
                typeof allowedRisksCsvOverride === "string" ? allowedRisksCsvOverride : null,
            autoExecEligible:
                typeof autoExecEligible === "boolean" ? autoExecEligible : true,
        };

        const updateData: any = {
            paused: typeof paused === "boolean" ? paused : undefined,
            minLiquidityUsd: typeof minLiquidityUsd === "number" ? minLiquidityUsd : undefined,
            notes: notes ?? undefined,

            minProfitUsdOverride:
                typeof minProfitUsdOverride === "number" ? minProfitUsdOverride : undefined,
            allowedRisksCsvOverride:
                typeof allowedRisksCsvOverride === "string" ? allowedRisksCsvOverride : undefined,
            autoExecEligible:
                typeof autoExecEligible === "boolean" ? autoExecEligible : undefined,
        };

        const t = await prisma.token.upsert({
            where: { address },
            create: createData,
            update: updateData,
            include: { TokenList: true, TokenTag: true },
        });

        // allow/block list flips
        if (typeof allow === "boolean") {
            if (allow) {
                await prisma.tokenList.upsert({
                    where: { tokenId_kind: { tokenId: t.id, kind: "ALLOW" } },
                    update: {},
                    create: { tokenId: t.id, kind: "ALLOW" },
                });
            } else {
                await prisma.tokenList.deleteMany({ where: { tokenId: t.id, kind: "ALLOW" } });
            }
        }
        if (typeof block === "boolean") {
            if (block) {
                await prisma.tokenList.upsert({
                    where: { tokenId_kind: { tokenId: t.id, kind: "BLOCK" } },
                    update: {},
                    create: { tokenId: t.id, kind: "BLOCK" },
                });
            } else {
                await prisma.tokenList.deleteMany({ where: { tokenId: t.id, kind: "BLOCK" } });
            }
        }

        res.json({ ok: true });
    } catch (e) {
        bad(res, e);
    }
}

// GET /tokens/:address/price
export async function price(req: Request, res: Response) {
    try {
        const address = req.params.address.toLowerCase();
        const token = await prisma.token.findUnique({ where: { address } });
        if (!token) return res.status(404).json({ ok: false, error: "token not found" });

        // FIX: your price service expects a single argument — pass the address only
        const out = await getUsdPriceAndSnapshot(token.address);
        res.json({ ok: true, priceUsd: out?.priceUsd ?? null, source: out?.source ?? null });
    } catch (e) {
        bad(res, e);
    }
}

// GET /tokens/:address/price/snapshots
export async function priceSnapshots(req: Request, res: Response) {
    try {
        const address = req.params.address.toLowerCase();
        const token = await prisma.token.findUnique({
            where: { address },
            select: { id: true },
        });
        if (!token) return res.status(404).json({ ok: false, error: "token not found" });

        const limit = req.query.limit ? Number(req.query.limit) : 50;
        const rows = await prisma.priceSnapshot.findMany({
            where: { tokenId: token.id },
            orderBy: { at: "desc" },
            take: limit,
        });
        res.json({ ok: true, snapshots: rows });
    } catch (e) {
        bad(res, e);
    }
}

// GET /tokens/:address/liquidity  (placeholder for now)
export async function liquidity(req: Request, res: Response) {
    try {
        const address = req.params.address.toLowerCase();
        const token = await prisma.token.findUnique({
            where: { address },
            select: { id: true, symbol: true, address: true },
        });
        if (!token) return res.status(404).json({ ok: false, error: "token not found" });

        res.json({
            ok: true,
            liquidity: {
                aave: null,
                balancer: null,
                dex: { note: "DEX depth estimation to be implemented in No.2 scanner." },
            },
        });
    } catch (e) {
        bad(res, e);
    }
}

/// NEW: GET /tokens/quoteable — hygiene filter (fresh price + depth/age/obs; not paused/blocked)
export async function quoteable(_req: Request, res: Response) {
  try {
    const globalMinDepth =
      Number(process.env.MIN_LIQ_USD ?? env.MIN_LIQ_USD ?? 0);
    const minAgeDays =
      Number(process.env.MIN_POOL_AGE_DAYS ?? env.MIN_POOL_AGE_DAYS ?? 0);
    const minObs =
      Number(process.env.MIN_OBS_CARDINALITY ?? env.MIN_OBS_CARDINALITY ?? 0);
    const freshnessSec = Number(process.env.PRICE_FRESHNESS_SEC ?? 30); // ≤30s required

    const nowMs = Date.now();
    const freshSince = new Date(nowMs - freshnessSec * 1000);

    // BLOCK list via tokenList table
    const blocked = await prisma.tokenList.findMany({
      where: { kind: "BLOCK" },
      select: { tokenId: true },
    });
    const blockedSet = new Set(blocked.map((b) => b.tokenId));

    // Candidate tokens: enabled + not paused (no 'blocked' column here)
    const tokens = await prisma.token.findMany({
      where: { chainId: env.CHAIN_ID, enabled: true, paused: false },
      select: {
        id: true,
        address: true,
        symbol: true,
        decimals: true,
        minLiquidityUsd: true, // per-token override, may be null
      },
    });
    if (!tokens.length) return res.json({ ok: true, tokens: [] });

    // Build lookups
    const addrList = tokens.map((t) => t.address.toLowerCase());
    const idList = tokens.map((t) => t.id);

    // All pools that touch any of these tokens
    const pools = await prisma.pool.findMany({
      where: {
        chainId: env.CHAIN_ID,
        OR: [{ token0: { in: addrList } }, { token1: { in: addrList } }],
      },
      select: { token0: true, token1: true, dex: true, liquidityUsd: true, meta: true },
    });

    const poolsByAddr = new Map<string, any[]>();
    for (const p of pools) {
      const a0 = (p.token0 || "").toLowerCase();
      const a1 = (p.token1 || "").toLowerCase();
      if (addrList.includes(a0)) {
        const arr = poolsByAddr.get(a0) || [];
        arr.push(p);
        poolsByAddr.set(a0, arr);
      }
      if (addrList.includes(a1)) {
        const arr = poolsByAddr.get(a1) || [];
        arr.push(p);
        poolsByAddr.set(a1, arr);
      }
    }

    // Fresh price snapshots for candidates
    const snaps = await prisma.priceSnapshot.findMany({
      where: { tokenId: { in: idList }, at: { gte: freshSince } },
      orderBy: { at: "desc" },
      select: { tokenId: true, at: true, priceUsd: true, source: true },
    });
    const latestByToken = new Map<
      string,
      { at: Date; priceUsd: any; source: string }
    >();
    for (const s of snaps) {
      if (!latestByToken.has(s.tokenId)) latestByToken.set(s.tokenId, s);
    }

    // Helpers
    const poolAgeDays = (meta: any): number => {
      const raw = meta?.createdAtTs ?? meta?.createdAtChain ?? meta?.createdAt ?? null;
      if (!raw) return 999; // unknown -> treat as old (passes age check)
      if (typeof raw === "string") {
        const ts = Date.parse(raw);
        return isNaN(ts) ? 999 : (nowMs - ts) / 86_400_000;
      }
      if (typeof raw === "number") {
        const tsMs = raw > 1e12 ? raw : raw * 1000; // sec→ms if needed
        return (nowMs - tsMs) / 86_400_000;
      }
      return 999;
    };
    const obsCard = (meta: any): number =>
      Number(meta?.observationCardinality ?? meta?.obsCardinality ?? meta?.obs ?? 0);

    // Evaluate hygiene
    const out: Array<{
      id: string;
      address: string;
      symbol: string;
      decimals: number;
      lastPrice: string;
      lastPriceAt: string;
      priceSource: string;
    }> = [];

    for (const t of tokens) {
      if (blockedSet.has(t.id)) continue;

      // require fresh price
      const snap = latestByToken.get(t.id);
      if (!snap) continue;

      // pool hygiene
      const addrKey = t.address.toLowerCase();
      const tokenPools = poolsByAddr.get(addrKey) || [];
      const minDepthEff =
        typeof t.minLiquidityUsd === "number" ? t.minLiquidityUsd : globalMinDepth;

      const poolsOk =
        tokenPools.length === 0
          ? minDepthEff === 0 // allow if you explicitly set 0 for testing
          : tokenPools.some((p) => {
              const tvl = Number(p.liquidityUsd ?? 0);
              const ageOk = poolAgeDays(p.meta) >= minAgeDays;
              const obsOk = p.dex === "UNIV3" ? obsCard(p.meta) >= minObs : true;
              return tvl >= minDepthEff && ageOk && obsOk;
            });

      if (!poolsOk) continue;

      out.push({
        id: t.id,
        address: t.address,
        symbol: t.symbol,
        decimals: t.decimals,
        lastPrice:
          typeof snap.priceUsd === "object" && (snap.priceUsd as any)?.toString
            ? (snap.priceUsd as any).toString()
            : String(snap.priceUsd),
        lastPriceAt: snap.at.toISOString(),
        priceSource: snap.source,
      });
    }

    out.sort((a, b) => a.symbol.localeCompare(b.symbol));
    return res.json({ ok: true, tokens: out });
  } catch (e: any) {
    // use your existing error helper if present, otherwise send 500
    if (typeof (global as any).bad === "function") return (global as any).bad(res, e);
    return res.status(500).json({ ok: false, error: e?.message || "internal error" });
  }
}


/* ---- Compatibility aliases for your router expectations ---- */
export { list as listTokens };
export { add as addToken };
export { inspect as getToken };
export { price as getTokenPrice };
export { liquidity as getTokenLiquidity };
export { patch as patchToken };
export { priceSnapshots as getPriceSnapshots };