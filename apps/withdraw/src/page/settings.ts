/**
 * What a release of the page is built for: the networks, their stablecoins and the addresses of
 * SCFU's contracts on them. All of it is public, and it is fixed into the page when the page is
 * built (docs/02-architecture.md §3.5): the page asks nobody for it.
 */
import { getChain, listTokensOnChain } from '@scfu/chains';
import type { ChainId } from '@scfu/chains';
import { isEvmAddress, isSolanaAddress, isTronAddress } from '@scfu/core';
import type { EvmContracts } from '../evm.js';
import type { TronContracts } from '../tron.js';
import type { NetworkFace } from './session.js';
import { solanaNodeUrl } from './solana-wallet.js';

export interface PageToken {
  readonly symbol: string;
  readonly address: string;
  readonly decimals: number;
}

/** One of the Ethereum-type networks, as the page needs it. */
export interface EvmNetworkSettings {
  readonly id: ChainId;
  /** The name shown to the user. */
  readonly name: string;
  /** The number wallets know the network by. */
  readonly chainId: number;
  /** The network's own coin, which pays its charges. */
  readonly coin: { readonly symbol: string; readonly decimals: number };
  /** Where a transaction can be looked up; its id is appended. */
  readonly explorerTxUrl: string;
  readonly contracts: EvmContracts;
  readonly tokens: readonly PageToken[];
}

/** Tron, as the page needs it. */
export interface TronNetworkSettings {
  readonly id: 'tron';
  readonly name: string;
  /**
   * The number of the network: the last four bytes of the id of its first block. The page
   * refuses to look when the user's wallet is on another Tron network.
   */
  readonly networkId: number;
  readonly coin: { readonly symbol: string; readonly decimals: number };
  readonly explorerTxUrl: string;
  readonly contracts: TronContracts;
  readonly tokens: readonly PageToken[];
}

export interface PageSettings {
  /** Which of SCFU's two sets of contracts this page is for. */
  readonly environment: 'staging' | 'production';
  /** The release of the page: what it was built from. */
  readonly release: string;
  readonly evm: readonly EvmNetworkSettings[];
  /** Absent when the release does not cover Tron. */
  readonly tron?: TronNetworkSettings;
  /** Absent when the release does not cover Solana. */
  readonly solana?: SolanaNetworkSettings;
}

/** Solana, as the page needs it. */
export interface SolanaNetworkSettings {
  readonly id: 'solana';
  readonly name: string;
  /** The name wallets know the network by, for example `solana:mainnet`. */
  readonly chain: string;
  /**
   * The id of the network's first block. The page refuses a node that is on another Solana
   * network.
   */
  readonly genesisHash: string;
  readonly coin: { readonly symbol: string; readonly decimals: number };
  readonly explorerTxUrl: string;
  /** The address of SCFU's program. */
  readonly programId: string;
  readonly tokens: readonly PageToken[];
  /** The public node the page asks unless the user names another. */
  readonly defaultNode: string;
}

/** Solana's own identity: what wallets call it, and the id of its first block. */
const SOLANA_MAINNET = {
  chain: 'solana:mainnet',
  genesisHash: '5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d',
} as const;

/**
 * The settings of an Ethereum-type network from the record its deployment left in the
 * repository (`contracts/evm/deployments/<environment>/<chain id>.json`). Throws when the record
 * is not for this network and environment, so that a page is never built for the wrong contracts.
 */
export function evmNetworkSettings(
  id: ChainId,
  environment: PageSettings['environment'],
  record: unknown,
): EvmNetworkSettings {
  const chain = getChain(id);
  if (chain.family !== 'evm' || chain.evmChainId === null) {
    throw new Error(`${chain.name} is not an Ethereum-type network`);
  }
  const {
    chainId,
    environment: recorded,
    factory,
    implementation,
  } = (record ?? {}) as Record<string, unknown>;
  if (chainId !== chain.evmChainId || recorded !== environment) {
    throw new Error(`The deployment record is not ${chain.name}’s for ${environment}`);
  }
  if (
    typeof factory !== 'string' ||
    typeof implementation !== 'string' ||
    !isEvmAddress(factory) ||
    !isEvmAddress(implementation)
  ) {
    throw new Error(`The deployment record of ${chain.name} names no contracts`);
  }
  return {
    id,
    name: chain.name,
    chainId: chain.evmChainId,
    coin: { symbol: chain.nativeSymbol, decimals: chain.nativeDecimals },
    explorerTxUrl: chain.explorer.txUrlPrefix,
    contracts: { forwarderFactory: factory, forwarderImplementation: implementation },
    tokens: listTokensOnChain(id).map(({ symbol, address, decimals }) => ({
      symbol,
      address,
      decimals,
    })),
  };
}

