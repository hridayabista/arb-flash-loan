import { Request, Response } from "express";
import { getKPIs } from "../services/kpi.service";
export async function kpis(_req: Request, res: Response) {
  const k = await getKPIs();
  res.json({ ok: true, kpis: k });
}
