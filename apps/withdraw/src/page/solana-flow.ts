/**
 * What the page does on Solana, step by step, without anything about how it looks: find what
 * the user's receive addresses hold, work out a withdrawal and what it costs, and have the
 * user's wallet carry it out. Each step is a function of its own so that it can be tested
 * against a real local Solana network.
 */
import { formatAmount, parseAmount } from '@scfu/chains';
import type { ReadNode } from '../evm.js';
import { patient } from '../patience.js';
import type { Patience } from '../patience.js';
import {
  findSolanaReceiveAddresses,
  solanaDestination,
  solanaNetworkCharge,
  solanaTransaction,
  solanaWithdrawal,
} from '../solana.js';
import type { SolanaInstruction, SolanaNetworkCharge } from '../solana.js';
import { untilDecided } from './session.js';
import type { Found, Plan, Progress, Session, WalletChoice } from './session.js';
import type { PageToken, SolanaNetworkSettings } from './settings.js';
import { solanaNode, solanaWallet } from './solana-wallet.js';
import type { SolanaWallet, StandardWallet } from './solana-wallet.js';

/** Funds found at one of the user's receive addresses on Solana. */
export interface SolanaFound {
  readonly network: SolanaNetworkSettings;
  /** The receive address's number, from 0. */
  readonly index: bigint;
  readonly address: string;
  readonly token: PageToken;
  /** In the token's smallest unit. */
  readonly amount: bigint;
}

/**
 * What the user's receive addresses on Solana hold. Makes sure first that the node is one of
 * the network the page was built for: asked on another, the same addresses would look empty.
 */
export async function solanaLook(
  read: ReadNode,
  network: SolanaNetworkSettings,
  owner: string,
  patience: Patience = {},
): Promise<SolanaFound[]> {
  const asked = patient(read, patience);
  if ((await asked('getGenesisHash', [])) !== network.genesisHash) {
    throw new Error(`The node is not a node of ${network.name}. Give another node’s address`);
  }
  const addresses = await findSolanaReceiveAddresses(
    asked,
    network.programId,
    owner,
    network.tokens.map((token) => ({ mint: token.address, symbol: token.symbol })),
  );
  return addresses.flatMap(({ index, address, holdings }) =>
    holdings
      .filter((holding) => holding.amount > 0n)
      .map((holding) => {
        const token = network.tokens.find((known) => known.address === holding.token.mint);
        if (!token) throw new Error('A balance of an unknown token');
        return { network, index, address, token, amount: holding.amount };
      }),
  );
}

/** A withdrawal on Solana worked out and priced, before the user's wallet is asked for anything. */
export interface SolanaPlan {
  readonly found: SolanaFound;
  /** The user's own address, which signs and pays. */
  readonly owner: string;
  /** The address the user gave: a wallet's, or a token account's. */
  readonly to: string;
  readonly amount: bigint;
  readonly instructions: readonly SolanaInstruction[];
  /** Whether the withdrawal creates the destination's token account. */
  readonly createsTokenAccount: boolean;
  /** What the network will take, in lamports. */
  readonly charge: SolanaNetworkCharge;
  /** What the user's wallet holds in SOL, in lamports. */
  readonly coin: bigint;
}

/**
 * Works out the withdrawal of `amountText` (as the user typed it) from `found` to `to`, and
 * tries it out on the node. Throws, in words for the user, when it cannot be done as asked.
 */
export async function solanaPlan(
  read: ReadNode,
  owner: string,
  found: SolanaFound,
  to: string,
  amountText: string,
  patience: Patience = {},
): Promise<SolanaPlan> {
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
  const asked = patient(read, patience);
  const destination = await solanaDestination(asked, to.trim(), found.token.address);
  const instructions = solanaWithdrawal({
    programId: found.network.programId,
    owner,
    index: found.index,
    mint: found.token.address,
    destination,
    amount,
  });
  const balance = (
    (await asked('getBalance', [owner, { commitment: 'confirmed' }])) as { value?: unknown } | null
  )?.value;
  if (typeof balance !== 'number' || !Number.isSafeInteger(balance) || balance < 0) {
    throw new Error('The node gave an answer that is not a number');
  }
  const transaction = await solanaTransaction(asked, owner, instructions);
  let charge: SolanaNetworkCharge;
  try {
    charge = await solanaNetworkCharge(asked, transaction);
  } catch (error) {
    // The trial run fails for a wallet without SOL before it says anything else.
    if (balance === 0) {
      throw new Error(
        'Your wallet holds no SOL. The network’s charge is paid in SOL from your own wallet: ' +
          'add some first',
        { cause: error },
      );
    }
    throw error;
  }
  return {
    found,
    owner,
    to: to.trim(),
    amount,
    instructions,
    createsTokenAccount: transaction.createsTokenAccount,
    charge,
    coin: BigInt(balance),
  };
}

