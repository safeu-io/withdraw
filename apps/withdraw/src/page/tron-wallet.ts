/**
 * The user's own wallet on Tron, as the page uses it.
 *
 * A Tron wallet (TronLink and the others) gives a page a `request` function to ask for the
 * user's account, and its own connection to the network (a `tronWeb` object). The page uses
 * that connection to read the network, to have the transaction put into Tron's form, and to ask
 * the wallet to show it to the user. The page holds no key and makes no request of its own.
 */
import { isTronAddress, parseTronAddress, toHex } from '@scfu/core';
import type { TronReadNode, TronWalletTransaction } from '../tron.js';
import { DeclinedInWallet } from './session.js';

/** The part of a wallet's `tronWeb` object the page uses. */
export interface TronWebLike {
  readonly defaultAddress: { readonly base58: string | false };
  readonly fullNode: {
    request(path: string, payload: object, method: string): Promise<unknown>;
  };
  readonly transactionBuilder: {
    triggerSmartContract(
      contract: string,
      functionSelector: string,
      options: {
        readonly feeLimit: number;
        readonly callValue: number;
        readonly rawParameter: string;
      },
      parameters: readonly unknown[],
      issuer: string,
    ): Promise<unknown>;
  };
  readonly trx: {
    sign(transaction: unknown): Promise<unknown>;
    sendRawTransaction(signed: unknown): Promise<unknown>;
  };
}

/** What a Tron wallet gives a page. */
export interface TronProvider {
  request(args: { readonly method: string }): Promise<unknown>;
  /** The wallet's connection; absent or `false` until the user has let the page in. */
  readonly tronWeb?: TronWebLike | false;
}

/** The only paths the page ever passes on as "reading". None of them can change anything. */
export const TRON_READING_PATHS: ReadonlySet<string> = new Set([
  'wallet/getaccount',
  'wallet/getblockbynum',
  'wallet/getchainparameters',
  'wallet/getcontract',
  'wallet/gettransactioninfobyid',
  'wallet/triggerconstantcontract',
]);

export interface TronWallet {
  /** Asks the wallet which account to use (the wallet asks the user). Returns its "T…" address. */
  connect(): Promise<string>;
  /** The number of the network the wallet is on (Tron's own, or a test network's). */
  network(): Promise<number>;
  /** The network, read through the wallet's own connection. Reading paths only. */
  readonly read: TronReadNode;
  /**
   * Has the transaction put into Tron's form, checks that it is the one that was asked for,
   * and asks the wallet to show it to the user, and to sign and send it if they agree.
   * `feeLimit` (in sun) is the most the network may take for its computing. Returns its id.
   */
  send(owner: string, transaction: TronWalletTransaction, feeLimit: bigint): Promise<string>;
  /** Whether a sent transaction was carried out; `undefined` while the network has not decided. */
  outcome(id: string): Promise<boolean | undefined>;
}

const ID = /^[0-9a-f]{64}$/;

/** Whether an error or answer says that the user said no. Wallets word it in several ways. */
function declined(error: unknown): boolean {
  if (typeof error === 'string') return /declin|reject|cancel|denied/i.test(error);
  if (typeof error !== 'object' || error === null) return false;
  const { code, message } = error as { code?: unknown; message?: unknown };
  return code === 4001 || (typeof message === 'string' && declined(message));
}

/** The 20 bytes of an address as Tron's own interface writes it: "T…", or hex beginning 41. */
function addressBytes(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  if (/^41[0-9a-fA-F]{40}$/.test(value)) return value.slice(2).toLowerCase();
  return isTronAddress(value) ? toHex(parseTronAddress(value)).slice(2) : undefined;
}

/**
 * Throws unless `built` is exactly the call that was asked for: one call, of this contract, with
 * this data, from this owner, with no TRX attached and this fee limit. The wallet's connection
 * put it into Tron's form; the user's wallet must never be asked to sign anything else.
 */
function checkBuilt(
  built: unknown,
  owner: string,
  transaction: TronWalletTransaction,
  feeLimit: bigint,
): void {
  const wrong = new Error(
    'The wallet’s connection built another transaction than the one asked for',
  );
  const raw = (built as { raw_data?: { contract?: unknown; fee_limit?: unknown } } | null)
    ?.raw_data;
  const contracts = raw?.contract;
  if (!Array.isArray(contracts) || contracts.length !== 1) throw wrong;
  const call = contracts[0] as {
    type?: unknown;
    parameter?: { value?: Record<string, unknown> };
  };
  const value = call.parameter?.value;
  if (call.type !== 'TriggerSmartContract' || typeof value !== 'object') throw wrong;
  const attached = value.call_value ?? 0;
  const tokens = value.call_token_value ?? 0;
  if (
    addressBytes(value.contract_address) !== addressBytes(transaction.to) ||
    addressBytes(value.owner_address) !== addressBytes(owner) ||
    typeof value.data !== 'string' ||
    value.data.toLowerCase() !== transaction.data.slice(2).toLowerCase() ||
    attached !== 0 ||
    tokens !== 0 ||
    raw?.fee_limit !== Number(feeLimit)
  ) {
    throw wrong;
  }
}

