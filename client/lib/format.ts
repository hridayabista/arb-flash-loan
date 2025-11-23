// client/lib/format.ts

export function formatUsd(n?: number, opts: Intl.NumberFormatOptions = {}) {
  if (n === undefined || n === null || isNaN(n)) n = 0;
  return new Intl.NumberFormat('en-US', {
    style: 'currency',
    currency: 'USD',
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
    ...opts,
  }).format(n);
}

export function shortAddr(a?: string) {
  if (!a) return '—';
  if (a.length <= 10) return a;
  return a.slice(0, 6) + '…' + a.slice(-4);
}

/**
 * Format a raw integer string (wei-like) into a human string using `decimals`.
 * - No BigInt: works with ES2019 targets.
 * - Truncates to `max` fractional digits (no rounding).
 * - Strips trailing zeros in the fractional part.
 */
export function formatToken(raw: string, decimals: number, max = 6) {
  if (typeof raw !== 'string' || raw.trim() === '') return '0';
  const neg = raw.startsWith('-');
  let s = neg ? raw.slice(1) : raw;

  // keep only digits
  s = s.replace(/\D+/g, '');
  if (s.length === 0) return '0';

  // no decimals → just strip leading zeros (but keep one)
  if (!decimals || decimals <= 0) {
    const whole = s.replace(/^0+(?=\d)/, '') || '0';
    return (neg ? '-' : '') + whole;
  }

  // if length <= decimals → value is < 1
  if (s.length <= decimals) {
    const fracRaw = s.padStart(decimals, '0'); // exactly `decimals` digits
    let frac = fracRaw.slice(0, Math.min(max, fracRaw.length));
    frac = frac.replace(/0+$/, ''); // trim trailing zeros
    return (neg ? '-' : '') + '0' + (frac ? '.' + frac : '');
  }

  // split into whole and fractional parts
  const idx = s.length - decimals;
  let whole = s.slice(0, idx).replace(/^0+(?=\d)/, '') || '0';
  const fracRaw = s.slice(idx);
  let frac = fracRaw.slice(0, Math.min(max, fracRaw.length)).replace(/0+$/, '');

  return (neg ? '-' : '') + whole + (frac ? '.' + frac : '');
}
