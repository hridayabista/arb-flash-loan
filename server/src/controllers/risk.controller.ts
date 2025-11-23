import { Request, Response } from "express";
import { prisma } from "../lib/prisma";

export async function list(_req: Request, res: Response) {
  const rows = await prisma.riskConfig.findMany({ orderBy: { createdAt: "desc" as any } });
  res.json({ ok: true, items: rows });
}
export async function create(req: Request, res: Response) {
  const weights = req.body?.weights || {};
  const row = await prisma.riskConfig.create({ data: { weights, active: true } });
  await prisma.riskConfig.updateMany({ where: { id: { not: row.id } }, data: { active: false } });
  res.json({ ok: true, item: row });
}