/**
 * How long the page waits, after the wallet said yes, for the wallet to hand over its
 * connection. TronLink does that a moment after its answer, not with it (seen with a real
 * TronLink on 2026-12-03: the page looked at once and found nothing yet).
 */
export const TRON_CONNECTION_MS = 10_000;

export function tronWallet(
  provider: TronProvider,
  options: {
    /** The pause between two looks for the wallet's connection, in milliseconds. Default 100. */
    readonly pauseMs?: number;
    readonly wait?: (milliseconds: number) => Promise<void>;
  } = {},
): TronWallet {
  const pauseMs = options.pauseMs ?? 100;
  const wait =
    options.wait ??
    ((milliseconds: number) => new Promise<void>((resolve) => setTimeout(resolve, milliseconds)));
  const connection = (): TronWebLike => {
    const tronWeb = provider.tronWeb;
    if (tronWeb === undefined || tronWeb === false) {
      throw new Error('The wallet has not let this page in. Unlock it and connect again');
    }
    return tronWeb;
  };
  /** The wallet's connection once it names the user's account, looked for until the deadline. */
  const handedOver = async (): Promise<TronWebLike> => {
    for (let waited = 0; waited < TRON_CONNECTION_MS; waited += pauseMs) {
      const tronWeb = provider.tronWeb;
      if (typeof tronWeb === 'object' && typeof tronWeb.defaultAddress.base58 === 'string') {
        return tronWeb;
      }
      await wait(pauseMs);
    }
    return connection();
  };
  const read: TronReadNode = (path, body) => {
    if (!TRON_READING_PATHS.has(path)) {
      return Promise.reject(new Error(`${path} is not a reading path`));
    }
    return connection().fullNode.request(path, body, 'post');
  };
  return {
    read,
    connect: async () => {
      let answer: unknown;
      try {
        answer = await provider.request({ method: 'eth_requestAccounts' });
      } catch (error) {
        if (declined(error)) throw new DeclinedInWallet();
        // An older wallet that knows only its own word for the same question.
        answer = await provider.request({ method: 'tron_requestAccounts' });
      }
      // Older wallets answer a refusal instead of failing.
      if (declined(answer)) throw new DeclinedInWallet();
      // The wallet said yes; its connection may arrive a moment later.
      const address = (await handedOver()).defaultAddress.base58;
      if (typeof address !== 'string' || !isTronAddress(address)) {
        throw new Error('The wallet named no account');
      }
      return address;
    },
    network: async () => {
      // A Tron network's number is the last four bytes of the id of its first block.
      const first = await read('wallet/getblockbynum', { num: 0 });
      const id = (first as { blockID?: unknown } | null)?.blockID;
      if (typeof id !== 'string' || !ID.test(id)) {
        throw new Error('The wallet did not say which network it is on');
      }
      return Number.parseInt(id.slice(-8), 16);
    },
    send: async (owner, transaction, feeLimit) => {
      if (feeLimit <= 0n || feeLimit > BigInt(Number.MAX_SAFE_INTEGER)) {
        throw new RangeError('The fee limit must be more than nothing');
      }
      const tronWeb = connection();
      const wrapper = await tronWeb.transactionBuilder.triggerSmartContract(
        transaction.to,
        transaction.functionSelector,
        { feeLimit: Number(feeLimit), callValue: 0, rawParameter: transaction.parameter },
        [],
        owner,
      );
      const { result, transaction: built } = (wrapper ?? {}) as {
        result?: { result?: unknown };
        transaction?: { txID?: unknown };
      };
      if (result?.result !== true || typeof built?.txID !== 'string' || !ID.test(built.txID)) {
        throw new Error('The network would refuse this transaction. Nothing was sent');
      }
      checkBuilt(built, owner, transaction, feeLimit);
      let signed: unknown;
      try {
        signed = await tronWeb.trx.sign(built);
      } catch (error) {
        if (declined(error)) throw new DeclinedInWallet();
        throw error;
      }
      // The wallet must have signed the transaction it was shown, and no other.
      if ((signed as { txID?: unknown } | null)?.txID !== built.txID) {
        throw new Error('The wallet signed another transaction than the one asked for');
      }
      const sent = await tronWeb.trx.sendRawTransaction(signed);
      if ((sent as { result?: unknown } | null)?.result !== true) {
        throw new Error('The network did not take the transaction. Nothing was sent');
      }
      return built.txID;
    },
    outcome: async (id) => {
      if (!ID.test(id)) throw new Error('Not a transaction id');
      const info = await read('wallet/gettransactioninfobyid', { value: id });
      const receipt = (info as { receipt?: { result?: unknown } } | null)?.receipt;
      if (typeof receipt !== 'object') return undefined;
      return receipt.result === 'SUCCESS';
    },
  };
}
