import { prisma } from "../lib/prisma";
export async function getKPIs() {
  const since = new Date(Date.now() - 24*3600*1000);
  const total = await prisma.execution.count({ where: { createdAt: { gte: since } } });
  const success = await prisma.execution.count({ where: { createdAt: { gte: since }, status: "CONFIRMED" as any } });
  return { total, success, successRate: total? (success/total) : 0 };
}
