// Lightweight Prometheus metrics registry (no labels; simple counters & gauges).
let counters: Record<string, number> = Object.create(null);
let gauges: Record<string, number> = Object.create(null);

/** Increment a counter by `by` (default 1). */
export function inc(name: string, by = 1) {
  counters[name] = (counters[name] || 0) + by;
}

/** Set a gauge to an absolute value. */
export function setGauge(name: string, val: number) {
  gauges[name] = Number.isFinite(val) ? val : 0;
}

/** Convenience: set gauge if value is finite; otherwise keep old. */
export function setGaugeIfFinite(name: string, val: number | null | undefined) {
  if (typeof val === "number" && Number.isFinite(val)) gauges[name] = val;
}

/** Render in Prometheus text exposition format. */
export function renderProm(): string {
  let out = "";
  for (const [k, v] of Object.entries(counters)) out += `# TYPE ${k} counter\n${k} ${v}\n`;
  for (const [k, v] of Object.entries(gauges)) out += `# TYPE ${k} gauge\n${k} ${v}\n`;
  return out;
}

/** Suggested metric names used in codebase:
 *  breaker_fail_total
 *  breaker_auto_paused_total
 *  breaker_fail_count
 *  system_paused
 *  allowance_drift_detected_total
 *  oracle_divergence_last_bps
 *  oracle_divergence_soft_breach_total
 *  oracle_divergence_hard_breach_total
 *  pool_obs_cardinality_change_total
 *  reserve_delta_last_bps
 *  reserve_jump_soft_total
 *  reserve_jump_hard_total
 *  gas_spike_ratio
 *  revert_rate
 *  relay_fallback_total
 *  rpc_relay_errors_total
 *  lane_fill_latency_ms
 *  submissions_private_total
 *  submissions_public_total
 *  // (Balances – set in wallet controller)
 *  // wallet_balance_usd (per-token would require labels; keep as a rolled-up total)
 *  // treasury_balance_eth
 */
