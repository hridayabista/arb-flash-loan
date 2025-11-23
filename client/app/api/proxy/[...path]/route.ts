// client/app/api/proxy/[...path]/route.ts
import { NextRequest, NextResponse } from "next/server";

/** Upstream (your backend) */
const UPSTREAM = (process.env.UPSTREAM_API_BASE || "http://localhost:4000").replace(/\/+$/, "");

/** Server-side tokens */
const TOKENS = {
    VIEWER: process.env.VIEWER_TOKEN || process.env.NEXT_PUBLIC_VIEWER_TOKEN || "",
    OPERATOR: process.env.OPERATOR_TOKEN || process.env.NEXT_PUBLIC_OPERATOR_TOKEN || "",
    ADMIN: process.env.ADMIN_TOKEN || process.env.NEXT_PUBLIC_ADMIN_TOKEN || "",
};

/** Pick role by path & method */
function pickRole(pathname: string, method: string): "viewer" | "operator" | "admin" {
    const m = method.toUpperCase();
    if (m === "GET" || m === "HEAD") return "viewer";
    const p = pathname.toLowerCase();

    const needsOperator =
        p.includes("/settings") ||
        p.includes("/policy") ||
        p.includes("/opps/scan") ||
        p.includes("/opportunities/scan") ||
        p.includes("/exec/") ||
        p.endsWith("/execute") ||
        p.includes("/tokens/") ||
        p.endsWith("/breakers/ack");

    return needsOperator ? "operator" : "viewer";
}

/** Build upstream URL */
function buildUpstreamUrl(pathSegs: string[], search: string) {
    const pathname = "/" + pathSegs.map(s => encodeURIComponent(s)).join("/");
    return `${UPSTREAM}${pathname}${search || ""}`;
}

/** Resolve params for Next <=14 and >=15 (where params may be a Promise) */
type CtxOld = { params: { path: string[] } };
type CtxNew = { params: Promise<{ path: string[] }> };
async function getPath(ctx: CtxOld | CtxNew): Promise<string[]> {
    const p = (ctx as any).params;
    const resolved = typeof p?.then === "function" ? await p : p;
    return (resolved?.path ?? []) as string[];
}

/** Forward request, streaming response */
async function forward(req: NextRequest, pathSegs: string[]) {
    const target = buildUpstreamUrl(pathSegs, req.nextUrl.search);

    // Clone headers, nuke hop-by-hop
    const headers = new Headers(req.headers);
    headers.delete("host");
    headers.delete("content-length");

    // Inject Authorization if missing
    if (!headers.has("authorization")) {
        const role = pickRole("/" + pathSegs.join("/"), req.method);
        const token =
            role === "admin" ? TOKENS.ADMIN :
                role === "operator" ? TOKENS.OPERATOR :
                    TOKENS.VIEWER;
        if (token) headers.set("authorization", `Bearer ${token}`);
    }

    // Prepare body
    const method = req.method.toUpperCase();
    let body: BodyInit | undefined = undefined;
    let needDuplex = false;

    if (method !== "GET" && method !== "HEAD") {
        // Prefer streaming body
        body = (req as any).body as ReadableStream<Uint8Array> | null;

        if (body) {
            // Node/undici requires duplex when sending a stream
            needDuplex = true;
        } else {
            // If the stream is not available (already read), buffer it
            const clone = req.clone();
            const ab = await clone.arrayBuffer();
            if (ab.byteLength > 0) body = ab;
            // buffered body does NOT require duplex
        }
    }

    const init: RequestInit & { duplex?: "half" } = {
        method,
        headers,
        body,
        redirect: "manual",
    };
    if (needDuplex) init.duplex = "half";

    const resp = await fetch(target, init);

    // Pass-through response
    const outHeaders = new Headers(resp.headers);
    outHeaders.set("cache-control", "no-store");

    return new NextResponse(resp.body, {
        status: resp.status,
        statusText: resp.statusText,
        headers: outHeaders,
    });
}

/* ===================== HTTP methods ===================== */

export async function GET(req: NextRequest, ctx: CtxOld | CtxNew) { return forward(req, await getPath(ctx)); }
export async function POST(req: NextRequest, ctx: CtxOld | CtxNew) { return forward(req, await getPath(ctx)); }
export async function PUT(req: NextRequest, ctx: CtxOld | CtxNew) { return forward(req, await getPath(ctx)); }
export async function PATCH(req: NextRequest, ctx: CtxOld | CtxNew) { return forward(req, await getPath(ctx)); }
export async function DELETE(req: NextRequest, ctx: CtxOld | CtxNew) { return forward(req, await getPath(ctx)); }
export async function HEAD(req: NextRequest, ctx: CtxOld | CtxNew) { return forward(req, await getPath(ctx)); }

export async function OPTIONS() {
    return new NextResponse(null, {
        status: 204,
        headers: {
            "access-control-allow-origin": "*",
            "access-control-allow-methods": "GET,POST,PUT,PATCH,DELETE,OPTIONS,HEAD",
            "access-control-allow-headers": "*",
            "cache-control": "no-store",
        },
    });
}
