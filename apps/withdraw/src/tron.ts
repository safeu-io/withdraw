/**
 * Taking funds out of SCFU's contracts on Tron with nothing but the owner's own wallet
 * (docs/02-architecture.md §3.5, decision D136).
 *
 * On Tron the user's main account is a small contract (Tron cannot attach code to an ordinary
 * address), and the user's receive addresses belong to that account. Only the user's key can
 * make the account act, through `executeDirect`. So any standard Tron wallet that holds the key
 * can move what the account holds (the account calls the token's `transfer`) and what a receive
 * address holds (the account calls the address's `ownerWithdrawDirect`). When the account was
 * never set up on the network, anybody may set it up first; a receive address that was never
 * set up is set up inside the same transaction that empties it.
 *
 * Nothing here signs, sends or keeps anything: these functions read a Tron node, and say which
 * transactions the user's wallet has to be asked to sign.
 */
import {
  isTronAddress,
  parseTronAddress,
  predictForwarderAddress,
  predictTronAccountAddress,
  toHex,
  tronAddress,
} from '@scfu/core';
import { decodeFunctionResult, encodeFunctionData, parseAbi } from 'viem';
import type { Hex } from 'viem';
import { DEFAULT_GAP, MAX_RECEIVE_ADDRESSES, UNCONFIRMED } from './evm.js';

/**
 * A Tron node's own interface, asked to read: a path such as `wallet/triggerconstantcontract`
 * and the request's body. A Tron wallet's own connection has this shape, and so has a plain
 * request to a public node. Only reading paths are ever passed to it.
 */
export type TronReadNode = (
  path: string,
  body: Readonly<Record<string, unknown>>,
) => Promise<unknown>;

/** Where SCFU's accounts and receive addresses come from on Tron: public values. */
export interface TronContracts {
  readonly accountFactory: string;
  readonly accountImplementation: string;
  readonly forwarderFactory: string;
  readonly forwarderImplementation: string;
}

export interface TronToken {
  /** "T…" address of the token's contract. */
  readonly address: string;
  readonly symbol: string;
}

export interface TronBalance {
  readonly token: TronToken;
  /** In the token's smallest unit. */
  readonly amount: bigint;
}

/** The owner's main account on Tron, as the network shows it now. */
export interface TronAccount {
  readonly address: string;
  /** Whether its contract exists on the network (it is created with the first forward). */
  readonly exists: boolean;
  readonly balances: readonly TronBalance[];
}

/** One of the owner's receive addresses on Tron, as the network shows it now. */
export interface TronReceiveAddress {
  /** Its number: 0 for the first one the wallet made. */
  readonly index: bigint;
  readonly address: string;
  readonly exists: boolean;
  readonly balances: readonly TronBalance[];
}

export interface TronHoldings {
  readonly account: TronAccount;
  /** The receive addresses that were ever used, in the order of their numbers. */
  readonly receiveAddresses: readonly TronReceiveAddress[];
}

/** One transaction for the user's own Tron wallet to sign and send, in the order given. */
export interface TronWalletTransaction {
  /** "T…" address of the contract to call. */
  readonly to: string;
  /** The function called, as Tron wallets want it named, for example `deploy(address)`. */
  readonly functionSelector: string;
  /** The function's arguments, encoded (hex without `0x` and without the function's 4 bytes). */
  readonly parameter: string;
  /** The whole call: the function's 4 bytes and the arguments. */
  readonly data: Hex;
  /** In plain words, for the screen that asks the user to sign. */
  readonly what: string;
  /**
   * True when it only works after the transaction before it: the network cannot be asked what
   * it costs until then.
   */
  readonly afterTheOneBefore: boolean;
}

const ACCOUNT_FACTORY = parseAbi([
  'function deploy(address owner) returns (address)',
  'function predict(address owner) view returns (address)',
  'function implementation() view returns (address)',
]);
const FORWARDER_FACTORY = parseAbi([
  'function deploy(address owner, uint256 index) returns (address)',
  'function predict(address owner, uint256 index) view returns (address)',
  'function implementation() view returns (address)',
]);
const ACCOUNT = parseAbi([
  'struct Call { address to; uint256 value; bytes data; }',
  'function executeDirect(Call[] calls)',
]);
const FORWARDER = parseAbi([
  'function ownerWithdrawDirect(address token, address to, uint256 amount)',
]);
const TOKEN = parseAbi([
  'function balanceOf(address holder) view returns (uint256)',
  'function transfer(address to, uint256 amount)',
]);

