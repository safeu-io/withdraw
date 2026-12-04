/**
 * Taking funds out of a receive address on Ethereum, BNB Chain, Base and Arbitrum with nothing
 * but the owner's own wallet (docs/02-architecture.md §3.5, decision D136).
 *
 * On these networks the owner of a receive address is the user's key's own address. So any
 * standard wallet that holds the key can call the receive address's `ownerWithdrawDirect`, after
 * creating the address's contract through the factory if the address was never used on that
 * network. Nothing here signs, sends or keeps anything: these functions read a network's node,
 * and say which transactions the user's wallet has to be asked to sign.
 */
import { evmAddress, isEvmAddress, parseEvmAddress, predictForwarderAddress } from '@scfu/core';
import { decodeFunctionResult, encodeFunctionData, parseAbi } from 'viem';
import type { Hex } from 'viem';

/**
 * A network's node, asked to read. Every wallet's own connection has this shape, and so has a
 * plain request to a public node. Only reading methods are ever passed to it.
 */
export type ReadNode = (method: string, params: readonly unknown[]) => Promise<unknown>;

/** Where SCFU's receive addresses come from on an EVM network: public, the same on all four. */
export interface EvmContracts {
  readonly forwarderFactory: string;
  readonly forwarderImplementation: string;
}

export interface EvmToken {
  readonly address: string;
  readonly symbol: string;
}

/** One of the owner's receive addresses, as the network shows it now. */
export interface EvmReceiveAddress {
  /** Its number: 0 for the first one the wallet made. */
  readonly index: bigint;
  readonly address: string;
  /** Whether its contract exists on this network (it is created with the first forward). */
  readonly exists: boolean;
  /** What it holds of each token asked about, in the token's smallest unit. */
  readonly balances: readonly { readonly token: EvmToken; readonly amount: bigint }[];
}

/** One transaction for the user's own wallet to sign and send, in the order given. */
export interface WalletTransaction {
  readonly to: string;
  readonly data: Hex;
  /** In plain words, for the screen that asks the user to sign. */
  readonly what: string;
  /**
   * True when it only works after the transaction before it: the network cannot be asked what
   * it costs until then (asked too early it would answer for a call that does nothing).
   */
  readonly afterTheOneBefore: boolean;
}

export interface EvmWithdrawal {
  readonly contracts: EvmContracts;
  /** The user's own address: the owner of the receive address. */
  readonly owner: string;
  readonly index: bigint;
  /** Whether the receive address's contract exists on this network. */
  readonly exists: boolean;
  readonly token: string;
  /** Where the funds go. */
  readonly to: string;
  readonly amount: bigint;
}

const FACTORY = parseAbi([
  'function deploy(address owner, uint256 index) returns (address)',
  'function predict(address owner, uint256 index) view returns (address)',
  'function implementation() view returns (address)',
]);
const FORWARDER = parseAbi([
  'function ownerWithdrawDirect(address token, address to, uint256 amount)',
  'function owner() view returns (address)',
]);
const TOKEN = parseAbi(['function balanceOf(address holder) view returns (uint256)']);

/** A wallet can have at most this many receive addresses on one kind of network. */
export const MAX_RECEIVE_ADDRESSES = 100;
/** The search stops after this many addresses in a row that were never used. */
export const DEFAULT_GAP = 20;
/**
 * What a withdrawal takes when it cannot be asked of the network yet. With the real tokens and
 * a destination that holds none of the token yet, the real-wallet tests of 2026-12-03 took
 * 85,546 (USDC on BNB Chain), 88,834 (USDC on Base) and 98,669 (USDT on Ethereum, as the network
 * estimated it), so the earlier 90,000 was too little on Ethereum.
 */
export const WITHDRAWAL_GAS_ALLOWANCE = 130_000n;

function checked(value: string, what: string): Hex {
  if (!isEvmAddress(value)) throw new Error(`${what} is not an address of this kind of network`);
  return evmAddress(parseEvmAddress(value));
}

/** Receive address number `index` of `owner`: worked out here, from public values only. */
export function evmReceiveAddressOf(contracts: EvmContracts, owner: string, index: bigint): string {
  if (index < 0n) throw new RangeError('A receive address has a number from 0 upwards');
  return evmAddress(
    predictForwarderAddress({
      family: 'evm',
      factory: parseEvmAddress(checked(contracts.forwarderFactory, 'The factory')),
      implementation: parseEvmAddress(
        checked(contracts.forwarderImplementation, 'The forwarder code'),
      ),
      owner: parseEvmAddress(checked(owner, 'The owner')),
      index,
    }),
  );
}

