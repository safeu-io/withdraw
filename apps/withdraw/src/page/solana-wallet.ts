/**
 * The user's own wallet on Solana, and the Solana node the page reads.
 *
 * A Solana wallet (Phantom, Solflare and the others) registers itself with a page through the
 * "Wallet Standard". It names the user's account, and it signs and sends a transaction the page
 * hands it, after showing it to the user. Unlike the wallets of the other networks it does not
 * read the network for the page. So on Solana, and only there, the page asks a Solana node
 * itself: a public one, or one the user names. It asks that node reading questions only; the
 * user's key stays in the wallet.
 */
import { isSolanaAddress } from '@scfu/core';
import { getBase58Decoder } from '@solana/kit';
import type { ReadNode } from '../evm.js';
import type { SolanaWalletTransaction } from '../solana.js';
import { DeclinedInWallet } from './session.js';

/** An account as a Solana wallet names it. */
export interface StandardAccount {
  readonly address: string;
  readonly chains: readonly string[];
}

/** The part of a registered wallet (the "Wallet Standard") the page uses. */
export interface StandardWallet {
  readonly name: string;
  readonly chains: readonly string[];
  readonly features: Readonly<Record<string, unknown>>;
}

interface ConnectFeature {
  connect(): Promise<{ readonly accounts: readonly StandardAccount[] }>;
}

interface SignAndSendFeature {
  signAndSendTransaction(input: {
    readonly account: StandardAccount;
    readonly transaction: Uint8Array;
    readonly chain: string;
  }): Promise<readonly { readonly signature: Uint8Array }[]>;
}

const CONNECT = 'standard:connect';
const SIGN_AND_SEND = 'solana:signAndSendTransaction';

/** Whether a registered wallet can do what the page needs on the Solana network `chain`. */
export function servesSolana(wallet: StandardWallet, chain: string): boolean {
  return (
    wallet.chains.includes(chain) &&
    typeof (wallet.features[CONNECT] as Partial<ConnectFeature> | undefined)?.connect ===
      'function' &&
    typeof (wallet.features[SIGN_AND_SEND] as Partial<SignAndSendFeature> | undefined)
      ?.signAndSendTransaction === 'function'
  );
}

/** The only methods the page ever asks a Solana node. None of them can change anything. */
export const SOLANA_READING_METHODS: ReadonlySet<string> = new Set([
  'getBalance',
  'getBlockHeight',
  'getFeeForMessage',
  'getGenesisHash',
  'getLatestBlockhash',
  'getMinimumBalanceForRentExemption',
  'getMultipleAccounts',
  'getSignatureStatuses',
  'simulateTransaction',
]);

/** Throws unless `value` is the address of a node the page may ask: `https`, or this computer. */
export function solanaNodeUrl(value: string): string {
  let url: URL;
  try {
    url = new URL(value.trim());
  } catch {
    throw new Error('The node’s address must begin with https://');
  }
  const local = url.hostname === '127.0.0.1' || url.hostname === 'localhost';
  if (url.protocol !== 'https:' && !(local && url.protocol === 'http:')) {
    throw new Error('The node’s address must begin with https://');
  }
  if (url.username !== '' || url.password !== '') {
    throw new Error('The node’s address must not carry a name and password');
  }
  return url.href;
}

/**
 * A Solana node, asked to read. `send` is the browser's own `fetch` (or a stand-in in tests).
 * Nothing but the question goes to the node: no cookies, no word of where the page came from.
 */
export function solanaNode(address: string, send: typeof fetch): ReadNode {
  const url = solanaNodeUrl(address);
  let id = 0;
  return async (method, params) => {
    if (!SOLANA_READING_METHODS.has(method)) throw new Error(`${method} is not a reading method`);
    let response: Response;
    try {
      response = await send(url, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ jsonrpc: '2.0', id: ++id, method, params }),
        credentials: 'omit',
        referrerPolicy: 'no-referrer',
      });
    } catch (error) {
      throw new Error(
        'The Solana node could not be reached. Check its address, or give another node’s',
        { cause: error },
      );
    }
    if (!response.ok) throw new Error(`The Solana node answered ${String(response.status)}`);
    const answer = (await response.json()) as {
      result?: unknown;
      error?: { message?: unknown } | null;
    } | null;
    if (typeof answer !== 'object' || answer === null) {
      throw new Error('The node gave an answer that is not a result');
    }
    if (answer.error !== undefined && answer.error !== null) {
      const message = answer.error.message;
      throw new Error(
        `The Solana node refused the question${typeof message === 'string' ? `: ${message.slice(0, 200)}` : ''}`,
      );
    }
    return answer.result;
  };
}

export interface SolanaWallet {
  /** Asks the wallet which account to use (the wallet asks the user). Returns its address. */
  connect(): Promise<string>;
  /**
   * Asks the wallet to show the user the transaction, and to sign and send it if they agree.
   * Returns the transaction's id (its signature).
   */
  send(transaction: SolanaWalletTransaction): Promise<string>;
}

/** Whether an error says that the user said no. Wallets word it in several ways. */
function declined(error: unknown): boolean {
  if (typeof error !== 'object' || error === null) return false;
  const { code, message } = error as { code?: unknown; message?: unknown };
  return (
    code === 4001 || (typeof message === 'string' && /declin|reject|cancel|denied/i.test(message))
  );
}

export function solanaWallet(wallet: StandardWallet, chain: string): SolanaWallet {
  if (!servesSolana(wallet, chain)) throw new Error('This wallet cannot be used on Solana');
  const connectFeature = wallet.features[CONNECT] as ConnectFeature;
  const sendFeature = wallet.features[SIGN_AND_SEND] as SignAndSendFeature;
  let account: StandardAccount | undefined;
  /** Asks the wallet for something only the user can allow. */
  const ask = async <Answer>(question: () => Promise<Answer>): Promise<Answer> => {
    try {
      return await question();
    } catch (error) {
      if (declined(error)) throw new DeclinedInWallet();
      throw error;
    }
  };
  return {
    connect: async () => {
      const { accounts } = await ask(() => connectFeature.connect());
      account = accounts.find((candidate) => candidate.chains.includes(chain));
      if (!account || !isSolanaAddress(account.address)) {
        account = undefined;
        throw new Error('The wallet named no account on Solana');
      }
      return account.address;
    },
    send: async (transaction) => {
      const from = account;
      if (!from) throw new Error('Connect the wallet first');
      const [sent] = await ask(() =>
        sendFeature.signAndSendTransaction({
          account: from,
          transaction: transaction.bytes,
          chain,
        }),
      );
      const signature = sent?.signature;
      if (!(signature instanceof Uint8Array) || signature.length !== 64) {
        throw new Error('The wallet gave no transaction id');
      }
      return getBase58Decoder().decode(signature);
    },
  };
}
