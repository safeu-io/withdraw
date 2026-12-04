/**
 * What the page needs of any network, whatever kind it is: a wallet to connect, a look at what
 * the user's SCFU addresses hold, a withdrawal worked out and priced, and the wallet carrying it
 * out. The screen (app.ts) knows only this; each kind of network supplies it in its own way.
 */
import type { PageToken } from './settings.js';

/** A network as the screen shows it. */
export interface NetworkFace {
  readonly id: string;
  readonly name: string;
  /** The network's own coin, which pays its charges. */
  readonly coin: { readonly symbol: string; readonly decimals: number };
  /** Where a transaction can be looked up; its id is appended. */
  readonly explorerTxUrl: string;
  /** What an address on this network begins like, for the empty destination field. */
  readonly addressHint: string;
  /** A wallet many people use on this network, named when the browser offers none. */
  readonly walletExample: string;
  /**
   * Set where the wallet does not read the network for the page (Solana): the address of the
   * node the page asks unless the user names another.
   */
  readonly node?: string;
}

/** Funds found in one place that belongs to the user. */
export interface Found {
  /** The place in words: "Receive address number 1", "Your SafeU account". */
  readonly where: string;
  readonly address: string;
  readonly token: PageToken;
  /** In the token's smallest unit. */
  readonly amount: bigint;
}

/** A withdrawal worked out and priced, before the user's wallet is asked for anything. */
export interface Plan {
  readonly found: Found;
  /** Where the funds go. */
  readonly to: string;
  /** In the token's smallest unit. */
  readonly amount: bigint;
  /** What the wallet will ask the user to sign, in order and in words. */
  readonly asks: readonly string[];
  /** About what the network will take, in its coin's smallest unit. */
  readonly charge: bigint;
  /** Further sentences about the charge, for the summary. */
  readonly notes: readonly string[];
  /** What the user's wallet holds of the network's coin. */
  readonly coin: bigint;
}

/** Where a withdrawal stands, for the screen. */
export interface Progress {
  /** Which of the wallet's transactions, from 1. */
  readonly step: number;
  readonly of: number;
  readonly what: string;
  /**
   * `asking`: the wallet is showing it to the user. `sent`: the user agreed and the network has
   * it. `done`: the network carried it out. `failed`: the network refused it.
   */
  readonly state: 'asking' | 'sent' | 'done' | 'failed';
  /** The transaction's id, once it was sent. */
  readonly id?: string;
}

/** A connected wallet on one network. */
export interface Session {
  /** The user's own address on this network. */
  readonly owner: string;
  /** What the user's SCFU addresses on this network hold. */
  look(): Promise<readonly Found[]>;
  /**
   * Works out the withdrawal of `amountText` (as the user typed it) from `found` to `to`.
   * Throws, in words for the user, when it cannot be done as asked.
   */
  plan(found: Found, to: string, amountText: string): Promise<Plan>;
  /**
   * Has the wallet carry the plan out and reports each change. Returns whether all of it was
   * carried out; throws when the user declines or the wallet fails.
   */
  carryOut(plan: Plan, report: (progress: Progress) => void): Promise<boolean>;
}

/** A wallet the browser offers for a network, by the name it gives itself. */
export interface WalletChoice {
  readonly name: string;
  /**
   * Asks the wallet for the user's account on that network (the wallet asks the user). `node`
   * is the address of the node the page asks itself, on a network that needs one: what stands
   * in the field at the moment the user connects.
   */
  connect(node: string): Promise<Session>;
}

/** The user said no in their wallet. */
export class DeclinedInWallet extends Error {
  override readonly name = 'DeclinedInWallet';
  constructor() {
    super('You declined in your wallet. Nothing was sent');
  }
}

/** The wallet did not answer in time. */
export class WalletSilent extends Error {
  override readonly name = 'WalletSilent';
}

/**
 * How long the page waits for a wallet to answer the question which account to use. A wallet
 * that shows its window answers within this; one that never answers would otherwise leave the
 * page waiting without a word.
 */
export const WALLET_ANSWER_MS = 90_000;

/**
 * `answer`, unless it takes longer than `ms`: then a `WalletSilent` error that says what to do.
 * The wallet's own answer, should it come later, is not used.
 */
export function withinDeadline<Answer>(
  answer: Promise<Answer>,
  ms: number,
  wallet: string,
  fromFile: boolean,
): Promise<Answer> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => {
      reject(
        new WalletSilent(
          `${wallet} did not answer. Open the wallet, unlock it, and try again.` +
            (fromFile
              ? ' Some wallets do not answer a page opened from a file on your computer: if it ' +
                'stays silent, open this page from its web address instead.'
              : ''),
        ),
      );
    }, ms);
  });
  return Promise.race([answer, deadline]).finally(() => {
    clearTimeout(timer);
  });
}

/** Follows a sent transaction until the network has decided, looking every `pauseMs`. */
export async function untilDecided(
  outcome: () => Promise<boolean | undefined>,
  options: {
    /** The pause between two looks, in milliseconds. Default 2000. */
    readonly pauseMs?: number;
    readonly wait?: (milliseconds: number) => Promise<void>;
  } = {},
): Promise<boolean> {
  const pauseMs = options.pauseMs ?? 2000;
  const wait =
    options.wait ??
    ((milliseconds: number) => new Promise<void>((resolve) => setTimeout(resolve, milliseconds)));
  for (;;) {
    let decided: boolean | undefined;
    try {
      decided = await outcome();
    } catch {
      // The node did not answer this time; the transaction is on its way regardless.
      decided = undefined;
    }
    if (decided !== undefined) return decided;
    await wait(pauseMs);
  }
}
