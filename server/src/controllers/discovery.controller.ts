import { Request, Response } from "express";
import { runDiscoveryFull } from "../services/discovery.service";
import { recomputeRollingVolumes } from "../services/telemetry.service";

export async function runDiscovery(req: Request, res: Response) {
    try {
        const aaveTokens: string[] = Array.isArray(req.body?.aaveTokens) ? req.body.aaveTokens : [];
        const balancerTokens: string[] = Array.isArray(req.body?.balancerTokens) ? req.body.balancerTokens : [];

        const r = await runDiscoveryFull({ aaveTokens, balancerTokens });

        // Avoid TS2783 ('ok' specified more than once) by using Object.assign
        const body = Object.assign({}, r, { ok: true });

        // optional: compute rolling volumes after discovery
        await recomputeRollingVolumes().catch(() => { });

        res.json(body);
    } catch (e: any) {
        res.status(500).json({ ok: false, error: e?.message || "discovery failed" });
    }
}
