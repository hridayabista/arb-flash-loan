import { prisma } from "../lib/prisma";
import { env } from "../config/env";
import { inc, setGauge } from "../metrics";

export async function onExecFailure(kind: string) {
  // bump generic breaker counter; a per-kind breakdown would require labels
  inc("breaker_fail_total", 1);

  const s = await prisma.setting.findFirst({ where: { chainId: env.CHAIN_ID } });
  const maxFails = Number(s?.maxConsecFails ?? 3);

  const bs = await prisma.breakerState.upsert({
    where: { chainId: env.CHAIN_ID },
    update: { failCount: { increment: 1 } },
    create: { chainId: env.CHAIN_ID, failCount: 1 },
  });

  // update a gauge so dashboards can show current streak
  setGauge("breaker_fail_count", (bs.failCount ?? 0) + 1);

  if (bs.failCount + 1 >= maxFails && !s?.paused) {
    await prisma.setting.updateMany({ where: { chainId: env.CHAIN_ID }, data: { paused: true } });
    await prisma.breakerState.update({ where: { chainId: env.CHAIN_ID }, data: { pausedByBreaker: true } });
    // reflect pause state in metrics
    inc("breaker_auto_paused_total", 1);
    setGauge("system_paused", 1);
  }
}

export async function ackBreakers() {
  await prisma.breakerState.update({
    where: { chainId: env.CHAIN_ID },
    data: { failCount: 0, pausedByBreaker: false, lastAckAt: new Date() },
  }).catch(() => { });
  await prisma.setting.updateMany({ where: { chainId: env.CHAIN_ID }, data: { paused: false } });

  // reset gauges after ack
  setGauge("breaker_fail_count", 0);
  setGauge("system_paused", 0);
}

export async function getBreakerState() {
  return await prisma.breakerState.findUnique({ where: { chainId: env.CHAIN_ID } });
}
