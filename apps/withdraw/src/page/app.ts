/**
 * The page itself: what the user sees and presses (docs/02-architecture.md §3.5).
 *
 * It is drawn from one small record of where the user is. Every text that comes from outside
 * (a wallet's name, an address, an error) is put on the page as text, never as markup. There
 * is no field for a recovery phrase: the user's wallet holds the key and does the signing.
 *
 * The screen knows nothing of how a kind of network works. It is handed the networks, the
 * wallets the browser offers for each, and for a connected wallet a `Session` (session.ts).
 */
import { formatAmount } from '@scfu/chains';
import { DeclinedInWallet, WALLET_ANSWER_MS, withinDeadline } from './session.js';
import type { Found, NetworkFace, Plan, Progress, Session, WalletChoice } from './session.js';
import type { PageSettings } from './settings.js';
import { networkFaces } from './settings.js';

interface State {
  network: NetworkFace | undefined;
  /** The address of the node the page asks itself, where a network needs one. */
  node: string;
  walletName: string | undefined;
  session: Session | undefined;
  found: readonly Found[] | undefined;
  chosen: Found | undefined;
  to: string;
  amount: string;
  plan: Plan | undefined;
  progress: Progress[];
  /**
   * `true` when all of it was carried out, `false` when the network refused a part, `'partly'`
   * when it stopped after a part of it had gone through (the wallet failed or the user declined).
   */
  finished: boolean | 'partly' | undefined;
  /** What the page is waiting for, in words. */
  busy: string | undefined;
  error: string | undefined;
}

type Child = Node | string | undefined | false;

function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  attributes: Readonly<Record<string, string>> = {},
  ...children: Child[]
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  for (const [name, value] of Object.entries(attributes)) node.setAttribute(name, value);
  for (const child of children) {
    if (child !== undefined && child !== false) node.append(child);
  }
  return node;
}

/** A button. `spoken` says more than the label where several buttons carry the same label. */
function button(
  label: string,
  action: () => void,
  kind = 'plain',
  spoken?: string,
): HTMLButtonElement {
  const node = el('button', { type: 'button', class: kind }, label);
  if (spoken !== undefined) node.setAttribute('aria-label', spoken);
  node.addEventListener('click', action);
  return node;
}

/** An address or id in full, in a form that is easy to compare character by character. */
const exact = (value: string): HTMLElement => el('code', { class: 'exact' }, value);

/**
 * An amount of a network's coin for reading: six decimal places, rounded up so that the page
 * never shows a charge as less than it is.
 */
export function roundedUp(value: bigint, decimals: number): string {
  const places = 6;
  if (decimals <= places) return formatAmount(value, decimals);
  const unit = 10n ** BigInt(decimals - places);
  return formatAmount(((value + unit - 1n) / unit) * unit, decimals);
}

/**
 * What a wallet said went wrong, when it said it in its own way. Wallets hand their errors to a
 * page as plain values (an object with a message, or just a text), not as errors of the page's
 * own kind: in the real-wallet test of 2026-12-03 the page therefore showed "Something went
 * wrong" and the wallet's reason was lost. It is somebody else's text: shortened, and put on
 * the page as text like everything else.
 */
function saidByWallet(error: unknown): string | undefined {
  const said =
    typeof error === 'string'
      ? error
      : typeof error === 'object' && error !== null
        ? (error as { message?: unknown }).message
        : undefined;
  if (typeof said !== 'string') return undefined;
  const text = said.replace(/\s+/g, ' ').trim();
  if (text === '') return undefined;
  return text.length > 300 ? `${text.slice(0, 300)}…` : text;
}

/** What went wrong, without a word on what was or was not sent. */
function reason(error: unknown): string {
  if (error instanceof DeclinedInWallet) return 'You declined in your wallet';
  if (error instanceof Error && error.message !== '') return error.message;
  const said = saidByWallet(error);
  return said === undefined ? 'Something went wrong' : `Your wallet answered: “${said}”`;
}

