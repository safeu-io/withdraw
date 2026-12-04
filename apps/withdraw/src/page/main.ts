/**
 * Where the page starts in a browser: it collects the wallets the browser offers and hands
 * them to the page. Wallets announce themselves to a page that asks (the standards "EIP-6963"
 * for the Ethereum-type networks, "TIP-6963" for Tron and the "Wallet Standard" for Solana); an
 * older wallet is found where such wallets have always put themselves.
 */
import { startPage } from './app.js';
import { evmWalletChoice } from './evm-flow.js';
import type { WalletProvider } from './evm-wallet.js';
import type { WalletChoice } from './session.js';
import type { PageSettings } from './settings.js';
import { solanaWalletChoice } from './solana-flow.js';
import { servesSolana } from './solana-wallet.js';
import type { StandardWallet } from './solana-wallet.js';
import { tronWalletChoice } from './tron-flow.js';
import type { TronProvider } from './tron-wallet.js';

/** Fixed into the page when it is built (build-page.mjs). */
declare const __SCFU_WITHDRAW_SETTINGS__: PageSettings;
const settings = __SCFU_WITHDRAW_SETTINGS__;

interface Announced<Provider> {
  readonly name: string;
  readonly provider: Provider;
}

const canBeAsked = (value: unknown): value is { request: unknown } =>
  typeof value === 'object' &&
  value !== null &&
  typeof (value as { request?: unknown }).request === 'function';

const evmWallets = new Map<string, Announced<WalletProvider>>();
const tronWallets = new Map<string, Announced<TronProvider>>();
const solanaWallets = new Set<StandardWallet>();

/** The wallets for the Ethereum-type networks, or for Tron, that the browser offers now. */
function announced<Provider>(
  wallets: ReadonlyMap<string, Announced<Provider>>,
  older: unknown,
): readonly Announced<Provider>[] {
  if (wallets.size > 0) return [...wallets.values()];
  return canBeAsked(older)
    ? [{ name: 'the wallet in this browser', provider: older as Provider }]
    : [];
}

function wallets(networkId: string): readonly WalletChoice[] {
  const places = window as { ethereum?: unknown; tron?: unknown; tronLink?: unknown };
  const { tron, solana } = settings;
  if (tron?.id === networkId) {
    return announced(tronWallets, places.tron ?? places.tronLink).map(({ name, provider }) =>
      tronWalletChoice(name, provider, tron),
    );
  }
  if (solana?.id === networkId) {
    return [...solanaWallets]
      .filter((wallet) => servesSolana(wallet, solana.chain))
      .map((wallet) =>
        solanaWalletChoice(wallet, solana, (input, init) => window.fetch(input, init)),
      );
  }
  const network = settings.evm.find((candidate) => candidate.id === networkId);
  if (!network) return [];
  return announced(evmWallets, places.ethereum).map(({ name, provider }) =>
    evmWalletChoice(name, provider, network),
  );
}

/**
 * Shown inside another site's page (a frame), the page does nothing: that site could cover it
 * and have the user press what they do not see. A host that can, also tells the browser never
 * to show the page in a frame; a host that cannot (GitHub Pages) leaves this as the guard.
 */
const framed = window.top !== window.self;

const root = document.getElementById('app');
if (root && framed) {
  const notice = document.createElement('p');
  notice.className = 'warning';
  notice.textContent =
    'This page does not work inside another page. Open it at its own address, in a tab of its own.';
  root.append(notice);
} else if (root) {
  const page = startPage(root, settings, wallets);
  /** Notes a wallet that announced itself, and draws the page again. */
  const listen = <Provider>(event: string, into: Map<string, Announced<Provider>>): void => {
    window.addEventListener(event, (announcement) => {
      const detail = (announcement as CustomEvent<unknown>).detail as {
        info?: { uuid?: unknown; name?: unknown };
        provider?: unknown;
      } | null;
      const { uuid, name } = detail?.info ?? {};
      if (typeof uuid !== 'string' || typeof name !== 'string' || !canBeAsked(detail?.provider)) {
        return;
      }
      // The name is the wallet's own word for itself: shown as text, and not at any length.
      into.set(uuid, { name: name.slice(0, 40), provider: detail.provider as Provider });
      page.redraw();
    });
  };
  // TronLink says when it has finished starting on the page; it announces itself only then.
  window.addEventListener('tronLink#initialized', () => {
    window.dispatchEvent(new Event('TIP6963:requestProvider'));
    page.redraw();
  });
  listen('eip6963:announceProvider', evmWallets);
  listen('TIP6963:announceProvider', tronWallets);
  window.dispatchEvent(new Event('eip6963:requestProvider'));
  window.dispatchEvent(new Event('TIP6963:requestProvider'));

  if (settings.solana) {
    // Solana's wallets register themselves with the page: those already there when the page
    // says it is ready, and those that arrive later.
    const api = Object.freeze({
      register: (...registered: unknown[]): (() => void) => {
        for (const wallet of registered) {
          const { name, chains, features } = (wallet ?? {}) as Partial<StandardWallet>;
          if (typeof name === 'string' && Array.isArray(chains) && typeof features === 'object') {
            solanaWallets.add(wallet as StandardWallet);
          }
        }
        page.redraw();
        return () => undefined;
      },
    });
    window.addEventListener('wallet-standard:register-wallet', (event) => {
      const callback = (event as CustomEvent<unknown>).detail;
      if (typeof callback === 'function') (callback as (given: typeof api) => void)(api);
    });
    window.dispatchEvent(new CustomEvent('wallet-standard:app-ready', { detail: api }));
  }
}