/**
 * Has the user's wallet carry the plan out and reports each change. The transaction is built
 * afresh on the network's newest block, because a Solana transaction is accepted for about a
 * minute only. Returns whether the network carried it out; throws when the user declines.
 */
export async function solanaCarryOut(
  wallet: SolanaWallet,
  read: ReadNode,
  plan: SolanaPlan,
  what: string,
  report: (progress: Progress) => void,
  options: {
    readonly pauseMs?: number;
    readonly wait?: (milliseconds: number) => Promise<void>;
  } = {},
): Promise<boolean> {
  const asked = patient(read, options.wait ? { wait: options.wait } : {});
  report({ step: 1, of: 1, what, state: 'asking' });
  const transaction = await solanaTransaction(asked, plan.owner, plan.instructions);
  const id = await wallet.send(transaction);
  report({ step: 1, of: 1, what, state: 'sent', id });
  const outcome = await untilDecided(
    async () => {
      const statuses = (await read('getSignatureStatuses', [[id]])) as {
        value?: ({ err?: unknown; confirmationStatus?: unknown } | null)[];
      } | null;
      const status = statuses?.value?.[0];
      if (status && status.confirmationStatus !== 'processed') return status.err === null;
      // Not seen yet. Once the network has passed the last block it could be in, it never will be.
      const height = await read('getBlockHeight', [{ commitment: 'confirmed' }]);
      if (typeof height === 'number' && BigInt(height) > transaction.lastValidBlockHeight) {
        return false;
      }
      return undefined;
    },
    { pauseMs: options.pauseMs ?? 1000, ...(options.wait ? { wait: options.wait } : {}) },
  );
  report({ step: 1, of: 1, what, state: outcome ? 'done' : 'failed', id });
  return outcome;
}

/**
 * What a Solana wallet may add by itself, which the page cannot know beforehand: a small charge
 * to have the transaction served sooner. The wallet shows the final figure before the user signs.
 */
export const PRIORITY_NOTE =
  'Your wallet may add a small charge of its own to have the transaction served sooner; it ' +
  'shows the final figure before you sign.';

/** A connected wallet on Solana, with the node the page reads, as the screen uses it. */
export function solanaSession(
  wallet: SolanaWallet,
  read: ReadNode,
  network: SolanaNetworkSettings,
  owner: string,
): Session {
  const found = new Map<Found, SolanaFound>();
  const plans = new Map<Plan, SolanaPlan>();
  const sol = (lamports: bigint): string => `${formatAmount(lamports, network.coin.decimals)} SOL`;
  return {
    owner,
    look: async () => {
      found.clear();
      return (await solanaLook(read, network, owner)).map((entry) => {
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
      const plan = await solanaPlan(read, owner, entry, to, amountText);
      const shownPlan: Plan = {
        found: shown,
        to: plan.to,
        amount: plan.amount,
        asks: [
          plan.createsTokenAccount
            ? `Open a place for ${entry.token.symbol} at ${plan.to} (it never held any) and move the funds from receive address ${entry.address} there`
            : `Move the funds from receive address ${entry.address} to ${plan.to}`,
        ],
        charge: plan.charge.charge,
        notes: [
          ...(plan.createsTokenAccount
            ? [
                `Of this, ${sol(plan.charge.deposit)} is the deposit the network keeps for the ` +
                  `destination’s new place for ${entry.token.symbol}; it stays with that wallet.`,
              ]
            : []),
          // Seen with Phantom on 2026-12-03: it added 0.000075 SOL to be served sooner.
          PRIORITY_NOTE,
        ],
        coin: plan.coin,
      };
      plans.set(shownPlan, plan);
      return shownPlan;
    },
    carryOut: async (shownPlan, report) => {
      const plan = plans.get(shownPlan);
      if (!plan) throw new Error('Work the withdrawal out again first');
      return solanaCarryOut(wallet, read, plan, shownPlan.asks[0] ?? '', report);
    },
  };
}

/** A Solana wallet the browser offers, with the node the page reads. */
export function solanaWalletChoice(
  offered: StandardWallet,
  network: SolanaNetworkSettings,
  send: typeof fetch,
): WalletChoice {
  return {
    // The name is the wallet's own word for itself: shown as text, and not at any length.
    name: offered.name.slice(0, 40),
    connect: async (nodeAddress) => {
      const read = solanaNode(nodeAddress, send);
      const wallet = solanaWallet(offered, network.chain);
      return solanaSession(wallet, read, network, await wallet.connect());
    },
  };
}
