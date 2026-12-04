/**
 * Where a wallet's first receive address is on every network of a release, worked out from the
 * wallet's public addresses alone. Used for trying the page with real wallets (runbook 016):
 * somebody has to pay a small amount to a receive address before it can be taken out again.
 * The page itself only shows addresses that hold something.
 */
import { evmReceiveAddressOf } from './evm.js';
import type { PageSettings } from './page/settings.js';
import { solanaReceiveAddressOf, solanaTokenAccountOf } from './solana.js';
import { tronAccountOf, tronReceiveAddressOf } from './tron.js';

/** A wallet's own public addresses: what MetaMask, TronLink and Phantom show as "your address". */
export interface PublicAddresses {
  readonly evm?: string;
  readonly tron?: string;
  readonly solana?: string;
}

/** One place to pay on one network. */
export interface FirstAddress {
  readonly network: string;
  /** The address to pay: receive address number 1. */
  readonly receiveAddress: string;
  /** The stablecoins SCFU supports there. */
  readonly tokens: readonly string[];
  /** More about the place, where a network has more to say. */
  readonly notes: readonly string[];
}

/**
 * Receive address number 1 of the wallet on each network of `settings` for which the wallet's
 * public address was given. Throws on an address that is not of the network's kind.
 */
export function firstReceiveAddresses(
  settings: PageSettings,
  wallet: PublicAddresses,
): FirstAddress[] {
  const found: FirstAddress[] = [];
  const { tron, solana } = settings;
  if (tron && wallet.tron !== undefined) {
    found.push({
      network: tron.name,
      receiveAddress: tronReceiveAddressOf(tron.contracts, wallet.tron, 0n),
      tokens: tron.tokens.map((token) => token.symbol),
      notes: [`The wallet’s SafeU account on Tron: ${tronAccountOf(tron.contracts, wallet.tron)}`],
    });
  }
  if (wallet.evm !== undefined) {
    for (const network of settings.evm) {
      found.push({
        network: network.name,
        receiveAddress: evmReceiveAddressOf(network.contracts, wallet.evm, 0n),
        tokens: network.tokens.map((token) => token.symbol),
        notes: [],
      });
    }
  }
  if (solana && wallet.solana !== undefined) {
    const receiveAddress = solanaReceiveAddressOf(solana.programId, wallet.solana, 0n);
    found.push({
      network: solana.name,
      receiveAddress,
      tokens: solana.tokens.map((token) => token.symbol),
      notes: solana.tokens.map(
        (token) =>
          `Its place for ${token.symbol} (a sender that asks for a token account): ${solanaTokenAccountOf(receiveAddress, token.address)}`,
      ),
    });
  }
  return found;
}