const DEPLOY_ACCOUNT = 'deploy(address)';
const EXECUTE_DIRECT = 'executeDirect((address,uint256,bytes)[])';

/**
 * Energy counted for an account's instruction when the network cannot be asked yet, because
 * the account itself is still to be set up. Measured on a local node with Tether's real code:
 * 116,000 with the receive address's set-up and a destination that never held the token. The
 * network adds to it for much-used contracts at busy times, so the allowance is generous.
 */
export const TRON_ENERGY_ALLOWANCE = 250_000n;
/**
 * What a transaction weighs beyond its own content: the signature (67 bytes), the room the
 * network keeps for the result (64) and the fields around them, with a few bytes to spare.
 */
export const TRON_TRANSACTION_OVERHEAD_BYTES = 150n;

/** The 20 bytes of a "T…" address, as contracts take them. */
function bytesOf(value: string, what: string): Uint8Array {
  if (!isTronAddress(value)) throw new Error(`${what} is not a Tron address`);
  return parseTronAddress(value);
}
const word = (value: string, what: string): Hex => toHex(bytesOf(value, what));

/** The main account of the key `ownerKey` ("T…"): worked out here, from public values only. */
export function tronAccountOf(contracts: TronContracts, ownerKey: string): string {
  return tronAddress(
    predictTronAccountAddress(
      bytesOf(contracts.accountFactory, 'The account factory'),
      bytesOf(contracts.accountImplementation, 'The account code'),
      bytesOf(ownerKey, 'The owner'),
    ),
  );
}

/** Receive address number `index` of the key `ownerKey`: worked out here as well. */
export function tronReceiveAddressOf(
  contracts: TronContracts,
  ownerKey: string,
  index: bigint,
): string {
  if (index < 0n) throw new RangeError('A receive address has a number from 0 upwards');
  return tronAddress(
    predictForwarderAddress({
      family: 'tron',
      factory: bytesOf(contracts.forwarderFactory, 'The factory'),
      implementation: bytesOf(contracts.forwarderImplementation, 'The forwarder code'),
      owner: parseTronAddress(tronAccountOf(contracts, ownerKey)),
      index,
    }),
  );
}

const HEX = /^[0-9a-fA-F]*$/;

/** The node answered, and its answer is that the call cannot be run or that the contract refuses it. */
class CallRefused extends Error {
  override readonly name = 'CallRefused';
}

interface ConstantAnswer {
  /** What the call returned. */
  readonly returned: Hex;
  readonly energy: bigint;
  /** The size of the transaction's own content, in bytes. */
  readonly bytes: bigint;
}

/**
 * Runs a call on the node without sending anything. Throws `CallRefused` when the node says the
 * call cannot be run (there is no contract at the address) or the contract refused it, and
 * another error when the node did not give a proper answer at all.
 */
async function constant(
  read: TronReadNode,
  from: string,
  to: string,
  data: Hex,
): Promise<ConstantAnswer> {
  const answer = await read('wallet/triggerconstantcontract', {
    owner_address: from,
    contract_address: to,
    data: data.slice(2),
    visible: true,
  });
  if (typeof answer !== 'object' || answer === null) {
    throw new Error('The node gave an answer that is not a result');
  }
  const { result, constant_result, energy_used, transaction } = answer as {
    result?: { result?: unknown } | null;
    constant_result?: unknown;
    energy_used?: unknown;
    transaction?: { ret?: { ret?: unknown }[]; raw_data_hex?: unknown };
  };
  if (typeof result !== 'object' || result === null) {
    throw new Error('The node gave an answer that is not a result');
  }
  if (result.result !== true) throw new CallRefused('The network cannot run the call');
  const outcome = transaction?.ret?.[0]?.ret;
  if (outcome !== undefined && outcome !== 'SUCESS' && outcome !== 'SUCCESS') {
    throw new CallRefused('The contract refused the call');
  }
  const returned: unknown = Array.isArray(constant_result) ? constant_result[0] : '';
  if (typeof returned !== 'string' || !HEX.test(returned)) {
    throw new Error('The node gave an answer that is not a result');
  }
  const energy = energy_used ?? 0;
  if (typeof energy !== 'number' || !Number.isSafeInteger(energy) || energy < 0) {
    throw new Error('The node gave an answer that is not a number');
  }
  const raw = transaction?.raw_data_hex;
  const bytes = typeof raw === 'string' && HEX.test(raw) ? BigInt(raw.length / 2) : 0n;
  return { returned: `0x${returned}`, energy: BigInt(energy), bytes };
}