/**
 * Tron's settings from the record its deployment left in the repository
 * (`contracts/tron/deployments/<environment>/tron.json`).
 */
export function tronNetworkSettings(
  environment: PageSettings['environment'],
  record: unknown,
): TronNetworkSettings {
  const chain = getChain('tron');
  const fields = (record ?? {}) as Record<string, unknown>;
  if (fields.environment !== environment) {
    throw new Error(`The deployment record is not ${chain.name}’s for ${environment}`);
  }
  const address = (name: string): string => {
    const value = fields[name];
    if (typeof value !== 'string' || !isTronAddress(value)) {
      throw new Error(`The deployment record of ${chain.name} names no ${name}`);
    }
    return value;
  };
  if (chain.typedDataChainId === null) throw new Error('Tron’s network number is not known');
  return {
    id: 'tron',
    name: chain.name,
    networkId: chain.typedDataChainId,
    coin: { symbol: chain.nativeSymbol, decimals: chain.nativeDecimals },
    explorerTxUrl: chain.explorer.txUrlPrefix,
    contracts: {
      accountFactory: address('accountFactory'),
      accountImplementation: address('accountImplementation'),
      forwarderFactory: address('forwarderFactory'),
      forwarderImplementation: address('forwarderImplementation'),
    },
    tokens: listTokensOnChain('tron').map(({ symbol, address: token, decimals }) => ({
      symbol,
      address: token,
      decimals,
    })),
  };
}

/**
 * Solana's settings from the record its deployment left in the repository
 * (`contracts/solana/deployments/<environment>/solana.json`) and the public node to ask.
 */
export function solanaNetworkSettings(
  environment: PageSettings['environment'],
  record: unknown,
  defaultNode: string,
): SolanaNetworkSettings {
  const chain = getChain('solana');
  const fields = (record ?? {}) as Record<string, unknown>;
  if (fields.environment !== environment) {
    throw new Error(`The deployment record is not ${chain.name}’s for ${environment}`);
  }
  const { programId } = fields;
  if (typeof programId !== 'string' || !isSolanaAddress(programId)) {
    throw new Error(`The deployment record of ${chain.name} names no program`);
  }
  return {
    id: 'solana',
    name: chain.name,
    ...SOLANA_MAINNET,
    coin: { symbol: chain.nativeSymbol, decimals: chain.nativeDecimals },
    explorerTxUrl: chain.explorer.txUrlPrefix,
    programId,
    tokens: listTokensOnChain('solana').map(({ symbol, address, decimals }) => ({
      symbol,
      address,
      decimals,
    })),
    defaultNode: solanaNodeUrl(defaultNode),
  };
}

/** The page's settings from the deployment records of the networks it covers. */
export function pageSettings(
  environment: PageSettings['environment'],
  release: string,
  records: {
    readonly evm: Readonly<Partial<Record<ChainId, unknown>>>;
    readonly tron?: unknown;
    /** Solana's record, with the public node the page asks by default. */
    readonly solana?: { readonly record: unknown; readonly defaultNode: string };
  },
): PageSettings {
  if (!/^[\w.+-]{1,64}$/.test(release)) throw new Error('The release needs a plain name');
  const evm = Object.entries(records.evm).map(([id, record]) =>
    evmNetworkSettings(id as ChainId, environment, record),
  );
  if (evm.length === 0 && records.tron === undefined && records.solana === undefined) {
    throw new Error('A page needs at least one network');
  }
  return {
    environment,
    release,
    evm,
    ...(records.tron === undefined ? {} : { tron: tronNetworkSettings(environment, records.tron) }),
    ...(records.solana === undefined
      ? {}
      : {
          solana: solanaNetworkSettings(
            environment,
            records.solana.record,
            records.solana.defaultNode,
          ),
        }),
  };
}

/** The networks of a release as the screen shows them, Tron first: most of SCFU's funds are there. */
export function networkFaces(settings: PageSettings): NetworkFace[] {
  const face = (
    network: EvmNetworkSettings | TronNetworkSettings | SolanaNetworkSettings,
    addressHint: string,
    walletExample: string,
  ): NetworkFace => ({
    id: network.id,
    name: network.name,
    coin: network.coin,
    explorerTxUrl: network.explorerTxUrl,
    addressHint,
    walletExample,
  });
  return [
    ...(settings.tron ? [face(settings.tron, 'T…', 'TronLink')] : []),
    ...settings.evm.map((network) => face(network, '0x…', 'MetaMask')),
    ...(settings.solana
      ? [
          {
            ...face(settings.solana, 'A Solana address', 'Phantom'),
            node: settings.solana.defaultNode,
          },
        ]
      : []),
  ];
}
