import { describe, expect, it } from 'vitest';
import { formatAmount, parseAmount } from '../src/index.js';

describe('parseAmount', () => {
  it('converts decimal strings to base units', () => {
    expect(parseAmount('1', 6)).toBe(1_000_000n);
    expect(parseAmount('12.5', 6)).toBe(12_500_000n);
    expect(parseAmount('0.000001', 6)).toBe(1n);
    expect(parseAmount('0', 6)).toBe(0n);
    expect(parseAmount('1', 18)).toBe(10n ** 18n);
    expect(parseAmount('7', 0)).toBe(7n);
  });

  it('handles amounts beyond the safe integer range exactly', () => {
    expect(parseAmount('123456789012345678901234567890.123456', 6)).toBe(
      123456789012345678901234567890123456n,
    );
  });

  it('rejects more decimal places than the token has instead of rounding', () => {
    expect(() => parseAmount('1.0000001', 6)).toThrow(RangeError);
    expect(() => parseAmount('1.5', 0)).toThrow(RangeError);
  });

  it.each(['', ' ', '-1', '+1', '1e6', '1,5', '.5', '5.', '1.2.3', '0x10', 'abc', ' 1', '1 '])(
    'rejects malformed input %j',
    (input) => {
      expect(() => parseAmount(input, 6)).toThrow(SyntaxError);
    },
  );

  it('rejects invalid decimals', () => {
    expect(() => parseAmount('1', -1)).toThrow(RangeError);
    expect(() => parseAmount('1', 1.5)).toThrow(RangeError);
    expect(() => parseAmount('1', 37)).toThrow(RangeError);
  });
});

describe('formatAmount', () => {
  it('converts base units to decimal strings without trailing zeros', () => {
    expect(formatAmount(1_000_000n, 6)).toBe('1');
    expect(formatAmount(12_500_000n, 6)).toBe('12.5');
    expect(formatAmount(1n, 6)).toBe('0.000001');
    expect(formatAmount(0n, 6)).toBe('0');
    expect(formatAmount(10n ** 18n, 18)).toBe('1');
    expect(formatAmount(7n, 0)).toBe('7');
  });

  it('rejects negative amounts', () => {
    expect(() => formatAmount(-1n, 6)).toThrow(RangeError);
  });

  it('round-trips with parseAmount', () => {
    for (const value of ['0', '1', '0.1', '25', '999999.999999', '1234567890.000001']) {
      expect(formatAmount(parseAmount(value, 6), 6)).toBe(value);
    }
  });
});