/**
 * Said when a node could not be asked whether the contracts are SCFU's: it did not answer, or
 * answered with an error. Not the same as contracts that are wrong.
 */
export const UNCONFIRMED =
  'The network’s node could not confirm that these are SafeU’s contracts. Try again, or use another node';

/** Whether a node's error says that the contract refused the call (nodes and wallets word it alike). */
export function isRevert(error: unknown): boolean {
  if (typeof error !== 'object' || error === null) return false;
  const { code, message } = error as { code?: unknown; message?: unknown };
  return code === 3 || (typeof message === 'string' && /revert/i.test(message));
}

async function call(read: ReadNode, to: string, data: Hex): Promise<Hex> {
  const answer = await read('eth_call', [{ to, data }, 'latest']);
  if (typeof answer !== 'string' || !answer.startsWith('0x')) {
    throw new Error('The node gave an answer that is not a result');
  }
  return answer as Hex;
}

/**
 * Throws unless the contracts named are really SCFU's on this network: the factory must point
 * at the forwarder code named, and must give the same receive address as the rule used here.
 * A page with wrong addresses could otherwise show a user empty addresses that are not theirs.
 * When the node cannot be asked (no answer, an error), the error says that and not that the
 * contracts are wrong.
 */
export async function checkEvmContracts(
  read: ReadNode,
  contracts: EvmContracts,
  owner: string,
): Promise<void> {
  const factory = checked(contracts.forwarderFactory, 'The factory');
  const wrong = new Error('These are not SafeU’s contracts on this network');
  const ask = async (data: Hex): Promise<Hex> => {
    try {
      return await call(read, factory, data);
    } catch (error) {
      // The contract there answered, and refused: it is not the factory.
      if (isRevert(error)) throw wrong;
      throw new Error(UNCONFIRMED, { cause: error });
    }
  };
  // An address without a contract answers every question with nothing.
  let code: unknown;
  try {
    code = await read('eth_getCode', [factory, 'latest']);
  } catch (error) {
    throw new Error(UNCONFIRMED, { cause: error });
  }
  if (typeof code !== 'string') throw new Error(UNCONFIRMED);
  if (code === '0x') throw wrong;
  const implementationAnswer = await ask(
    encodeFunctionData({ abi: FACTORY, functionName: 'implementation' }),
  );
  const predictedAnswer = await ask(
    encodeFunctionData({
      abi: FACTORY,
      functionName: 'predict',
      args: [checked(owner, 'The owner'), 0n],
    }),
  );
  let implementation: string;
  let predicted: string;
  try {
    implementation = decodeFunctionResult({
      abi: FACTORY,
      functionName: 'implementation',
      data: implementationAnswer,
    });
    predicted = decodeFunctionResult({
      abi: FACTORY,
      functionName: 'predict',
      data: predictedAnswer,
    });
  } catch {
    throw wrong;
  }
  if (
    implementation.toLowerCase() !== contracts.forwarderImplementation.toLowerCase() ||
    predicted.toLowerCase() !== evmReceiveAddressOf(contracts, owner, 0n).toLowerCase()
  ) {
    throw wrong;
  }
}

/**
 * The owner's receive addresses that were ever used on this network: those whose contract
 * exists or that hold any of the tokens. Addresses are numbered without gaps, so the search
 * goes up from 0 and stops after `gap` unused ones in a row.
 */