/** Whether a contract exists at `address`. An address without one gets an empty answer. */
async function contractExists(read: TronReadNode, address: string): Promise<boolean> {
  const answer = await read('wallet/getcontract', { value: address, visible: true });
  if (typeof answer !== 'object' || answer === null) {
    throw new Error('The node gave an answer that is not a result');
  }
  return Object.keys(answer).length > 0;
}

const sameAddress = (word32: Hex, expected: string): boolean =>
  word32.length === 66 &&
  word32.slice(26).toLowerCase() === toHex(parseTronAddress(expected)).slice(2);

/**
 * Throws unless the contracts named are really SCFU's on this network: each factory must point
 * at the code named, and must give the same account and receive address as the rule used
 * here. A page with wrong addresses could otherwise show a user empty addresses that are not
 * theirs. When the node cannot be asked (no answer, too many questions at once), the error says
 * that and not that the contracts are wrong.
 */
export async function checkTronContracts(
  read: TronReadNode,
  contracts: TronContracts,
  ownerKey: string,
): Promise<void> {
  const account = tronAccountOf(contracts, ownerKey);
  const first = tronReceiveAddressOf(contracts, ownerKey, 0n);
  const wrong = new Error('These are not SafeU’s contracts on this network');
  const ask = async (to: string, data: Hex, expected: string): Promise<void> => {
    let returned: Hex;
    try {
      ({ returned } = await constant(read, ownerKey, to, data));
    } catch (error) {
      if (error instanceof CallRefused) throw wrong;
      throw new Error(UNCONFIRMED, { cause: error });
    }
    if (!sameAddress(returned, expected)) throw wrong;
  };
  await ask(
    contracts.accountFactory,
    encodeFunctionData({ abi: ACCOUNT_FACTORY, functionName: 'implementation' }),
    contracts.accountImplementation,
  );
  await ask(
    contracts.accountFactory,
    encodeFunctionData({
      abi: ACCOUNT_FACTORY,
      functionName: 'predict',
      args: [word(ownerKey, 'The owner')],
    }),
    account,
  );
  await ask(
    contracts.forwarderFactory,
    encodeFunctionData({ abi: FORWARDER_FACTORY, functionName: 'implementation' }),
    contracts.forwarderImplementation,
  );
  await ask(
    contracts.forwarderFactory,
    encodeFunctionData({
      abi: FORWARDER_FACTORY,
      functionName: 'predict',
      args: [word(account, 'The account'), 0n],
    }),
    first,
  );
}

async function balancesOf(
  read: TronReadNode,
  asker: string,
  holder: string,
  tokens: readonly TronToken[],
): Promise<TronBalance[]> {
  const balances: TronBalance[] = [];
  for (const token of tokens) {
    const { returned } = await constant(
      read,
      asker,
      token.address,
      encodeFunctionData({
        abi: TOKEN,
        functionName: 'balanceOf',
        args: [word(holder, 'The holder')],
      }),
    );
    balances.push({
      token,
      amount: decodeFunctionResult({ abi: TOKEN, functionName: 'balanceOf', data: returned }),
    });
  }
  return balances;
}

/**
 * What the key `ownerKey` has in SCFU's contracts on Tron: its main account, and the receive
 * addresses that were ever used (whose contract exists or that hold any of the tokens).
 * Addresses are numbered without gaps, so the search goes up from 0 and stops after `gap`
 * unused ones in a row.
 */
