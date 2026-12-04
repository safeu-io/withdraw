/**
 * The user's own wallet on the Ethereum-type networks, as the page uses it.
 *
 * Every such wallet (MetaMask and the others, hardware wallets through them) offers the same
 * interface to a page: one `request` function. The page uses it for two things only: to read the
 * network through the wallet's own connection, and to ask the wallet to show the user a
 * transaction to sign. The page itself holds no key and makes no network request of its own.
 */
import { evmAddress, isEvmAddress, parseEvmAddress } from '@scfu/core';
import type { ReadNode, WalletTransaction } from '../evm.js';
import { DeclinedInWallet } from './session.js';

/** What a wallet gives a page (the standard "EIP-1193" interface). */
export interface WalletProvider {
  request(args: {
    readonly method: string;
    readonly params?: readonly unknown[];
  }): Promise<unknown>;
}

/** The only methods the page ever passes on as "reading". None of them can change anything. */
export const READING_METHODS: ReadonlySet<string> = new Set([
  'eth_blockNumber',
  'eth_call',
  'eth_chainId',
  'eth_estimateGas',
  'eth_gasPrice',
  'eth_getBalance',
  'eth_getCode',
  'eth_getTransactionReceipt',
]);

export interface EvmWallet {
  /** Asks the wallet which account to use (the wallet asks the user). Returns its address. */
  connect(): Promise<string>;
  /** The number of the network the wallet is on. */
  network(): Promise<number>;
  /** Asks the wallet to change to another network (the wallet asks the user). */
  useNetwork(chainId: number): Promise<void>;
  /** The network, read through the wallet's own connection. Reading methods only. */
  readonly read: ReadNode;
  /**
   * Asks the wallet to show the user a transaction, and to sign and send it if they agree.
   * Returns the transaction's id.
   */
  send(from: string, transaction: WalletTransaction): Promise<string>;
  /** Whether a sent transaction was carried out; `undefined` while the network has not decided. */
  outcome(id: string): Promise<boolean | undefined>;
}

const declined = (error: unknown): boolean =>
  typeof error === 'object' && error !== null && (error as { code?: unknown }).code === 4001;

const HASH = /^0x[0-9a-fA-F]{64}$/;

export function evmWallet(provider: WalletProvider): EvmWallet {
  /** Asks the wallet for something only the user can allow. */
  const ask = async (method: string, params: readonly unknown[]): Promise<unknown> => {
    try {
      return await provider.request({ method, params });
    } catch (error) {
      if (declined(error)) throw new DeclinedInWallet();
      throw error;
    }
  };
  const read: ReadNode = (method, params) => {
    if (!READING_METHODS.has(method)) {
      return Promise.reject(new Error(`${method} is not a reading method`));
    }
    return provider.request({ method, params });
  };
  return {
    read,
    connect: async () => {
      const accounts = await ask('eth_requestAccounts', []);
      const first: unknown = Array.isArray(accounts) ? accounts[0] : undefined;
      if (typeof first !== 'string' || !isEvmAddress(first)) {
        throw new Error('The wallet named no account');
      }
      return evmAddress(parseEvmAddress(first));
    },
    network: async () => {
      const id = await read('eth_chainId', []);
      if (typeof id !== 'string' || !/^0x[0-9a-fA-F]+$/.test(id)) {
        throw new Error('The wallet did not say which network it is on');
      }
      return Number.parseInt(id, 16);
    },
    useNetwork: async (chainId) => {
      try {
        await ask('wallet_switchEthereumChain', [{ chainId: `0x${chainId.toString(16)}` }]);
      } catch (error) {
        // The wallet's own answer for "I have never heard of this network".
        if ((error as { code?: unknown } | null)?.code === 4902) {
          throw new Error(
            'Your wallet does not know this network yet. Add the network in your wallet, then ' +
              'choose it here again',
            { cause: error },
          );
        }
        throw error;
      }
    },
    send: async (from, transaction) => {
      const id = await ask('eth_sendTransaction', [
        { from, to: transaction.to, data: transaction.data },
      ]);
      if (typeof id !== 'string' || !HASH.test(id)) {
        throw new Error('The wallet gave no transaction id');
      }
      return id;
    },
    outcome: async (id) => {
      if (!HASH.test(id)) throw new Error('Not a transaction id');
      const receipt = await read('eth_getTransactionReceipt', [id]);
      if (receipt === null || receipt === undefined) return undefined;
      const status = (receipt as { status?: unknown }).status;
      if (status !== '0x1' && status !== '0x0') {
        throw new Error('The node gave an answer that is not a result');
      }
      return status === '0x1';
    },
  };
}
