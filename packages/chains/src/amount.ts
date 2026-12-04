/**
 * Token amounts are always handled as bigint base units (e.g. 1 USDT on Tron = 1_000_000n).
 * Floating-point numbers are never used for money.
 */

const DECIMAL_PATTERN = /^(\d+)(?:\.(\d+))?$/;

function assertDecimals(decimals: number): void {
  if (!Number.isInteger(decimals) || decimals < 0 || decimals > 36) {
    throw new RangeError(`Invalid decimals: ${String(decimals)}`);
  }
}

/**
 * Converts a user-entered decimal string ("12.5") to base units.
 * Rejects anything that is not a plain non-negative decimal number, and rejects more
 * fractional digits than the token supports rather than silently rounding.
 */
export function parseAmount(value: string, decimals: number): bigint {
  assertDecimals(decimals);
  const match = DECIMAL_PATTERN.exec(value);
  if (!match) {
    throw new SyntaxError(`Invalid amount: "${value}"`);
  }
  const whole = match[1] ?? '0';
  const fraction = match[2] ?? '';
  if (fraction.length > decimals) {
    throw new RangeError(`Too many decimal places: "${value}" (maximum ${String(decimals)})`);
  }
  return BigInt(whole + fraction.padEnd(decimals, '0'));
}

/** Converts base units to a decimal string with trailing zeros removed ("12.5"). */
export function formatAmount(baseUnits: bigint, decimals: number): string {
  assertDecimals(decimals);
  if (baseUnits < 0n) {
    throw new RangeError('Amounts cannot be negative');
  }
  const digits = baseUnits.toString().padStart(decimals + 1, '0');
  const whole = digits.slice(0, digits.length - decimals);
  const fraction = digits.slice(digits.length - decimals).replace(/0+$/, '');
  return fraction.length > 0 ? `${whole}.${fraction}` : whole;
}
