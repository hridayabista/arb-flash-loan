import { prisma } from "../lib/prisma";
import { env } from "../config/env";
import { readErc20Meta } from "../adapters/contracts/erc20";
import { getUsdPriceAndSnapshot } from "./price.service";
import { logger } from "../lib/logger";
import { DEFAULT_TAGS_FOR_DISCOVERY } from "../config/constants";

export type ManualAddPayload = {
    address: string;
    overrides?: { name?: string; symbol?: string; decimals?: number };
    tags?: string[];
    allow?: boolean;
    block?: boolean;
    minLiquidityUsd?: number;
    paused?: boolean;
    notes?: string;
};

export type AddOrUpdateResult = {
    token: {
        id: string;
        chainId: number;
        address: string;
        name: string;
        symbol: string;
        decimals: number;
        enabled: boolean;
        paused: boolean;
        minLiquidityUsd: number | null;
        notes: string | null;
    };
    price: number | null;
    priceSource: "CHAINLINK" | "ROUTER_MID" | null;
};

const normalizeAddress = (addr: string) => addr.trim().toLowerCase();

/** Upsert a token, auto-detecting ERC-20 fields; apply overrides, tags, allow/block. */
export async function addOrUpdateToken(payload: ManualAddPayload): Promise<AddOrUpdateResult> {
    const address = normalizeAddress(payload.address);
    const { name, symbol, decimals } = await readErc20Meta(address);

    const data = {
        chainId: env.CHAIN_ID,
        address,
        name: payload.overrides?.name ?? name,
        symbol: payload.overrides?.symbol ?? symbol,
        decimals: payload.overrides?.decimals ?? decimals,
        enabled: true,
        minLiquidityUsd: payload.minLiquidityUsd ?? null,
        paused: payload.paused ?? false,
        notes: payload.notes ?? null,
    };

    // In your schema, Token.address is @unique, so use where: { address }
    const token = await prisma.token.upsert({
        where: { address },
        update: data,
        create: data,
    });

    // tags
    const tags = [...new Set([...(payload.tags || [])])];
    if (tags.length) {
        await prisma.$transaction(
            tags.map((tag) =>
                prisma.tokenTag.upsert({
                    where: { tokenId_tag: { tokenId: token.id, tag } },
                    update: {},
                    create: { tokenId: token.id, tag },
                })
            )
        );
    }

    // allow/block lists
    if (payload.allow) {
        await prisma.tokenList.upsert({
            where: { tokenId_kind: { tokenId: token.id, kind: "ALLOW" } },
            update: {},
            create: { tokenId: token.id, kind: "ALLOW" },
        });
    }
    if (payload.block) {
        await prisma.tokenList.upsert({
            where: { tokenId_kind: { tokenId: token.id, kind: "BLOCK" } },
            update: {},
            create: { tokenId: token.id, kind: "BLOCK" },
        });
    }

    // pricing snapshot (non-fatal)
    let price: number | null = null;
    let priceSource: "CHAINLINK" | "ROUTER_MID" | null = null;
    try {
        const priceRes = await getUsdPriceAndSnapshot(token.id, address, token.symbol);
        price = (priceRes?.priceUsd ?? null) as any;
        priceSource = (priceRes?.source ?? null) as any;
    } catch {
        /* ignore pricing failure */
    }

    return {
        token: {
            id: token.id,
            chainId: token.chainId,
            address: token.address,
            name: token.name,
            symbol: token.symbol,
            decimals: token.decimals,
            enabled: token.enabled,
            paused: token.paused,
            // Prisma.Decimal | null -> number | null
            minLiquidityUsd: token.minLiquidityUsd != null ? Number(token.minLiquidityUsd) : null,
            notes: token.notes,
        },
        price,
        priceSource,
    };
}

/** Returns tokens (optionally with latest USD & wallet balance placeholder) */
export async function listTokens(_opts: { wallet?: string } = {}) {
    const tokens = await prisma.token.findMany({
        where: { chainId: env.CHAIN_ID, enabled: true },
        orderBy: { symbol: "asc" },
        include: {
            // relation names per your schema
            PriceSnapshot: { orderBy: { at: "desc" }, take: 1 },
            TokenList: true,
            TokenTag: true,
        },
    });

    return tokens.map((t) => {
        const last = t.PriceSnapshot[0];
        const allow = t.TokenList.some((l) => l.kind === "ALLOW");
        const block = t.TokenList.some((l) => l.kind === "BLOCK");
        const priceUsd = last?.priceUsd ?? null;

        return {
            id: t.id,
            chainId: t.chainId,
            address: t.address,
            symbol: t.symbol,
            name: t.name,
            decimals: t.decimals,
            paused: t.paused,
            // Prisma.Decimal | null -> number | null
            minLiquidityUsd: t.minLiquidityUsd != null ? Number(t.minLiquidityUsd) : null,
            allow,
            block,
            tags: t.TokenTag.map((x) => x.tag),
            priceUsd,
        };
    });
}

/** Autodiscovery: index configured Aave/Balancer/DEX seeds (env-based for now). */
export async function autodiscoverTokens() {
    const seeds = Array.from(
        new Set(
            [...env.AAVE_RESERVES, ...env.BALANCER_TOKENS, ...env.DEX_HOT_TOKENS].map((a) =>
                normalizeAddress(a)
            )
        )
    );

    logger.info({ count: seeds.length }, "autodiscovery seeds");
    const results: AddOrUpdateResult[] = [];

    for (const addr of seeds) {
        try {
            const res = await addOrUpdateToken({
                address: addr,
                tags: DEFAULT_TAGS_FOR_DISCOVERY,
                allow: true,
            });
            results.push(res);
        } catch (e: any) {
            logger.warn({ addr, err: e?.message }, "autodiscover token failed");
        }
    }

    return results;
}

export default {
    addOrUpdateToken,
    listTokens,
    autodiscoverTokens,
};