export async function findTronHoldings(
  read: TronReadNode,
  contracts: TronContracts,
  ownerKey: string,
  tokens: readonly TronToken[],
  options: { readonly gap?: number } = {},
): Promise<TronHoldings> {
  const gap = options.gap ?? DEFAULT_GAP;
  if (!Number.isInteger(gap) || gap < 1 || gap > MAX_RECEIVE_ADDRESSES) {
    throw new RangeError('The gap must be between 1 and 100');
  }
  for (const token of tokens) bytesOf(token.address, 'The token');
  await checkTronContracts(read, contracts, ownerKey);
  const accountAddress = tronAccountOf(contracts, ownerKey);
  const account: TronAccount = {
    address: accountAddress,
    exists: await contractExists(read, accountAddress),
    balances: await balancesOf(read, ownerKey, accountAddress, tokens),
  };
  const receiveAddresses: TronReceiveAddress[] = [];
  let unused = 0;
  for (let index = 0n; index < BigInt(MAX_RECEIVE_ADDRESSES) && unused < gap; index++) {
    const address = tronReceiveAddressOf(contracts, ownerKey, index);
    const exists = await contractExists(read, address);
    const balances = await balancesOf(read, ownerKey, address, tokens);
    if (exists || balances.some((balance) => balance.amount > 0n)) {
      receiveAddresses.push({ index, address, exists, balances });
      unused = 0;
    } else {
      unused += 1;
    }
  }
  return { account, receiveAddresses };
}

export interface TronWithdrawal {
  readonly contracts: TronContracts;
  /** The user's own key's address ("T…"): what their Tron wallet shows as their address. */
  readonly ownerKey: string;
  /** Whether the main account's contract exists on the network. */
  readonly accountExists: boolean;
  /**
   * Where the funds are: the main account itself, or one of its receive addresses (with its
   * number, and whether its contract exists on the network).
   */
  readonly from:
    | { readonly kind: 'account' }
    | { readonly kind: 'receiveAddress'; readonly index: bigint; readonly exists: boolean };
  readonly token: string;
  /** Where the funds go ("T…"). */
  readonly to: string;
  readonly amount: bigint;
}

const transaction = (
  to: string,
  functionSelector: string,
  data: Hex,
  what: string,
  afterTheOneBefore: boolean,
): TronWalletTransaction => ({
  to,
  functionSelector,
  parameter: data.slice(10),
  data,
  what,
  afterTheOneBefore,
});

/**
 * The transactions the owner's wallet has to sign to move `amount` of a token to `to`: the
 * set-up of the main account first when it does not exist yet (anybody may send that one),
 * then one instruction to the account, which only the owner's key can give.
 */
export function tronWithdrawal(request: TronWithdrawal): TronWalletTransaction[] {
  const { contracts, ownerKey } = request;
  const account = tronAccountOf(contracts, ownerKey);
  const token = word(request.token, 'The token');
  const to = word(request.to, 'The destination');
  if (request.amount <= 0n) throw new RangeError('The amount must be more than nothing');
  if (/^0x0{40}$/.test(to)) throw new Error('The destination is the empty address');
  if (to === token) throw new Error('The destination is the token’s own contract');

  const calls: { to: Hex; value: bigint; data: Hex }[] = [];
  let what: string;
  if (request.from.kind === 'account') {
    if (request.to === account) throw new Error('The destination is the account itself');
    calls.push({
      to: token,
      value: 0n,
      data: encodeFunctionData({
        abi: TOKEN,
        functionName: 'transfer',
        args: [to, request.amount],
      }),
    });
    what = `Move the funds from your SafeU account ${account} to ${request.to}`;
  } else {
    const receiveAddress = tronReceiveAddressOf(contracts, ownerKey, request.from.index);
    // Sent to itself, the funds would stay where they are and the network charge would be lost.
    if (request.to === receiveAddress) {
      throw new Error('The destination is the receive address itself');
    }
    if (!request.from.exists) {
      calls.push({
        to: word(contracts.forwarderFactory, 'The factory'),
        value: 0n,
        data: encodeFunctionData({
          abi: FORWARDER_FACTORY,
          functionName: 'deploy',
          args: [word(account, 'The account'), request.from.index],
        }),
      });
    }
    calls.push({
      to: word(receiveAddress, 'The receive address'),
      value: 0n,
      data: encodeFunctionData({
        abi: FORWARDER,
        functionName: 'ownerWithdrawDirect',
        args: [token, to, request.amount],
      }),
    });
    what = request.from.exists
      ? `Move the funds from receive address ${receiveAddress} to ${request.to}`
      : `Set up receive address ${receiveAddress} on Tron (it was never used) and move its funds to ${request.to}`;
  }

  const transactions: TronWalletTransaction[] = [];
  if (!request.accountExists) {
    transactions.push(
      transaction(
        contracts.accountFactory,
        DEPLOY_ACCOUNT,
        encodeFunctionData({
          abi: ACCOUNT_FACTORY,
          functionName: 'deploy',
          args: [word(ownerKey, 'The owner')],
        }),
        `Set up your SafeU account ${account} on Tron (it was never used)`,
        false,
      ),
    );
  }
  transactions.push(
    transaction(
      account,
      EXECUTE_DIRECT,
      encodeFunctionData({ abi: ACCOUNT, functionName: 'executeDirect', args: [calls] }),
      what,
      !request.accountExists,
    ),
  );
  return transactions;
}