/**
 * What the user is told about risk and liability, on the page's face (decision D146; the
 * public repository's DISCLAIMER.md is the long form).
 */
export const RISK_NOTICE =
  'Use at your own risk. This page is a free tool, provided as it is, without any warranty. ' +
  'You approve every transaction yourself in your wallet, and a transaction on a blockchain ' +
  'cannot be taken back: check the address and the amount before you sign. As far as the law ' +
  'allows, Auremont Advisory Ltd (SafeU) is not liable for any loss from using this page or ' +
  'its code.';

/** What went wrong in a step that sent nothing, in words for the user. */
export const words = (error: unknown): string =>
  error instanceof Error && error.message !== ''
    ? error.message
    : `${reason(error)}. Nothing was sent`;

/**
 * Starts the page inside `root`. `wallets` lists the wallets the browser offers for a network
 * at this moment; it is asked again whenever the page is drawn, because wallets announce
 * themselves a moment after a page opens.
 */
export function startPage(
  root: HTMLElement,
  settings: PageSettings,
  wallets: (networkId: string) => readonly WalletChoice[],
): { redraw(): void } {
  const networks = networkFaces(settings);
  /** Whether the page was opened from a file on the computer, which some wallets do not serve. */
  const fromFile = window.location.protocol === 'file:';
  /** Nothing chosen or found beyond the network and the wallet. */
  const nothingYet = {
    found: undefined,
    chosen: undefined,
    plan: undefined,
    progress: [],
    finished: undefined,
  } satisfies Partial<State>;
  let state: State = {
    network: undefined,
    node: '',
    walletName: undefined,
    session: undefined,
    to: '',
    amount: '',
    busy: undefined,
    error: undefined,
    ...nothingYet,
  };

  const set = (change: Partial<State>): void => {
    state = { ...state, ...change };
    draw();
  };
  /** Runs one step: says what is being waited for, and shows what went wrong in words. */
  const run = (busy: string, step: () => Promise<Partial<State>>): void => {
    set({ busy, error: undefined });
    step().then(
      (change) => {
        set({ ...change, busy: undefined });
      },
      (error: unknown) => {
        set({ busy: undefined, error: words(error) });
      },
    );
  };

  const pickNetwork = (network: NetworkFace): void => {
    set({
      network,
      node: network.node ?? '',
      walletName: undefined,
      session: undefined,
      error: undefined,
      ...nothingYet,
    });
  };

  const connect = (network: NetworkFace, choice: WalletChoice): void => {
    run(`Waiting for ${choice.name}: choose the account in your wallet`, async () => {
      const session = await withinDeadline(
        choice.connect(state.node),
        WALLET_ANSWER_MS,
        choice.name,
        fromFile,
      );
      // Shown as connected at once; the look at the network follows.
      set({
        session,
        walletName: choice.name,
        busy: `Looking at your addresses on ${network.name}`,
      });
      return { ...nothingYet, found: await session.look() };
    });
  };

  const look = (network: NetworkFace): void => {
    const { session } = state;
    if (!session) return;
    run(`Looking at your addresses on ${network.name}`, async () => ({
      ...nothingYet,
      found: await session.look(),
    }));
  };

  const choose = (found: Found): void => {
    set({
      ...nothingYet,
      found: state.found,
      chosen: found,
      amount: formatAmount(found.amount, found.token.decimals),
      error: undefined,
    });
  };

  const workOut = (): void => {
    const { session, chosen, to, amount } = state;
    if (!session || !chosen) return;
    run('Asking the network what this will cost', async () => ({
      plan: await session.plan(chosen, to, amount),
      progress: [],
      finished: undefined,
    }));
  };

  const carryOut = (): void => {
    const { session, plan } = state;
    if (!session || !plan) return;
    run('Waiting for your wallet and the network', async () => {
      const progress: Progress[] = [];
      let finished: boolean;
      try {
        finished = await session.carryOut(plan, (latest) => {
          progress[latest.step - 1] = latest;
          set({ progress: [...progress] });
        });
      } catch (error) {
        // Nothing went through: what was worked out still fits, and the step says why it stopped.
        if (!progress.some((step) => step.state === 'done')) throw error;
        // A part went through, so what was found and worked out no longer fits the network
        // (real-wallet test on Ethereum, 2026-12-03: the first of two transactions was done,
        // the wallet failed at the second, and the page said "Nothing was sent").
        return {
          finished: 'partly',
          found: undefined,
          chosen: undefined,
          plan: undefined,
          error: reason(error),
        };
      }
      // What was found has changed: it is read again before another withdrawal.
      return { finished, found: undefined, chosen: finished ? undefined : state.chosen };
    });
  };

  function networkSection(): HTMLElement {
    return el(
      'section',
      {},
      el('h2', {}, '1. Network'),
      el('p', {}, 'Each network is looked at on its own. Choose where the funds are.'),
      el(
        'div',
        { class: 'choices' },
        ...networks.map((network) =>
          button(
            network.name,
            () => {
              pickNetwork(network);
            },
            state.network?.id === network.id ? 'chosen' : 'plain',
          ),
        ),
      ),
    );
  }

  function walletSection(network: NetworkFace): HTMLElement {
    const section = el('section', {}, el('h2', {}, '2. Your wallet'));
    if (state.session) {
      section.append(
        el('p', {}, `Connected through ${state.walletName ?? 'your wallet'}. Your address:`),
        exact(state.session.owner),
      );
      return section;
    }
    if (network.node !== undefined) {
      const node = el('input', {
        id: 'node',
        type: 'text',
        autocomplete: 'off',
        spellcheck: 'false',
      });
      node.value = state.node;
      node.addEventListener('input', () => {
        state = { ...state, node: node.value };
      });
      section.append(
        el(
          'p',
          {},
          `On ${network.name} a wallet does not read the network for a page, so this page asks ` +
            'a public node itself. It asks only what is at your SafeU addresses and what a ' +
            'withdrawal will cost; your key stays in your wallet.',
        ),
        el('label', { for: 'node' }, `The ${network.name} node to ask (you may give another)`),
        node,
      );
    }
    if (fromFile && network.id === 'tron') {
      section.append(
        el(
          'p',
          { class: 'warning' },
          'This page was opened from a file on your computer. TronLink may not answer such a ' +
            'page. If nothing happens when you connect, open this page from its web address.',
        ),
      );
    }
    const offered = wallets(network.id);
    if (offered.length === 0) {
      section.append(
        el(
          'p',
          {},
          `No wallet for ${network.name} was found in this browser. Open this page in the ` +
            `browser that has your wallet (${network.walletExample}, for example) with your ` +
            'recovery phrase already in it.',
        ),
        button('Look again', draw),
      );
      return section;
    }
    section.append(
      el('p', {}, 'Use the wallet that holds the recovery phrase of your SafeU wallet.'),
      el(
        'div',
        { class: 'choices' },
        ...offered.map((choice) =>
          button(
            `Connect ${choice.name}`,
            () => {
              connect(network, choice);
            },
            'main',
          ),
        ),
      ),
    );
    return section;
  }

  function foundSection(network: NetworkFace, found: readonly Found[]): HTMLElement {
    const section = el('section', {}, el('h2', {}, `3. What was found on ${network.name}`));
    if (found.length === 0) {
      section.append(
        el(
          'p',
          {},
          `Nothing was found on ${network.name}. The page worked out your SafeU addresses from ` +
            'your own address and looked at each of them. What is in your own address itself is ' +
            'already in your wallet: this page is not needed for it. If you have just taken ' +
            'funds out with this page, that is why nothing is left here: they are at the ' +
            'address you gave.',
        ),
      );
    }
    for (const entry of found) {
      section.append(
        el(
          'div',
          { class: state.chosen === entry ? 'found picked' : 'found' },
          el(
            'p',
            { class: 'amount' },
            `${formatAmount(entry.amount, entry.token.decimals)} ${entry.token.symbol}`,
          ),
          el('p', {}, `${entry.where}:`),
          exact(entry.address),
          button(
            'Take this out',
            () => {
              choose(entry);
            },
            'main',
            `Take out the ${entry.token.symbol} at ${entry.where}`,
          ),
        ),
      );
    }
    section.append(
      button('Look again', () => {
        look(network);
      }),
    );
    return section;
  }

  function destinationSection(network: NetworkFace, chosen: Found): HTMLElement {
    const to = el('input', {
      id: 'to',
      type: 'text',
      autocomplete: 'off',
      spellcheck: 'false',
      placeholder: network.addressHint,
    });
    to.value = state.to;
    to.addEventListener('input', () => {
      state = { ...state, to: to.value };
    });
    const amount = el('input', {
      id: 'amount',
      type: 'text',
      inputmode: 'decimal',
      autocomplete: 'off',
    });
    amount.value = state.amount;
    amount.addEventListener('input', () => {
      state = { ...state, amount: amount.value };
    });
    return el(
      'section',
      {},
      el('h2', {}, '4. Where to'),
      el('label', { for: 'to' }, `The address on ${network.name} that should get the funds`),
      to,
      el('label', { for: 'amount' }, `How much, in ${chosen.token.symbol}`),
      amount,
      button('Work out what it costs', workOut, 'main'),
    );
  }

  function planSection(network: NetworkFace, plan: Plan): HTMLElement {
    const { token } = plan.found;
    const coin = (value: bigint): string =>
      `${roundedUp(value, network.coin.decimals)} ${network.coin.symbol}`;
    const section = el(
      'section',
      {},
      el('h2', {}, '5. Check, then sign in your wallet'),
      el('p', { class: 'amount' }, `${formatAmount(plan.amount, token.decimals)} ${token.symbol}`),
      el('p', {}, `from ${plan.found.where} to`),
      exact(plan.to),
      el(
        'p',
        {},
        plan.asks.length === 1
          ? 'Your wallet will ask you to sign one transaction:'
          : `Your wallet will ask you to sign ${String(plan.asks.length)} transactions, one after the other:`,
      ),
      el('ol', {}, ...plan.asks.map((ask) => el('li', {}, ask))),
      el(
        'p',
        {},
        [
          `The network will take about ${coin(plan.charge)} from your wallet for this.`,
          ...plan.notes,
          'SafeU takes nothing and is not involved.',
        ].join(' '),
      ),
    );
    if (plan.coin < plan.charge) {
      section.append(
        el(
          'p',
          { class: 'warning' },
          `Your wallet holds ${coin(plan.coin)}, which is less than that. The network’s charge ` +
            `is paid in ${network.coin.symbol} from your own wallet: add some before you go on.`,
        ),
      );
    }
    section.append(
      el(
        'p',
        {},
        'Compare the address with the one you mean, character by character. A transfer on the ' +
          'network cannot be taken back.',
      ),
      button('Ask my wallet to sign', carryOut, 'main'),
    );
    return section;
  }

  function progressSection(network: NetworkFace): HTMLElement {
    const said: Record<Progress['state'], string> = {
      // Once the page no longer waits, the wallet was asked and it went no further.
      asking: state.busy === undefined ? 'stopped here' : 'your wallet is asking you',
      sent: 'sent, waiting for the network',
      done: 'done',
      failed: 'refused by the network',
    };
    const section = el('section', {}, el('h2', {}, '6. What happened'));
    for (const step of state.progress) {
      const line = el('p', { class: `step ${step.state}` }, `${step.what}: ${said[step.state]}. `);
      if (step.id !== undefined) {
        line.append(
          el(
            'a',
            {
              href: `${network.explorerTxUrl}${step.id}`,
              target: '_blank',
              rel: 'noopener noreferrer',
            },
            'Look it up',
          ),
        );
      }
      section.append(line);
    }
    if (state.finished === true) {
      section.append(
        el('p', { class: 'done' }, 'Done. The funds are at the address you gave.'),
        button(`Look at ${network.name} again`, () => {
          look(network);
        }),
      );
    } else if (state.finished === 'partly') {
      section.append(
        el(
          'p',
          { class: 'warning' },
          'It stopped part of the way. What is marked done above went through and stays done; ' +
            'the funds are still at the receive address and are safe there. Look again to ' +
            'finish: it takes fewer transactions now.',
        ),
        button(`Look at ${network.name} again`, () => {
          look(network);
        }),
      );
    } else if (state.finished === false) {
      section.append(
        el(
          'p',
          { class: 'warning' },
          'The network refused a transaction, so the funds are still where they were. Look ' +
            'again and try once more.',
        ),
        button(`Look at ${network.name} again`, () => {
          look(network);
        }),
      );
    }
    return section;
  }

  function draw(): void {
    const { network } = state;
    const parts: Child[] = [
      el('h1', {}, 'Withdraw without SafeU'),
      el(
        'p',
        { class: 'lead' },
        'Takes your stablecoins out of your SafeU addresses with your own wallet. It needs ' +
          'nothing from SafeU: no account, no server, no fee.',
      ),
      el(
        'p',
        { class: 'notice' },
        'This page never asks for your recovery phrase and has no place to type one. If a page ' +
          'that looks like this one asks for your words, close it: it is a thief’s.',
      ),
      settings.environment === 'staging' &&
        el(
          'p',
          { class: 'warning' },
          'Test release: this page is for SafeU’s test contracts, not for the released wallet.',
        ),
      networkSection(),
    ];
    if (network) {
      parts.push(walletSection(network));
      if (state.found) parts.push(foundSection(network, state.found));
      if (state.chosen) parts.push(destinationSection(network, state.chosen));
      if (state.plan && state.progress.length === 0) parts.push(planSection(network, state.plan));
      if (state.progress.length > 0) parts.push(progressSection(network));
    }
    if (state.busy !== undefined) {
      // Reading a network through a wallet can take a good while; the first real test's remark
      // was that what was found "took time to show up" and the line saying so was missed.
      parts.push(
        el(
          'p',
          { class: 'busy', role: 'status' },
          el('span', { class: 'turning', 'aria-hidden': 'true' }),
          `${state.busy}. Please wait: this can take up to a minute.`,
        ),
      );
    }
    if (state.error !== undefined) {
      parts.push(el('p', { class: 'error', role: 'alert' }, state.error));
    }
    parts.push(
      el(
        'footer',
        {},
        el(
          'p',
          {},
          `Release ${settings.release}, for SafeU’s ${settings.environment} contracts. This page ` +
            'reads the network through your own wallet' +
            (settings.solana ? ' (on Solana: from the node named in step 2)' : '') +
            ' and sends nothing anywhere else.',
        ),
        el('p', {}, RISK_NOTICE),
        el(
          'details',
          {},
          el('summary', {}, 'The contracts this release is for'),
          ...settings.evm.map((evm) =>
            el('p', {}, `${evm.name}: `, exact(evm.contracts.forwarderFactory)),
          ),
          settings.tron &&
            el(
              'p',
              {},
              `${settings.tron.name}: `,
              exact(settings.tron.contracts.accountFactory),
              exact(settings.tron.contracts.forwarderFactory),
            ),
          settings.solana &&
            el('p', {}, `${settings.solana.name}: `, exact(settings.solana.programId)),
        ),
      ),
    );
    root.replaceChildren(...parts.filter((part): part is Node | string => Boolean(part)));
    // The line that says the page is working is brought into view.
    root.querySelector('.busy')?.scrollIntoView({ block: 'nearest' });
    // While the page waits for the wallet or the network, nothing else can be pressed.
    for (const control of root.querySelectorAll('button, input')) {
      (control as HTMLButtonElement | HTMLInputElement).disabled = state.busy !== undefined;
    }
  }

  draw();
  return { redraw: draw };
}
