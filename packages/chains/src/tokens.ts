import { parseAmount } from './amount.js';
import type { ChainId } from './chains.js';

export const STABLECOIN_SYMBOLS = ['USDT', 'USDC'] as const;

export type StablecoinSymbol = (typeof STABLECOIN_SYMBOLS)[number];

export interface Token {
  readonly symbol: StablecoinSymbol;
  readonly chainId: ChainId;
  /** Token contract (EVM, Tron) or mint (Solana) address in the chain's canonical format. */
  readonly address: string;
  readonly decimals: number;
  /**
   * Smallest deposit SCFU screens and forwards, in base units. Smaller deposits are
   * ignored to defeat dust attacks (docs/01-product-requirements.md §6, decisions D34 and D77).
   */
  readonly minReceive: bigint;
}

function token(
  chainId: ChainId,
  symbol: StablecoinSymbol,
  address: string,
  decimals: number,
  minReceiveWhole: string,
): Token {
  return { chainId, symbol, address, decimals, minReceive: parseAmount(minReceiveWhole, decimals) };
}

/**
 * Supported stablecoins (docs/01-product-requirements.md §5.2).
 *
 * Every address here must be re-verified against the issuer's official list (Tether, Circle)
 * before any deployment, and is additionally checked on-chain by the contract fork tests.
 * Note: on BNB Chain both tokens are Binance-bridged and use 18 decimals, not 6.
 */
const TOKENS: readonly Token[] = [
  // 50 everywhere (decision D77: with a service fee of 1 per payment, smaller payments would pay
  // more than 2 % of their amount), except Tron, where USDT carries a network surcharge
  // (decision D34).
  token('tron', 'USDT', 'TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t', 6, '100'),
  token('ethereum', 'USDT', '0xdAC17F958D2ee523a2206206994597C13D831ec7', 6, '50'),
  token('ethereum', 'USDC', '0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48', 6, '50'),
  token('bnb', 'USDT', '0x55d398326f99059fF775485246999027B3197955', 18, '50'),
  token('bnb', 'USDC', '0x8AC76a51cc950d9822D68b83fE1Ad97B32Cd580d', 18, '50'),
  token('base', 'USDC', '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913', 6, '50'),
  token('arbitrum', 'USDT', '0xFd086bC7CD5C481DCC9C85ebE478A1C0b69FCbb9', 6, '50'),
  token('arbitrum', 'USDC', '0xaf88d065e77c8cC2239327C5EDb3A432268e5831', 6, '50'),
  token('solana', 'USDT', 'Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB', 6, '50'),
  token('solana', 'USDC', 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v', 6, '50'),
];

export function listTokens(): readonly Token[] {
  return TOKENS;
}

export function listTokensOnChain(chainId: ChainId): readonly Token[] {
  return TOKENS.filter((t) => t.chainId === chainId);
}

export function listChainsForSymbol(symbol: StablecoinSymbol): readonly ChainId[] {
  return TOKENS.filter((t) => t.symbol === symbol).map((t) => t.chainId);
}

/** Returns the token, or undefined when the stablecoin is not supported on that network. */
export function findToken(chainId: ChainId, symbol: StablecoinSymbol): Token | undefined {
  return TOKENS.find((t) => t.chainId === chainId && t.symbol === symbol);
}

export function getToken(chainId: ChainId, symbol: StablecoinSymbol): Token {
  const found = findToken(chainId, symbol);
  if (!found) {
    throw new Error(`${symbol} is not supported on ${chainId}`);
  }
  return found;
}

/**
 * Looks a token up by its on-chain address. EVM addresses are compared case-insensitively;
 * Tron and Solana addresses are case-sensitive.
 */
export function findTokenByAddress(chainId: ChainId, address: string): Token | undefined {
  const isHex = address.startsWith('0x');
  return TOKENS.find(
    (t) =>
      t.chainId === chainId &&
      (isHex ? t.address.toLowerCase() === address.toLowerCase() : t.address === address),
  );
}
