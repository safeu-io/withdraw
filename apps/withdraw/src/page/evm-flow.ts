/**
 * What the page does on an Ethereum-type network, step by step, without anything about how it
 * looks: find what the user's receive addresses hold, work out a withdrawal and what it costs,
 * and have the user's wallet carry it out. Each step is a function of its own so that it can be
 * tested against a real network with a stand-in for the wallet.
 */
import { formatAmount, parseAmount } from '@scfu/chains';
import { evmNetworkCharge, evmWithdrawal, findEvmReceiveAddresses } from '../evm.js';
import type { NetworkCharge, WalletTransaction } from '../evm.js';
import { patient } from '../patience.js';
import type { Patience } from '../patience.js';
import { evmWallet } from './evm-wallet.js';
import type { EvmWallet, WalletProvider } from './evm-wallet.js';
import { untilDecided } from './session.js';
import type { Found, Plan, Progress, Session, WalletChoice } from './session.js';
import type { EvmNetworkSettings, PageToken } from './settings.js';

/** Funds found at one of the user's receive addresses. */
export interface EvmFound {
  readonly network: EvmNetworkSettings;
  /** The receive address's number, from 0. */
  readonly index: bigint;
  readonly address: string;
  /** Whether the address was ever set up on this network. */
  readonly exists: boolean;
  readonly token: PageToken;
  /** In the token's smallest unit. */
  readonly amount: bigint;
}

/**
 * What the user's receive addresses on `network` hold. Makes sure first that the wallet is on
 * that network: asked on another one, the same addresses would look empty.
 */
export async function evmLook(
  wallet: EvmWallet,
  network: EvmNetworkSettings,
  owner: string,
  patience: Patience = {},
): Promise<EvmFound[]> {
  if ((await wallet.network()) !== network.chainId) {
    throw new Error(`Your wallet is not on ${network.name}. Change the network in your wallet`);
  }
  const addresses = await findEvmReceiveAddresses(
    patient(wallet.read, patience),
    network.contracts,
    owner,
    network.tokens,
  );
  return addresses.flatMap(({ index, address, exists, balances }) =>
    balances
      .filter((balance) => balance.amount > 0n)
      .map((balance) => {
        const token = network.tokens.find((known) => known.address === balance.token.address);
        if (!token) throw new Error('A balance of an unknown token');
        return { network, index, address, exists, token, amount: balance.amount };
      }),
  );
}

/** A withdrawal worked out and priced, before the user's wallet is asked for anything. */
export interface EvmPlan {
  readonly found: EvmFound;
  /** The user's own address, which signs. */
  readonly owner: string;
  /** Where the funds go. */
  readonly to: string;
  /** In the token's smallest unit. */
  readonly amount: bigint;
  /** What the wallet will be asked to sign, in order. */
  readonly transactions: readonly WalletTransaction[];
  /** About what the network will take, in its coin's smallest unit. */
  readonly charge: NetworkCharge;
  /** What the user's wallet holds of the network's coin. */
  readonly coin: bigint;
}

/**
 * Works out the withdrawal of `amountText` (as the user typed it, for example "12.5") from
 * `found` to `to`. Throws, in words for the user, when it cannot be done as asked.
 */
export async function evmPlan(
  wallet: EvmWallet,
  owner: string,
  found: EvmFound,
  to: string,
  amountText: string,
  patience: Patience = {},
): Promise<EvmPlan> {
  let amount: bigint;
  try {
    amount = parseAmount(amountText.trim(), found.token.decimals);
  } catch {
    throw new Error(
      `The amount must be a number with at most ${String(found.token.decimals)} decimal places`,
    );
  }
  if (amount > found.amount) {
    throw new Error(
      `The address holds ${formatAmount(found.amount, found.token.decimals)} ${found.token.symbol}, which is less`,
    );
  }
  const transactions = evmWithdrawal({
    contracts: found.network.contracts,
    owner,
    index: found.index,
    exists: found.exists,
    token: found.token.address,
    to: to.trim(),
    amount,
  });
  const read = patient(wallet.read, patience);
  const charge = await evmNetworkCharge(read, owner, transactions);
  const coin = await read('eth_getBalance', [owner, 'latest']);
  if (typeof coin !== 'string' || !/^0x[0-9a-fA-F]+$/.test(coin)) {
    throw new Error('The node gave an answer that is not a number');
  }
  return { found, owner, to: to.trim(), amount, transactions, charge, coin: BigInt(coin) };
}

/**
 * What a wallet does with the network's charge, which the page cannot see: it sets more aside
 * than the charge while it sends. In the real-wallet test of 2026-12-03 a wallet with enough
 * for the charge, but not for the wallet's margin, could not send the second transaction. And
 * a wallet may send a transaction another way than the page asked: on 2026-12-04 MetaMask sent
 * a withdrawal on Ethereum through its smart account, at 226,716 units of gas where the plain
 * transaction was estimated at about 98,700.
 */
