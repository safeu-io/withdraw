import { utf8ToBytes } from '@noble/hashes/utils.js';
import { hex } from '@scure/base';

/** A `0x`-prefixed lowercase hex string. */
export type Hex = `0x${string}`;

export function toHex(bytes: Uint8Array): Hex {
  return `0x${hex.encode(bytes)}`;
}

/** Decodes hex with or without the `0x` prefix. Throws on anything that is not hex. */
export function fromHex(value: string): Uint8Array {
  const body = value.startsWith('0x') || value.startsWith('0X') ? value.slice(2) : value;
  return hex.decode(body.toLowerCase());
}

export function concatBytes(...parts: readonly Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0));
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.length;
  }
  return out;
}

export function equalBytes(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= (a[i] ?? 0) ^ (b[i] ?? 0);
  return diff === 0;
}

const MAX_UINT256 = (1n << 256n) - 1n;
const MAX_UINT64 = (1n << 64n) - 1n;

/** A non-negative integer as a 32-byte big-endian word (the EVM's `uint256`). */
export function uint256(value: bigint): Uint8Array {
  if (value < 0n || value > MAX_UINT256) throw new RangeError('Value does not fit in 256 bits');
  const out = new Uint8Array(32);
  let rest = value;
  for (let i = 31; i >= 0 && rest > 0n; i--) {
    out[i] = Number(rest & 0xffn);
    rest >>= 8n;
  }
  return out;
}

/** An unsigned 64-bit integer, little-endian (Solana's `u64`). */
export function u64le(value: bigint): Uint8Array {
  if (value < 0n || value > MAX_UINT64) throw new RangeError('Value does not fit in 64 bits');
  const out = new Uint8Array(8);
  new DataView(out.buffer).setBigUint64(0, value, true);
  return out;
}

/** A signed 64-bit integer, little-endian (Solana's `i64`, used for times). */
export function i64le(value: bigint): Uint8Array {
  if (value < -(1n << 63n) || value >= 1n << 63n)
    throw new RangeError('Value does not fit in 64 bits');
  const out = new Uint8Array(8);
  new DataView(out.buffer).setBigInt64(0, value, true);
  return out;
}

/** An unsigned 32-bit integer, little-endian (Borsh's length prefix). */
export function u32le(value: number): Uint8Array {
  if (!Number.isInteger(value) || value < 0 || value > 0xffffffff) {
    throw new RangeError('Value does not fit in 32 bits');
  }
  const out = new Uint8Array(4);
  new DataView(out.buffer).setUint32(0, value, true);
  return out;
}

export function utf8(text: string): Uint8Array {
  return utf8ToBytes(text);
}