export async function findEvmReceiveAddresses(
  read: ReadNode,
  contracts: EvmContracts,
  owner: string,
  tokens: readonly EvmToken[],
  options: { readonly gap?: number } = {},
): Promise<EvmReceiveAddress[]> {
  const gap = options.gap ?? DEFAULT_GAP;
  if (!Number.isInteger(gap) || gap < 1 || gap > MAX_RECEIVE_ADDRESSES) {
    throw new RangeError('The gap must be between 1 and 100');
  }
  await checkEvmContracts(read, contracts, owner);
  const found: EvmReceiveAddress[] = [];
  let unused = 0;
  for (let index = 0n; index < BigInt(MAX_RECEIVE_ADDRESSES) && unused < gap; index++) {
    const address = evmReceiveAddressOf(contracts, owner, index);
    const code = await read('eth_getCode', [address, 'latest']);
    if (typeof code !== 'string') throw new Error('The node gave an answer that is not a result');
    const exists = code !== '0x';
    const balances: { token: EvmToken; amount: bigint }[] = [];
    for (const token of tokens) {
      const amount = decodeFunctionResult({
        abi: TOKEN,
        functionName: 'balanceOf',
        data: await call(
          read,
          checked(token.address, 'The token'),
          encodeFunctionData({ abi: TOKEN, functionName: 'balanceOf', args: [address as Hex] }),
        ),
      });
      balances.push({ token, amount });
    }
    if (exists || balances.some((balance) => balance.amount > 0n)) {
      found.push({ index, address, exists, balances });
      unused = 0;
    } else {
      unused += 1;
    }
  }
  return found;
}

/**
 * The transactions the owner's wallet has to sign to move `amount` of a token from a receive
 * address to `to`: the creation of the address's contract first when it does not exist yet,
 * then the owner's withdrawal. Only the owner can send the second; anybody may send the first.
 */
export function evmWithdrawal(request: EvmWithdrawal): WalletTransaction[] {
  const owner = checked(request.owner, 'The owner');
  const token = checked(request.token, 'The token');
  const to = checked(request.to, 'The destination');
  const receiveAddress = evmReceiveAddressOf(request.contracts, owner, request.index);
  if (request.amount <= 0n) throw new RangeError('The amount must be more than nothing');
  if (/^0x0{40}$/.test(to)) throw new Error('The destination is the empty address');
  // Sent to itself or to the token's own contract, the funds would be stuck or gone.
  if (to.toLowerCase() === receiveAddress.toLowerCase()) {
    throw new Error('The destination is the receive address itself');
  }
  if (to.toLowerCase() === token.toLowerCase()) {
    throw new Error('The destination is the token’s own contract');
  }
  const transactions: WalletTransaction[] = [];
  if (!request.exists) {
    transactions.push({
      to: checked(request.contracts.forwarderFactory, 'The factory'),
      data: encodeFunctionData({
        abi: FACTORY,
        functionName: 'deploy',
        args: [owner, request.index],
      }),
      what: `Set up receive address ${receiveAddress} on this network (it was never used here)`,
      afterTheOneBefore: false,
    });
  }
  transactions.push({
    to: receiveAddress,
    data: encodeFunctionData({
      abi: FORWARDER,
      functionName: 'ownerWithdrawDirect',
      args: [token, to, request.amount],
    }),
    what: `Move the funds from receive address ${receiveAddress} to ${to}`,
    afterTheOneBefore: !request.exists,
  });
  return transactions;
}

/** What the network will charge for the transactions, as far as the node can say now. */
export interface NetworkCharge {
  /** Units of gas, all transactions together. */
  readonly gas: bigint;
  /** The network's price per unit now, in its coin's smallest unit. */
  readonly gasPrice: bigint;
  /** `gas` × `gasPrice`: about what the owner's wallet will pay, in the coin's smallest unit. */
  readonly charge: bigint;
  /**
   * False when a transaction cannot be asked of the network yet (it depends on the one before
   * it) and an allowance was counted for it.
   */
  readonly measured: boolean;
}

const quantity = (value: unknown): bigint => {
  if (typeof value !== 'string' || !/^0x[0-9a-fA-F]+$/.test(value)) {
    throw new Error('The node gave an answer that is not a number');
  }
  return BigInt(value);
};

/**
 * About what the network charges for `transactions` sent by `owner`. On Base and Arbitrum the
 * network adds a small charge for the data it writes to Ethereum, which is not counted here.
 */
export async function evmNetworkCharge(
  read: ReadNode,
  owner: string,
  transactions: readonly WalletTransaction[],
): Promise<NetworkCharge> {
  const from = checked(owner, 'The owner');
  let gas = 0n;
  let measured = true;
  for (const transaction of transactions) {
    if (transaction.afterTheOneBefore) {
      gas += WITHDRAWAL_GAS_ALLOWANCE;
      measured = false;
    } else {
      gas += quantity(
        await read('eth_estimateGas', [{ from, to: transaction.to, data: transaction.data }]),
      );
    }
  }
  const gasPrice = quantity(await read('eth_gasPrice', []));
  return { gas, gasPrice, charge: gas * gasPrice, measured };
}
