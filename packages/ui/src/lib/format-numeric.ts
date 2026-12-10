/**
 * Display-layer numeric formatting for aggregate query results.
 *
 * DuckDB float arithmetic can produce IEEE-754 noise tails
 * (e.g. SUM(amount) = 409.95000000000005 instead of 409.95).
 * This formatter strips that noise at the display boundary without
 * mutating the underlying value.
 *
 * Strategy: round to 15 significant digits via `toPrecision`, then parse
 * back so JavaScript drops trailing zeros (`409.950000000000` → 409.95).
 * A double carries 15–17 significant digits, and binary-float noise only
 * ever sits in the 16th–17th, so every decimal written with up to 15
 * significant digits (`0.123456789012345`, `1.23456789e-7`) shows exactly.
 *
 * Rules:
 * - Integers: returned as-is (no decimal point introduced).
 * - Already-clean decimals: unchanged (e.g. "409.95" stays "409.95").
 * - Non-finite (Infinity, -Infinity, NaN): returned as String(n).
 */
export function formatNumeric(n: number): string {
  if (!isFinite(n)) return String(n);
  // Integers are already exact — skip toPrecision so that values like
  // COUNT(*) = 12345678901 are never rounded to 12345678900.
  if (Number.isInteger(n)) return String(n);
  // toPrecision can return exponent strings ("1.23456789000000e-7");
  // parseFloat normalises them back to the shortest representation.
  return String(parseFloat(n.toPrecision(15)));
}
