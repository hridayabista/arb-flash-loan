// server/src/stream/sse.ts
import { Request, Response } from "express";

type Client = Response;

const channels: Record<string, Set<Client>> = {
    opportunity: new Set<Client>(), // live scanner feed
};

const execSubs = new Map<string, Set<Client>>(); // key: executionId

function writeSSE(res: Response, event: string, data: any) {
    res.write(`event: ${event}\n`);
    res.write(`data: ${JSON.stringify(data)}\n\n`);
}

export function broadcast(channel: "opportunity", payload: any) {
    const clients = channels[channel];
    if (!clients) return;
    for (const c of clients) {
        writeSSE(c, channel, payload);
    }
}

/**
 * Push execution-scoped SSE payloads.
 * Accepts either:
 *   - pushExec(execId, payload)
 *   - pushExec(execId, event, payload)
 * We normalize to event="execution" if not provided.
 */
export function pushExec(execId: string, arg2: any, arg3?: any) {
    const set = execSubs.get(execId);
    if (!set) return;

    let event = "execution";
    let payload: any;
    if (typeof arg2 === "string") {
        event = arg2 || "execution";
        payload = arg3;
    } else {
        payload = arg2;
    }

    for (const c of set) {
        writeSSE(c, event, payload);
    }
}

export function handler(req: Request, res: Response) {
    res.setHeader("Content-Type", "text/event-stream");
    res.setHeader("Cache-Control", "no-cache");
    res.setHeader("Connection", "keep-alive");
    res.flushHeaders?.();

    const channel = String(req.query.channel || "");
    const execId = String(req.query.execId || "");

    if (channel === "opportunity") {
        const set = channels.opportunity;
        set.add(res);
        req.on("close", () => set.delete(res));
        res.write(": connected\n\n");
        return;
    }

    if (execId && execId !== "undefined" && execId !== "null") {
        let set = execSubs.get(execId);
        if (!set) {
            set = new Set<Client>();
            execSubs.set(execId, set);
        }
        set.add(res);
        req.on("close", () => {
            const s = execSubs.get(execId);
            s?.delete(res);
            if (s && s.size === 0) execSubs.delete(execId);
        });
        res.write(": connected\n\n");
        return;
    }

    res.status(400).end("Missing channel or execId");
}

export default { broadcast, pushExec, handler };
