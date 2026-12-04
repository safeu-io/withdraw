import { sha256 } from '@noble/hashes/sha2.js';
import { keccak_256 } from '@noble/hashes/sha3.js';
import { bytesToHex, utf8ToBytes } from '@noble/hashes/utils.js';
import { base58 } from '@scure/base';
import { describe, expect, it } from 'vitest';
import {
  CHAIN_IDS,
  explorerAddressUrl,
  explorerTxUrl,
  findToken,
  findTokenByAddress,
  getChain,
  getToken,
  isChainId,
  listChains,
  listChainsForSymbol,
  listTokens,
  listTokensOnChain,
} from '../src/index.js';

/** EIP-55 mixed-case checksum: catches any typo in an EVM address. */
function toEip55(address: string): string {
  const hex = address.slice(2).toLowerCase();
  const hash = bytesToHex(keccak_256(utf8ToBytes(hex)));
  let out = '0x';
  for (let i = 0; i < hex.length; i++) {
    const char = hex.charAt(i);
    out += parseInt(hash.charAt(i), 16) >= 8 ? char.toUpperCase() : char;
  }
  return out;
}

/** Tron addresses are base58check: 0x41 prefix + 20 bytes + 4-byte double-SHA256 checksum. */
function isValidTronAddress(address: string): boolean {
  const raw = base58.decode(address);
  if (raw.length !== 25 || raw[0] !== 0x41) return false;
  const checksum = sha256(sha256(raw.slice(0, 21))).slice(0, 4);
  return bytesToHex(checksum) === bytesToHex(raw.slice(21));
}

