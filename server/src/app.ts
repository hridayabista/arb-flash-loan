import express from "express";
import { env } from "./config/env";

const app = express();
app.use(express.json());
import { renderProm, setGauge } from "./metrics";

// Expose Prometheus metrics
app.get("/metrics", (_req, res) => res.type("text/plain").send(renderProm()));

// ── optional morgan (dev logger) ─────────────────────────
try {
    if (!env.QUIET) {
        // eslint-disable-next-line @typescript-eslint/no-var-requires
        const morgan = require("morgan");
        app.use(morgan("dev"));
    }
} catch {
    // morgan not installed; ignore
}

// Reflect pause state on boot (best-effort)
try {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const { prisma } = require("./lib/prisma");
    (async () => {
        const s = await prisma.setting.findFirst({ where: { chainId: env.CHAIN_ID } }).catch(() => null);
        if (s) setGauge("system_paused", s.paused ? 1 : 0);
    })();
} catch { /* ignore */ }

// ── CORS: use require() to avoid ESM/CJS interop pitfalls ─
try {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const corsRequire = require("cors");
    const cors: (opts?: any) => import("express").RequestHandler =
        corsRequire.default ?? corsRequire;

    // Accept a single origin string, CSV of origins, or "*"
    const originEnv = env.CORS_ORIGIN;
    const origin =
        originEnv === "*"
            ? "*"
            : originEnv.includes(",")
                ? originEnv.split(",").map((o) => o.trim()).filter(Boolean)
                : originEnv;

    app.use(
        cors({
            origin,
            credentials: true,
        })
    );
} catch {
    // cors not installed; proceed without it
}

// ── Routes: tolerate either default export or module.exports ─
(() => {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const mod = require("./routes/index");
    const routes = (mod?.default ?? mod) as unknown;

    const isFn =
        typeof routes === "function" ||
        (typeof routes === "object" &&
            routes !== null &&
            typeof (routes as any).use === "function" &&
            typeof (routes as any).get === "function");

    if (!isFn) {
        // eslint-disable-next-line no-console
        if (!env.QUIET) {
            console.error(
                "[routes] Invalid export from ./routes/index. Expected an Express Router. Received:",
                typeof routes
            );
        }
        throw new TypeError("router export is not an Express middleware/router");
    }

    app.use(routes as any);
})();

export default app;
