/**
 * Address formats of the three network families.
 *
 * - EVM (Ethereum, BNB Chain, Base, Arbitrum): 20 bytes, written as `0x` + 40 hex characters with
 *   a mixed-case checksum (EIP-55).
 * - Tron: the same 20 bytes with the prefix byte 0x41, written in base58 with a checksum ("T…").
 * - Solana: 32 bytes written in base58.
 */
import { keccak_256 } from '@noble/hashes/sha3.js';
import { sha256 } from '@noble/hashes/sha2.js';
import { base58, createBase58check } from '@scure/base';
import { concatBytes, fromHex, toHex, utf8 } from './bytes.js';
import type { Hex } from './bytes.js';

const base58check = createBase58check(sha256);
const TRON_PREFIX = 0x41;

// ----- EVM -----

/** The 20 address bytes as a checksummed `0x…` string (EIP-55). */
export function evmAddress(bytes: Uint8Array): Hex {
  if (bytes.length !== 20) throw new Error('An EVM address is 20 bytes');
  const lower = toHex(bytes).slice(2);
  const hash = toHex(keccak_256(utf8(lower))).slice(2);
  let out = '0x';
  for (let i = 0; i < lower.length; i++) {
    const character = lower.charAt(i);
    out += parseInt(hash.charAt(i), 16) >= 8 ? character.toUpperCase() : character;
  }
  return out as Hex;
}

/**
 * Parses an EVM address. All-lowercase and all-uppercase forms are accepted; a mixed-case form
 * must carry a correct checksum, which catches mistyped characters.
 */
export function parseEvmAddress(value: string): Uint8Array {
  if (!/^0x[0-9a-fA-F]{40}$/.test(value)) throw new Error(`Not an EVM address: ${value}`);
  const bytes = fromHex(value);
  const body = value.slice(2);
  const mixedCase = body !== body.toLowerCase() && body !== body.toUpperCase();
  if (mixedCase && evmAddress(bytes) !== value) {
    throw new Error(`EVM address has a wrong checksum: ${value}`);
  }
  return bytes;
}

export function isEvmAddress(value: string): boolean {
  try {
    parseEvmAddress(value);
    return true;
  } catch {
    return false;
  }
}

// ----- Tron -----

/** The 20 address bytes as a Tron base58 address ("T…"). */
export function tronAddress(bytes: Uint8Array): string {
  if (bytes.length !== 20) throw new Error('A Tron address is 20 bytes plus its prefix');
  return base58check.encode(concatBytes(new Uint8Array([TRON_PREFIX]), bytes));
}

/** Parses a Tron base58 address into its 20 address bytes. The built-in checksum is verified. */
export function parseTronAddress(value: string): Uint8Array {
  let decoded: Uint8Array;
  try {
    decoded = base58check.decode(value);
  } catch {
    throw new Error(`Not a Tron address: ${value}`);
  }
  if (decoded.length !== 21 || decoded[0] !== TRON_PREFIX) {
    throw new Error(`Not a Tron address: ${value}`);
  }
  return decoded.subarray(1);
}

export function isTronAddress(value: string): boolean {
  try {
    parseTronAddress(value);
    return true;
  } catch {
    return false;
  }
}

// ----- Solana -----

/** The 32 address bytes as a Solana base58 address. */
export function solanaAddress(bytes: Uint8Array): string {
  if (bytes.length !== 32) throw new Error('A Solana address is 32 bytes');
  return base58.encode(bytes);
}

/** Parses a Solana base58 address into its 32 bytes. */
export function parseSolanaAddress(value: string): Uint8Array {
  let decoded: Uint8Array;
  try {
    decoded = base58.decode(value);
  } catch {
    throw new Error(`Not a Solana address: ${value}`);
  }
  if (decoded.length !== 32) throw new Error(`Not a Solana address: ${value}`);
  return decoded;
}

export function isSolanaAddress(value: string): boolean {
  try {
    parseSolanaAddress(value);
    return true;
  } catch {
    return false;
  }
}
