/** Networks supported by SCFU v1 (docs/01-product-requirements.md §5.2). */
export const CHAIN_IDS = ['tron', 'ethereum', 'bnb', 'base', 'arbitrum', 'solana'] as const;

export type ChainId = (typeof CHAIN_IDS)[number];

/** Networks in the same family share key derivation, address format and contract code. */
export type ChainFamily = 'evm' | 'tron' | 'solana';

/**
 * When a deposit is treated as final and may be screened and forwarded.
 *
 * A chain reorganisation after a forward cannot lose user funds (a forward only ever pays
 * the owner), so these values balance speed against wasted relayer gas, not against theft.
 */
export type FinalityRule =
  | { readonly kind: 'confirmations'; readonly blocks: number }
  | { readonly kind: 'blockTag'; readonly tag: 'safe' | 'finalized' }
  | { readonly kind: 'commitment'; readonly level: 'finalized' };

export interface Explorer {
  readonly name: string;
  /** URL prefix; the transaction hash / signature is appended. */
  readonly txUrlPrefix: string;
  /** URL prefix; the address is appended. */
  readonly addressUrlPrefix: string;
}

export interface Chain {
  readonly id: ChainId;
  /** Name shown to users. */
  readonly name: string;
  readonly family: ChainFamily;
  /** EIP-155 chain id; null for non-EVM networks. */
  readonly evmChainId: number | null;
  /**
   * The chain id that signed messages (EIP-712 / TIP-712 typed data) are bound to: the EVM chain
   * id, or on Tron the value its contracts see as `block.chainid`. Null on Solana, where messages
   * are bound to the program id instead.
   */
  readonly typedDataChainId: number | null;
  /** Native gas token. Users never hold it; relayers pay it. */
  readonly nativeSymbol: string;
  readonly nativeDecimals: number;
  readonly finality: FinalityRule;
  readonly explorer: Explorer;
}

const CHAINS: Readonly<Record<ChainId, Chain>> = {
  tron: {
    id: 'tron',
    name: 'Tron',
    family: 'tron',
    evmChainId: null,
    // Last four bytes of Tron mainnet's genesis block id (0x2b6653dc), verified on the chain.
    typedDataChainId: 728126428,
    nativeSymbol: 'TRX',
    nativeDecimals: 6,
    // 19 blocks (~57 s) is when a Tron block becomes "solidified" (irreversible).
    finality: { kind: 'confirmations', blocks: 19 },
    explorer: {
      name: 'Tronscan',
      txUrlPrefix: 'https://tronscan.org/#/transaction/',
      addressUrlPrefix: 'https://tronscan.org/#/address/',
    },
  },
  ethereum: {
    id: 'ethereum',
    name: 'Ethereum',
    family: 'evm',
    evmChainId: 1,
    typedDataChainId: 1,
    nativeSymbol: 'ETH',
    nativeDecimals: 18,
    // ~2.5 minutes. Full finality takes ~13 minutes, which would miss the 5-minute target.
    finality: { kind: 'confirmations', blocks: 12 },
    explorer: {
      name: 'Etherscan',
      txUrlPrefix: 'https://etherscan.io/tx/',
      addressUrlPrefix: 'https://etherscan.io/address/',
    },
  },
  bnb: {
    id: 'bnb',
    name: 'BNB Chain',
    family: 'evm',
    evmChainId: 56,
    typedDataChainId: 56,
    nativeSymbol: 'BNB',
    nativeDecimals: 18,
    // BNB Chain fast finality finalises blocks within seconds.
    finality: { kind: 'blockTag', tag: 'finalized' },
    explorer: {
      name: 'BscScan',
      txUrlPrefix: 'https://bscscan.com/tx/',
      addressUrlPrefix: 'https://bscscan.com/address/',
    },
  },
  base: {
    id: 'base',
    name: 'Base',
    family: 'evm',
    evmChainId: 8453,
    typedDataChainId: 8453,
    nativeSymbol: 'ETH',
    nativeDecimals: 18,
    // 2-second blocks: ~1 minute.
    finality: { kind: 'confirmations', blocks: 30 },
    explorer: {
      name: 'BaseScan',
      txUrlPrefix: 'https://basescan.org/tx/',
      addressUrlPrefix: 'https://basescan.org/address/',
    },
  },
  arbitrum: {
    id: 'arbitrum',
    name: 'Arbitrum',
    family: 'evm',
    evmChainId: 42161,
    typedDataChainId: 42161,
    nativeSymbol: 'ETH',
    nativeDecimals: 18,
    // 0.25-second blocks: ~1 minute.
    finality: { kind: 'confirmations', blocks: 240 },
    explorer: {
      name: 'Arbiscan',
      txUrlPrefix: 'https://arbiscan.io/tx/',
      addressUrlPrefix: 'https://arbiscan.io/address/',
    },
  },
  solana: {
    id: 'solana',
    name: 'Solana',
    family: 'solana',
    evmChainId: null,
    typedDataChainId: null,
    nativeSymbol: 'SOL',
    nativeDecimals: 9,
    finality: { kind: 'commitment', level: 'finalized' },
    explorer: {
      name: 'Solscan',
      txUrlPrefix: 'https://solscan.io/tx/',
      addressUrlPrefix: 'https://solscan.io/account/',
    },
  },
};

export function isChainId(value: string): value is ChainId {
  return (CHAIN_IDS as readonly string[]).includes(value);
}

export function getChain(id: ChainId): Chain {
  return CHAINS[id];
}

export function listChains(): readonly Chain[] {
  return CHAIN_IDS.map((id) => CHAINS[id]);
}

export function explorerTxUrl(chainId: ChainId, txId: string): string {
  return CHAINS[chainId].explorer.txUrlPrefix + encodeURIComponent(txId);
}

export function explorerAddressUrl(chainId: ChainId, address: string): string {
  return CHAINS[chainId].explorer.addressUrlPrefix + encodeURIComponent(address);
}