describe('chain registry', () => {
  it('contains exactly the v1 networks', () => {
    expect(listChains().map((c) => c.id)).toEqual([
      'tron',
      'ethereum',
      'bnb',
      'base',
      'arbitrum',
      'solana',
    ]);
  });

  it('is internally consistent', () => {
    for (const id of CHAIN_IDS) {
      const chain = getChain(id);
      expect(chain.id).toBe(id);
      expect(chain.evmChainId === null).toBe(chain.family !== 'evm');
      expect(chain.explorer.txUrlPrefix).toMatch(/^https:\/\//);
      expect(chain.explorer.addressUrlPrefix).toMatch(/^https:\/\//);
    }
  });

  it('uses the correct, unique EIP-155 chain ids', () => {
    expect(getChain('ethereum').evmChainId).toBe(1);
    expect(getChain('bnb').evmChainId).toBe(56);
    expect(getChain('base').evmChainId).toBe(8453);
    expect(getChain('arbitrum').evmChainId).toBe(42161);
    // Signed messages are bound to the EVM chain id, or to Tron's own value (0x2b6653dc).
    for (const chain of listChains()) {
      if (chain.family === 'evm') expect(chain.typedDataChainId).toBe(chain.evmChainId);
    }
    expect(getChain('tron').typedDataChainId).toBe(0x2b6653dc);
    expect(getChain('solana').typedDataChainId).toBeNull();
    const ids = listChains().flatMap((c) => (c.evmChainId === null ? [] : [c.evmChainId]));
    expect(new Set(ids).size).toBe(ids.length);
  });

  it('recognises chain ids', () => {
    expect(isChainId('tron')).toBe(true);
    expect(isChainId('polygon')).toBe(false);
    expect(isChainId('')).toBe(false);
  });

  it('builds explorer links', () => {
    expect(explorerTxUrl('ethereum', '0xabc')).toBe('https://etherscan.io/tx/0xabc');
    expect(explorerAddressUrl('solana', 'Abc123')).toBe('https://solscan.io/account/Abc123');
    expect(explorerTxUrl('tron', 'a/b?c')).toBe('https://tronscan.org/#/transaction/a%2Fb%3Fc');
  });
});

describe('token registry', () => {
  it('contains exactly the v1 network/stablecoin matrix', () => {
    expect(listTokens().map((t) => `${t.chainId}:${t.symbol}`)).toEqual([
      'tron:USDT',
      'ethereum:USDT',
      'ethereum:USDC',
      'bnb:USDT',
      'bnb:USDC',
      'base:USDC',
      'arbitrum:USDT',
      'arbitrum:USDC',
      'solana:USDT',
      'solana:USDC',
    ]);
  });

  it('has no duplicate addresses on a chain', () => {
    const keys = listTokens().map((t) => `${t.chainId}:${t.address.toLowerCase()}`);
    expect(new Set(keys).size).toBe(keys.length);
  });

  it('has valid checksummed EVM addresses', () => {
    const evmTokens = listTokens().filter((t) => getChain(t.chainId).family === 'evm');
    expect(evmTokens).toHaveLength(7);
    for (const t of evmTokens) {
      expect(t.address).toMatch(/^0x[0-9a-fA-F]{40}$/);
      expect(toEip55(t.address), `${t.chainId}:${t.symbol}`).toBe(t.address);
    }
  });

  it('has valid Tron addresses', () => {
    const tronTokens = listTokensOnChain('tron');
    expect(tronTokens).toHaveLength(1);
    for (const t of tronTokens) {
      expect(isValidTronAddress(t.address), `${t.chainId}:${t.symbol}`).toBe(true);
    }
  });

  it('has valid Solana mint addresses', () => {
    const solanaTokens = listTokensOnChain('solana');
    expect(solanaTokens).toHaveLength(2);
    for (const t of solanaTokens) {
      expect(base58.decode(t.address), `${t.chainId}:${t.symbol}`).toHaveLength(32);
    }
  });

  it('uses 18 decimals on BNB Chain and 6 everywhere else', () => {
    for (const t of listTokens()) {
      expect(t.decimals, `${t.chainId}:${t.symbol}`).toBe(t.chainId === 'bnb' ? 18 : 6);
    }
  });

  it('applies the approved minimum receive amounts (decisions D34 and D77)', () => {
    // 50 of the stablecoin everywhere, 100 on Tron.
    for (const t of listTokens()) {
      const whole = t.chainId === 'tron' ? 100n : 50n;
      expect(t.minReceive, `${t.chainId}:${t.symbol}`).toBe(whole * 10n ** BigInt(t.decimals));
    }
    expect(getToken('ethereum', 'USDT').minReceive).toBe(50_000_000n);
    expect(getToken('tron', 'USDT').minReceive).toBe(100_000_000n);
    expect(getToken('bnb', 'USDT').minReceive).toBe(50n * 10n ** 18n);
    expect(getToken('solana', 'USDC').minReceive).toBe(50_000_000n);
  });

  it('looks tokens up by chain and symbol', () => {
    expect(getToken('tron', 'USDT').address).toBe('TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t');
    expect(findToken('tron', 'USDC')).toBeUndefined();
    expect(findToken('base', 'USDT')).toBeUndefined();
    expect(() => getToken('base', 'USDT')).toThrow('USDT is not supported on base');
  });

  it('lists the networks for each stablecoin', () => {
    expect(listChainsForSymbol('USDT')).toEqual(['tron', 'ethereum', 'bnb', 'arbitrum', 'solana']);
    expect(listChainsForSymbol('USDC')).toEqual(['ethereum', 'bnb', 'base', 'arbitrum', 'solana']);
  });

  it('looks tokens up by address', () => {
    const usdt = getToken('ethereum', 'USDT');
    expect(findTokenByAddress('ethereum', usdt.address)).toBe(usdt);
    expect(findTokenByAddress('ethereum', usdt.address.toLowerCase())).toBe(usdt);
    // Same address on a different chain is a different (unsupported) token.
    expect(findTokenByAddress('base', usdt.address)).toBeUndefined();
    // Tron and Solana addresses are case-sensitive.
    const tronUsdt = getToken('tron', 'USDT');
    expect(findTokenByAddress('tron', tronUsdt.address)).toBe(tronUsdt);
    expect(findTokenByAddress('tron', tronUsdt.address.toLowerCase())).toBeUndefined();
  });
});
