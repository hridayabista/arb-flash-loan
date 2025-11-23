import { Request, Response } from "express";
import { ackBreakers, getBreakerState } from "../services/breaker.service";

export async function status(_req: Request, res: Response) {
  const bs = await getBreakerState();
  res.json({ ok: true, breaker: bs });
}
export async function ack(_req: Request, res: Response) {
  await ackBreakers();
  res.json({ ok: true });
}
