/**
 * What the page does on Tron, step by step, without anything about how it looks: find what the
 * user's SCFU account and receive addresses hold, work out a withdrawal and what it costs, and
 * have the user's wallet carry it out. Each step is a function of its own so that it can be
 * tested against a real Tron node with a real wallet library.
 */
import { formatAmount, parseAmount } from '@scfu/chains';
import { patient } from '../patience.js';
import type { Patience } from '../patience.js';
import { findTronHoldings, tronNetworkCharge, tronWithdrawal } from '../tron.js';
import type { TronNetworkCharge, TronWalletTransaction, TronWithdrawal } from '../tron.js';
import { untilDecided } from './session.js';
import type { Found, Plan, Progress, Session, WalletChoice } from './session.js';
import type { PageToken, TronNetworkSettings } from './settings.js';
import { tronWallet } from './tron-wallet.js';
import type { TronProvider, TronWallet } from './tron-wallet.js';

/** Funds found in the user's SCFU account on Tron or at one of its receive addresses. */
export interface TronFound {
  readonly network: TronNetworkSettings;
  /** Where the funds are. */
  readonly from: TronWithdrawal['from'];
  readonly address: string;
  /** Whether the user's SCFU account was ever set up on Tron. */
  readonly accountExists: boolean;
  readonly token: PageToken;
  /** In the token's smallest unit. */
  readonly amount: bigint;
}

/**
 * What the user's SCFU account and receive addresses on Tron hold. Makes sure first that the
 * wallet is on the network the page was built for.
 */
export async function tronLook(
  wallet: TronWallet,
  network: TronNetworkSettings,
  ownerKey: string,
  patience: Patience = {},
): Promise<TronFound[]> {
  if ((await wallet.network()) !== network.networkId) {
    throw new Error(`Your wallet is not on ${network.name}. Change the network in your wallet`);
  }
  const holdings = await findTronHoldings(
    patient(wallet.read, patience),
    network.contracts,
    ownerKey,
    network.tokens,
  );
  const accountExists = holdings.account.exists;
  const known = (address: string): PageToken => {
    const token = network.tokens.find((candidate) => candidate.address === address);
    if (!token) throw new Error('A balance of an unknown token');
    return token;
  };
  const found: TronFound[] = [];
  for (const balance of holdings.account.balances) {
    if (balance.amount === 0n) continue;
    found.push({
      network,
      from: { kind: 'account' },
      address: holdings.account.address,
      accountExists,
      token: known(balance.token.address),
      amount: balance.amount,
    });
  }
  for (const { index, address, exists, balances } of holdings.receiveAddresses) {
    for (const balance of balances) {
      if (balance.amount === 0n) continue;
      found.push({
        network,
        from: { kind: 'receiveAddress', index, exists },
        address,
        accountExists,
        token: known(balance.token.address),
        amount: balance.amount,
      });
    }
  }
  return found;
}

/** A withdrawal on Tron worked out and priced, before the user's wallet is asked for anything. */
export interface TronPlan {
  readonly found: TronFound;
  /** The address of the user's own key, which signs. */
  readonly ownerKey: string;
  readonly to: string;
  readonly amount: bigint;
  readonly transactions: readonly TronWalletTransaction[];
  /** About what the network will take at most, in sun. */
  readonly charge: TronNetworkCharge;
  /** What the user's wallet holds in TRX, in sun. */
  readonly coin: bigint;
}

/**
 * Works out the withdrawal of `amountText` (as the user typed it) from `found` to `to`. Throws,
 * in words for the user, when it cannot be done as asked.
 */