/** What the network will charge for one transaction, at most. */
export interface TronTransactionCharge {
  /** Computing ("energy") the transaction takes. */
  readonly energy: bigint;
  /** Its size in bytes ("bandwidth"). */
  readonly bytes: bigint;
  /**
   * The limit to send it with (`fee_limit`), in sun: twice what its computing costs now,
   * because the network raises the price of much-used contracts at busy times. The network
   * never takes more than this for the transaction's computing, and takes only what is used.
   */
  readonly feeLimit: bigint;
}

/** What the network will charge for the transactions, as far as the node can say now. */
export interface TronNetworkCharge {
  readonly transactions: readonly TronTransactionCharge[];
  /** The network's price for one unit of energy now, in sun (1 TRX = 1,000,000 sun). */
  readonly energyPrice: bigint;
  /** The network's price for one byte now, in sun. */
  readonly bytePrice: bigint;
  /**
   * All transactions together, in sun, for a wallet that has no energy of its own and has used
   * up the day's free bytes. A wallet that has either pays less.
   */
  readonly charge: bigint;
  /**
   * False when a transaction cannot be asked of the network yet (it depends on the one before
   * it) and an allowance was counted for it.
   */
  readonly measured: boolean;
}

async function prices(
  read: TronReadNode,
): Promise<{ energyPrice: bigint; bytePrice: bigint; maxFeeLimit: bigint }> {
  const answer = await read('wallet/getchainparameters', {});
  const list = (answer as { chainParameter?: unknown } | null)?.chainParameter;
  if (!Array.isArray(list)) throw new Error('The node gave an answer that is not a result');
  const price = (key: string): bigint => {
    const found = (list as { key?: unknown; value?: unknown }[]).find((item) => item.key === key);
    const value = found?.value;
    if (typeof value !== 'number' || !Number.isSafeInteger(value) || value <= 0) {
      throw new Error('The node gave an answer that is not a number');
    }
    return BigInt(value);
  };
  return {
    energyPrice: price('getEnergyFee'),
    bytePrice: price('getTransactionFee'),
    maxFeeLimit: price('getMaxFeeLimit'),
  };
}

/** About what the network charges for `transactions` sent by the key `ownerKey`. */
export async function tronNetworkCharge(
  read: TronReadNode,
  ownerKey: string,
  transactions: readonly TronWalletTransaction[],
): Promise<TronNetworkCharge> {
  bytesOf(ownerKey, 'The owner');
  const { energyPrice, bytePrice, maxFeeLimit } = await prices(read);
  const charges: TronTransactionCharge[] = [];
  let charge = 0n;
  let measured = true;
  for (const item of transactions) {
    let energy: bigint;
    // The transaction's own content: the call's data and about 120 bytes around it.
    let bytes = BigInt(item.data.length / 2 - 1) + 120n;
    if (item.afterTheOneBefore) {
      energy = TRON_ENERGY_ALLOWANCE;
      measured = false;
    } else {
      const answer = await constant(read, ownerKey, item.to, item.data);
      energy = answer.energy;
      if (answer.bytes > 0n) bytes = answer.bytes;
    }
    bytes += TRON_TRANSACTION_OVERHEAD_BYTES;
    const limit = 2n * energy * energyPrice;
    charges.push({ energy, bytes, feeLimit: limit < maxFeeLimit ? limit : maxFeeLimit });
    charge += energy * energyPrice + bytes * bytePrice;
  }
  return { transactions: charges, energyPrice, bytePrice, charge, measured };
}
