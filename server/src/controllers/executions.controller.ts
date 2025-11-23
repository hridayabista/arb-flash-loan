import { Request, Response } from "express";
import { prisma } from "../lib/prisma";
import { startExecutionForOpportunity } from "../services/execution.service";

function bad(res: Response, e: any) {
    const status = typeof e?.status === "number" ? e.status : 500;
    const msg = e?.message || "internal error";
    res.status(status).json({ ok: false, error: msg });
}

// POST /api/exec/:oppId  (path-style)
export async function postExec(req: Request, res: Response) {
    try {
        const oppId = req.params.oppId;
        if (!oppId) return res.status(400).json({ ok: false, error: "oppId required" });
        const execution = await startExecutionForOpportunity(oppId);

        // Read possibly-new fields through `any` to avoid TS errors until prisma generate is run.
        const fallbackReason =
            (execution as any)?.fallbackReason ??
            ((execution as any)?.routeJson?.laneFallbackReason ?? null);

        res.json({
            ok: true,
            executionId: execution?.id ?? null,
            status: execution?.status ?? null,
            relayKind: execution?.relayKind ?? null,
            fallbackReason
        });
    } catch (e) {
        bad(res, e);
    }
}

// POST /api/execute  (body-style: { id })
export async function postExecute(req: Request, res: Response) {
    try {
        const id = String((req.body?.id ?? "")).trim();
        if (!id) return res.status(400).json({ ok: false, error: "id required" });
        const execution = await startExecutionForOpportunity(id);

        const fallbackReason =
            (execution as any)?.fallbackReason ??
            ((execution as any)?.routeJson?.laneFallbackReason ?? null);

        res.json({
            ok: true,
            executionId: execution?.id ?? null,
            status: execution?.status ?? null,
            relayKind: execution?.relayKind ?? null,
            fallbackReason
        });
    } catch (e) {
        bad(res, e);
    }
}

// GET /api/executions?limit=100
export async function listExecs(req: Request, res: Response) {
    try {
        const limit = req.query.limit ? Number(req.query.limit) : 100;
        const rows = await prisma.execution.findMany({
            orderBy: { createdAt: "desc" },
            take: Math.min(Math.max(1, limit), 500)
        });
        res.json({ ok: true, executions: rows });
    } catch (e) {
        bad(res, e);
    }
}

// GET /api/executions/:id
export async function getExec(req: Request, res: Response) {
    try {
        const id = req.params.id;
        const exec = await prisma.execution.findUnique({
            where: { id },
            include: { opportunity: true },
        });
        if (!exec) return res.status(404).json({ ok: false, error: "execution not found" });
        res.json({ ok: true, execution: exec });
    } catch (e) {
        bad(res, e);
    }
}

// GET /api/executions/:id/events
export async function listExecEvents(req: Request, res: Response) {
    try {
        const id = req.params.id;
        const events = await prisma.executionEvent.findMany({
            where: { executionId: id },
            orderBy: { at: "asc" },
        });
        res.json({ ok: true, events });
    } catch (e) {
        bad(res, e);
    }
}

/** CSV helpers (duplicated small helpers for controller cohesion) */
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

/**
 * GET /api/executions/export.csv
 * Query params:
 *   - status=PENDING|SIMULATING|SENT|CONFIRMED|REVERTED|FAILED|DROPPED (optional, comma-separated)
 *   - since=ISO8601
 *   - until=ISO8601
 *   - limit=number (default 5000, max 20000)
 */
export async function exportExecsCsv(req: Request, res: Response) {
    try {
        const { status, since, until, limit } = req.query as Record<string, string | undefined>;

        const where: any = {};
        if (status) {
            const list = status.split(",").map(s => s.trim()).filter(Boolean);
            if (list.length) where.status = { in: list as any };
        }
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

        const rows = await prisma.execution.findMany({
            where,
            orderBy: { createdAt: "desc" },
            take,
            include: { opportunity: true }
        });

        const headers = [
            "id", "createdAt", "startedAt", "finishedAt", "status", "lender",
            "opportunityId", "oppRouteHash", "oppBlockNumber", "oppRiskLevel", "oppNetProfitUsd",
            "txHash", "blockNumber", "gasUsed", "gasPriceWei",
            "relayKind", "relayEndpoint", "fallbackReason", "fillLatencyMs",
            "pnlWei", "pnlUsd",
            "message", "errorCode"
        ];

        const data = rows.map(r => {
            const laneFallback =
                (r as any)?.fallbackReason ??
                ((r as any)?.routeJson?.laneFallbackReason ?? null);
            const latency =
                (r as any)?.fillLatencyMs ??
                ((r as any)?.routeJson?.timings?.fillLatencyMs ?? null);

            return [
                r.id,
                r.createdAt.toISOString(),
                r.startedAt.toISOString(),
                r.finishedAt ? r.finishedAt.toISOString() : "",
                r.status,
                r.lender,
                r.opportunityId,
                r.opportunity?.routeHash ?? "",
                r.opportunity?.blockNumber ?? "",
                r.opportunity?.riskLevel ?? "",
                r.opportunity?.netProfitUsd?.toString() ?? "",
                r.txHash ?? "",
                r.blockNumber ?? "",
                (r as any).gasUsed?.toString?.() ?? (r as any).gasUsed ?? "",
                (r as any).gasPriceWei?.toString?.() ?? (r as any).gasPriceWei ?? "",
                r.relayKind ?? "",
                r.relayEndpoint ?? "",
                laneFallback ?? "",
                latency ?? "",
                (r as any).pnlWei?.toString?.() ?? (r as any).pnlWei ?? "",
                r.pnlUsd?.toString() ?? "",
                r.message ?? "",
                r.errorCode ?? ""
            ];
        });

        const csv = toCsv(headers, data);
        res.setHeader("Content-Type", "text/csv; charset=utf-8");
        res.setHeader("Content-Disposition", `attachment; filename="${filename("executions")}"`);
        res.status(200).send(csv);
    } catch (e) {
        bad(res, e);
    }
}
