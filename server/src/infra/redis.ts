import Redis from "ioredis";
const url = process.env.REDIS_URL || "";
export const redis = url ? new Redis(url) : null;

export async function singleFlightRun<T>(key: string, ttlMs: number, run: () => Promise<T>): Promise<{result?: T, skipped?: boolean}> {
  if (!redis) return { result: await run() };
  const ok = await (redis as any).set(key, "1", "PX", ttlMs, "NX");
  if (!ok) return { skipped: true };
  try { return { result: await run() }; } finally { try { await (redis as any).del(key); } catch {} }
}