export async function tronPlan(
  wallet: TronWallet,
  ownerKey: string,
  found: TronFound,
  to: string,
  amountText: string,
  patience: Patience = {},
): Promise<TronPlan> {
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
      `It holds ${formatAmount(found.amount, found.token.decimals)} ${found.token.symbol}, which is less`,
    );
  }
  const transactions = tronWithdrawal({
    contracts: found.network.contracts,
    ownerKey,
    accountExists: found.accountExists,
    from: found.from,
    token: found.token.address,
    to: to.trim(),
    amount,
  });
  const read = patient(wallet.read, patience);
  const charge = await tronNetworkCharge(read, ownerKey, transactions);
  // An address that never held TRX does not exist on the network yet: the answer is empty.
  const account = await read('wallet/getaccount', { address: ownerKey, visible: true });
  const balance = (account as { balance?: unknown } | null)?.balance ?? 0;
  if (typeof balance !== 'number' || !Number.isSafeInteger(balance) || balance < 0) {
    throw new Error('The node gave an answer that is not a number');
  }
  return {
    found,
    ownerKey,
    to: to.trim(),
    amount,
    transactions,
    charge,
    coin: BigInt(balance),
  };
}

/**
 * Has the user's wallet carry the plan out, one transaction after the other, and reports each
 * change. Each transaction's limit is worked out just before it is sent, when the one before
 * it is done and the network can say what this one takes. Returns whether all of it was
 * carried out; throws when the user declines or the wallet fails.
 */
export async function tronCarryOut(
  wallet: TronWallet,
  plan: TronPlan,
  report: (progress: Progress) => void,
  options: {
    readonly pauseMs?: number;
    readonly wait?: (milliseconds: number) => Promise<void>;
  } = {},
): Promise<boolean> {
  const read = patient(wallet.read, options.wait ? { wait: options.wait } : {});
  const of = plan.transactions.length;
  for (const [position, transaction] of plan.transactions.entries()) {
    const step = position + 1;
    const { what } = transaction;
    report({ step, of, what, state: 'asking' });
    let measured: TronNetworkCharge;
    try {
      measured = await tronNetworkCharge(read, plan.ownerKey, [
        { ...transaction, afterTheOneBefore: false },
      ]);
    } catch (error) {
      throw new Error('The network would refuse this transaction now. Nothing was sent', {
        cause: error,
      });
    }
    const limit = measured.transactions[0]?.feeLimit;
    if (limit === undefined) throw new Error('The network gave no figure for the transaction');
    const id = await wallet.send(plan.ownerKey, transaction, limit);
    report({ step, of, what, state: 'sent', id });
    const outcome = await untilDecided(() => wallet.outcome(id), options);
    report({ step, of, what, state: outcome ? 'done' : 'failed', id });
    if (!outcome) return false;
  }
  return true;
}

/** A connected wallet on Tron, as the screen uses it. */
export function tronSession(
  wallet: TronWallet,
  network: TronNetworkSettings,
  ownerKey: string,
): Session {
  const found = new Map<Found, TronFound>();
  const plans = new Map<Plan, TronPlan>();
  return {
    owner: ownerKey,
    look: async () => {
      found.clear();
      return (await tronLook(wallet, network, ownerKey)).map((entry) => {
        const shown: Found = {
          where:
            entry.from.kind === 'account'
              ? 'Your SafeU account on Tron'
              : `Receive address number ${String(entry.from.index + 1n)}`,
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
      const plan = await tronPlan(wallet, ownerKey, entry, to, amountText);
      const shownPlan: Plan = {
        found: shown,
        to: plan.to,
        amount: plan.amount,
        asks: plan.transactions.map((transaction) => transaction.what),
        charge: plan.charge.charge,
        notes: [
          'This is the most it takes: a wallet that has energy of its own, or free bytes left ' +
            'for today, pays less.',
          ...(plan.charge.measured
            ? []
            : [
                'The second transaction can only be measured once the first is done, so an ' +
                  'allowance is counted for it.',
              ]),
        ],
        coin: plan.coin,
      };
      plans.set(shownPlan, plan);
      return shownPlan;
    },
    carryOut: async (shownPlan, report) => {
      const plan = plans.get(shownPlan);
      if (!plan) throw new Error('Work the withdrawal out again first');
      return tronCarryOut(wallet, plan, report);
    },
  };
}

/** A Tron wallet the browser offers. */
export function tronWalletChoice(
  name: string,
  provider: TronProvider,
  network: TronNetworkSettings,
): WalletChoice {
  return {
    name,
    connect: async () => {
      const wallet = tronWallet(provider);
      return tronSession(wallet, network, await wallet.connect());
    },
  };
}
