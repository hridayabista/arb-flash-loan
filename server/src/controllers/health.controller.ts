import { Request, Response } from "express";
import { env } from "../config/env";

export function health(_req: Request, res: Response) {
    res.json({
        ok: true,
        chainId: env.CHAIN_ID,
        network: "arbitrum",
        time: new Date().toISOString(),
    });
}
