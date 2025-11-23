import { Router, Request, Response } from "express";

// Controllers (named or default exports are both supported)
import * as tokens from "../controllers/tokens.controller";
import { runDiscovery } from "../controllers/discovery.controller";
// Settings controller exists in your repo; we support multiple export name styles
import * as settings from "../controllers/settings.controller";
import { postScan, listOpps, exportOppsCsv } from "../controllers/opportunities.controller";
import * as policy from "../controllers/policy.controller";
import * as exec from "../controllers/executions.controller";
import * as walletCtl from "../controllers/wallet.controller";
import { requireRole } from "../middleware/auth";
import * as breakers from "../controllers/breakers.controller";
import * as analytics from "../controllers/analytics.controller";

import sse from "../stream/sse";

const router = Router();

/** Pick the first available function name from a controller; else return a 501 stub */
function pickHandler(ctrl: any, names: string[], label: string) {
  for (const n of names) {
    if (typeof ctrl?.[n] === "function") return ctrl[n] as any;
  }
  return (_req: Request, res: Response) =>
    res.status(501).json({ ok: false, error: `Missing handler for ${label} (${names.join(" | ")})` });
}

// ───────────────────────────────────────────────────────────
// Health
// ───────────────────────────────────────────────────────────
router.get("/health", (_req, res) => res.json({ ok: true }));      // plain
router.get("/api/health", (_req, res) => res.json({ ok: true }));  // API prefix

// ───────────────────────────────────────────────────────────
// Discovery
// ───────────────────────────────────────────────────────────
// POST /api/discovery/run  (body: { aaveTokens?: string[]; balancerTokens?: string[] })
router.post("/api/discovery/run", runDiscovery);

// ───────────────────────────────────────────────────────────
// Tokens
// ───────────────────────────────────────────────────────────
const listTokens = pickHandler(tokens, ["listTokens", "list"], "tokens.list");
const addToken = pickHandler(tokens, ["addToken", "add"], "tokens.add");
const quoteable = pickHandler(tokens, ["quoteable"], "tokens.quoteable");
const autodiscover = pickHandler(tokens, ["autodiscover"], "tokens.autodiscover");
const getToken = pickHandler(tokens, ["getToken", "inspect"], "tokens.inspect");
const patchToken = pickHandler(tokens, ["patchToken", "patch"], "tokens.patch");
const getTokenPrice = pickHandler(tokens, ["getTokenPrice", "price"], "tokens.price");
const getSnapshots = pickHandler(tokens, ["getPriceSnapshots", "priceSnapshots"], "tokens.priceSnapshots");
const getLiquidity = pickHandler(tokens, ["getTokenLiquidity", "liquidity"], "tokens.liquidity");

// Catalog
router.get("/api/tokens", listTokens);                 // GET  /api/tokens
router.post("/api/tokens", addToken);                   // POST /api/tokens (manual add)
router.get("/api/tokens/quoteable", quoteable);        // GET  /api/tokens/quoteable
router.post("/api/tokens/auto/discover", autodiscover); // POST /api/tokens/auto/discover

// Token detail & policy
router.get("/api/tokens/:address", getToken);             // GET  /api/tokens/:address
router.patch("/api/tokens/:address", requireRole("operator"), patchToken);           // PATCH /api/tokens/:address

// Pricing (NOTE: these are GET routes)
router.get("/api/tokens/:address/price", getTokenPrice);          // GET  /api/tokens/:address/price
router.get("/api/tokens/:address/price/snapshots", getSnapshots); // GET  /api/tokens/:address/price/snapshots
router.get("/api/tokens/:address/liquidity", getLiquidity);       // GET  /api/tokens/:address/liquidity

// ───────────────────────────────────────────────────────────
// Settings (wire to your existing settings controller)
// ───────────────────────────────────────────────────────────
const getSettings = pickHandler(settings as any, ["getSettings", "get", "list", "read", "index", "show"], "settings.get");
const patchSettings = pickHandler(settings as any, ["patchSettings", "patch", "update", "upsert"], "settings.patch");
const runtimeInfo = pickHandler(settings as any, ["runtime", "status"], "settings.runtime"); // optional

router.get("/api/settings", getSettings);     // GET  /api/settings
router.patch("/api/settings", requireRole("operator"), patchSettings);  // PATCH /api/settings
router.get("/api/settings/runtime", runtimeInfo); // GET /api/settings/runtime (if implemented)


// ───────────────────────────────────────────────────────────
// Scanner / Opportunities
// ───────────────────────────────────────────────────────────
router.post("/api/opps/scan", requireRole("operator"), postScan);
router.get("/api/opps", listOpps);

// Friendly aliases some clients expect
router.post("/api/opportunities/scan", postScan);
router.get("/api/opportunities", listOpps);
router.get("/api/analytics/kpis", analytics.kpis);

// CSV exports (NEW)
router.get("/api/opps/export.csv", exportOppsCsv);
router.get("/api/opportunities/export.csv", exportOppsCsv); // alias

// ───────────────────────────────────────────────────────────
// Policy (new)
// ───────────────────────────────────────────────────────────
router.get("/api/policy", policy.getPolicy);
router.patch("/api/policy", policy.updatePolicy);


// ───────────────────────────────────────────────────────────
// Execution / Pipeline
// ───────────────────────────────────────────────────────────
router.post("/api/exec/:oppId", exec.postExec);     // path-style: /api/exec/:oppId
router.post("/api/execute", exec.postExecute);      // body-style: { id }
router.get("/api/executions", exec.listExecs);
router.get("/api/executions/:id", exec.getExec);
router.get("/api/executions/:id/events", exec.listExecEvents);
router.get("/api/executions/export.csv", exec.exportExecsCsv); // NEW

// ───────────────────────────────────────────────────────────
// Wallet Connectivity
// ───────────────────────────────────────────────────────────
router.get("/api/wallet/balances", walletCtl.getBalances);
router.get("/api/breakers/status", breakers.status);
router.post("/api/breakers/ack", requireRole("operator"), breakers.ack);


// ───────────────────────────────────────────────────────────
// Default export
// ───────────────────────────────────────────────────────────
router.get("/sse", sse.handler);

export default router;
