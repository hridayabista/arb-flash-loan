// server/src/controllers/policy.controller.ts
import { Request, Response } from "express";
import { getPolicySnapshot, patchPolicy } from "../services/policy.service";
import { Prisma } from "@prisma/client";

/** JSON replacer that safely serializes BigInt, Prisma Decimal, Map, Set */
function jsonReplacer(_key: string, value: any) {
    if (typeof value === "bigint") return value.toString();
    // Prisma Decimal guards (covers most Decimal shapes)
    try {
        if (Prisma?.Decimal) {
            // instanceof is the cleanest when it works
            if (value instanceof (Prisma as any).Decimal) return value.toString();
            // fallback: many Prisma Decimal objects stringify cleanly
            if (
                value &&
                typeof value === "object" &&
                typeof (value as any).toString === "function" &&
                // a light heuristic to avoid converting plain objects
                Object.prototype.toString.call(value) === "[object Object]" &&
                // Decimal has toString returning a number-like string
                /^-?\d+(\.\d+)?$/.test((value as any).toString?.())
            ) {
                return value.toString();
            }
        }
    } catch {
        // ignore and fall through
    }
    if (value instanceof Map) return Object.fromEntries(value);
    if (value instanceof Set) return Array.from(value);
    return value;
}

/** Send JSON using the safe replacer so BigInt/Decimal don't crash res.json() */
function safeJson(res: Response, payload: any, status = 200) {
    res.status(status);
    res.setHeader("Content-Type", "application/json");
    res.send(JSON.stringify(payload, jsonReplacer));
}

function bad(res: Response, e: any) {
    const msg = e?.message || "internal error";
    const code = typeof e?.status === "number" ? e.status : 500;
    safeJson(res, { ok: false, error: msg }, code);
}

export async function getPolicy(_req: Request, res: Response) {
    try {
        const snap = await getPolicySnapshot();
        // NOTE: snap includes `raw: setting` which can contain BigInt/Decimal.
        return safeJson(res, { ok: true, policy: snap });
    } catch (e) {
        return bad(res, e);
    }
}

export async function updatePolicy(req: Request, res: Response) {
    try {
        const body = req.body ?? {};
        const snap = await patchPolicy(body);
        return safeJson(res, { ok: true, policy: snap });
    } catch (e) {
        return bad(res, e); 
    }
}