export const WALLET_MARGIN_NOTE =
  'While it sends, your wallet sets aside more than this (often half as much again or more) ' +
  'and gives back what is not used; if it says there is not enough, add some of the ' +
  'network’s coin to your wallet. A wallet may also send a transaction its own way (for ' +
  'example through a “smart account”), which can cost more than twice as much; it shows its ' +
  'own figure before you sign.';

/** How often the wallet's node is asked whether it shows what the transaction before did. */
export const SEEN_BY_WALLET_LOOKS = 15;

/**
 * Waits until the wallet's own node shows a contract at `address`. A wallet works out a
 * transaction's limit itself, by asking its node; a node that has not yet seen the transaction
 * before would measure a call to an address with nothing on it, and the limit would be far too
 * low. Gives up quietly after `SEEN_BY_WALLET_LOOKS` looks (half a minute at the usual pause):
 * the wallet then decides.
 */
async function seenByWallet(
  wallet: EvmWallet,
  address: string,
  options: { readonly pauseMs?: number; readonly wait?: (milliseconds: number) => Promise<void> },
): Promise<void> {
  const pauseMs = options.pauseMs ?? 2000;
  const wait =
    options.wait ??
    ((milliseconds: number) => new Promise<void>((resolve) => setTimeout(resolve, milliseconds)));
  for (let look = 1; look <= SEEN_BY_WALLET_LOOKS; look += 1) {
    try {
      const code = await wallet.read('eth_getCode', [address, 'latest']);
      if (typeof code === 'string' && /^0x[0-9a-fA-F]{2,}$/.test(code)) return;
    } catch {
      // The node did not answer this time; it is asked again.
    }
    if (look < SEEN_BY_WALLET_LOOKS) await wait(pauseMs);
  }
}

/**
 * Has the user's wallet carry the plan out, one transaction after the other, and reports each
 * change. Returns whether all of it was carried out. Stops at the first transaction the network
 * refuses; throws when the user declines or the wallet fails.
 */
export async function evmCarryOut(
  wallet: EvmWallet,
  plan: EvmPlan,
  report: (progress: Progress) => void,
  options: {
    /** The pause between two looks at a sent transaction, in milliseconds. Default 2000. */
    readonly pauseMs?: number;
    readonly wait?: (milliseconds: number) => Promise<void>;
  } = {},
): Promise<boolean> {
  const of = plan.transactions.length;
  for (const [position, transaction] of plan.transactions.entries()) {
    const step = position + 1;
    const { what } = transaction;
    if (transaction.afterTheOneBefore) await seenByWallet(wallet, transaction.to, options);
    report({ step, of, what, state: 'asking' });
    const id = await wallet.send(plan.owner, transaction);
    report({ step, of, what, state: 'sent', id });
    const outcome = await untilDecided(() => wallet.outcome(id), options);
    report({ step, of, what, state: outcome ? 'done' : 'failed', id });
    if (!outcome) return false;
  }
  return true;
}

/** A connected wallet on an Ethereum-type network, as the screen uses it. */
export function evmSession(wallet: EvmWallet, network: EvmNetworkSettings, owner: string): Session {
  // The screen hands back what it was given; what lies behind each is kept here.
  const found = new Map<Found, EvmFound>();
  const plans = new Map<Plan, EvmPlan>();
  return {
    owner,
    look: async () => {
      found.clear();
      return (await evmLook(wallet, network, owner)).map((entry) => {
        const shown: Found = {
          where: `Receive address number ${String(entry.index + 1n)}`,
          address: entry.address,
          token: entry.token,
          amount: entry.amount,
        };
        found.set(shown, entry);
        return shown;
      });
    },
    plan: async (shown, to, amountText) => {
      const entry = found.get(shown);
      if (!entry) throw new Error('Look again first: what was found has changed');
      const plan = await evmPlan(wallet, owner, entry, to, amountText);
      const shownPlan: Plan = {
        found: shown,
        to: plan.to,
        amount: plan.amount,
        asks: plan.transactions.map((transaction) => transaction.what),
        charge: plan.charge.charge,
        notes: [
          ...(plan.charge.measured
            ? []
            : [
                'The second transaction can only be measured once the first is done, so an ' +
                  'allowance is counted for it; your wallet shows the exact figure when it asks.',
              ]),
          WALLET_MARGIN_NOTE,
        ],
        coin: plan.coin,
      };
      plans.set(shownPlan, plan);
      return shownPlan;
    },
    carryOut: async (shownPlan, report) => {
      const plan = plans.get(shownPlan);
      if (!plan) throw new Error('Work the withdrawal out again first');
      return evmCarryOut(wallet, plan, report);
    },
  };
}

/** A wallet the browser offers, for one Ethereum-type network. */
export function evmWalletChoice(
  name: string,
  provider: WalletProvider,
  network: EvmNetworkSettings,
): WalletChoice {
  return {
    name,
    connect: async () => {
      const wallet = evmWallet(provider);
      const owner = await wallet.connect();
      if ((await wallet.network()) !== network.chainId) await wallet.useNetwork(network.chainId);
      return evmSession(wallet, network, owner);
    },
  };
}
