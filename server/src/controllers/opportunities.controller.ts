import { Request, Response } from "express";
import { prisma } from "../lib/prisma";
import { scanOnce } from "../services/scanner.service";

function bad(res: Response, e: any) {
    const msg = e?.message || "internal error";
    const code = typeof e?.status === "number" ? e.status : 500;
    res.status(code).json({ ok: false, error: msg });
}

/** Small CSV helpers */
function escapeCsvCell(x: any): string {
    if (x === null || x === undefined) return "";
    const s = String(x);
    if (/[",\n\r]/.test(s)) return `"${s.replace(/"/g, '""')}"`;
    return s;
}
function toCsv(headers: string[], rows: any[][]): string {
    const head = headers.map(escapeCsvCell).join(",") + "\r\n";
    const body = rows.map(r => r.map(escapeCsvCell).join(",")).join("\r\n");
    return head + body + (rows.length ? "\r\n" : "");
}
function filename(prefix: string) {
    const d = new Date();
    const pad = (n: number) => n.toString().padStart(2, "0");
    const stamp = `${d.getUTCFullYear()}${pad(d.getUTCMonth() + 1)}${pad(d.getUTCDate())}_${pad(d.getUTCHours())}${pad(d.getUTCMinutes())}${pad(d.getUTCSeconds())}Z`;
    return `${prefix}_${stamp}.csv`;
}

export async function postScan(_req: Request, res: Response) {
    try {
        const ids = await scanOnce();
        res.json({ ok: true, created: ids.length, ids });
    } catch (e) {
        bad(res, e);
    }
}

export async function listOpps(req: Request, res: Response) {
    try {
        const { profitable } = req.query;
        const where: any = {};
        if (profitable === "true") where.isProfitable = true;

        const opps = await prisma.opportunity.findMany({
            where,
            orderBy: { createdAt: "desc" },
            take: 50,
        });
        res.json({ ok: true, opportunities: opps });
    } catch (e) {
        bad(res, e);
    }
}

/**
 * GET /api/opps/export.csv (alias: /api/opportunities/export.csv)
 * Query params:
 *   - profitable=true|false
 *   - since=ISO8601
 *   - until=ISO8601
 *   - limit=number (default 5000, max 20000)
 */
export async function exportOppsCsv(req: Request, res: Response) {
    try {
        const { profitable, since, until, limit } = req.query as Record<string, string | undefined>;
        const where: any = {};
        if (profitable === "true") where.isProfitable = true;
        if (profitable === "false") where.isProfitable = false;

        if (since) {
            const s = new Date(since);
            if (!Number.isNaN(s.getTime())) {
                where.createdAt = { ...(where.createdAt || {}), gte: s };
            }
        }
        if (until) {
            const u = new Date(until);
            if (!Number.isNaN(u.getTime())) {
                where.createdAt = { ...(where.createdAt || {}), lte: u };
            }
        }

        const take = Math.min(Math.max(Number(limit ?? 5000), 1), 20000);

        const rows = await prisma.opportunity.findMany({
            where,
            orderBy: { createdAt: "desc" },
            take,
        });

        const headers = [
            "id", "createdAt", "chainId", "lender", "source",
            "routeHash", "blockNumber",
            "tokenA", "tokenB", "feeAB", "feeBA", "useV2Second",
            "amountInWei", "outFirstMinWei", "outFinalMinWei", "deadline",
            "expectedOutWei", "flashFeeWei", "gasCostWei", "l1DataFeeWei", "netProfitWei",
            "netProfitUsd",
            "riskScore", "riskLevel", "oracleDivergenceBps", "priceImpactBps", "mempoolGasPctl", "sandwichRiskScore",
            "isProfitable", "reason"
        ];

        const data = rows.map(r => [
            r.id,
            r.createdAt.toISOString(),
            r.chainId,
            r.lender,
            r.source,
            r.routeHash,
            r.blockNumber,
            r.tokenA,
            r.tokenB,
            r.feeAB,
            r.feeBA,
            r.useV2Second,
            (r as any).amountInWei?.toString?.() ?? String(r.amountInWei),
            (r as any).outFirstMinWei?.toString?.() ?? String(r.outFirstMinWei),
            (r as any).outFinalMinWei?.toString?.() ?? String(r.outFinalMinWei),
            (r as any).deadline?.toString?.() ?? String(r.deadline),
            (r as any).expectedOutWei?.toString?.() ?? String(r.expectedOutWei),
            (r as any).flashFeeWei?.toString?.() ?? String(r.flashFeeWei),
            (r as any).gasCostWei?.toString?.() ?? String(r.gasCostWei),
            (r as any).l1DataFeeWei?.toString?.() ?? String(r.l1DataFeeWei),
            (r as any).netProfitWei?.toString?.() ?? String(r.netProfitWei),
            r.netProfitUsd.toString(),
            r.riskScore,
            r.riskLevel,
            r.oracleDivergenceBps ?? "",
            r.priceImpactBps ?? "",
            r.mempoolGasPctl ?? "",
            r.sandwichRiskScore ?? "",
            r.isProfitable ? "true" : "false",
            r.reason ?? ""
        ]);

        const csv = toCsv(headers, data);
        res.setHeader("Content-Type", "text/csv; charset=utf-8");
        res.setHeader("Content-Disposition", `attachment; filename="${filename("opportunities")}"`);
        res.status(200).send(csv);
    } catch (e) {
        bad(res, e);
    }
}
