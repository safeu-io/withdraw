import { describe, expect, it } from 'vitest';
import { TRON_CONNECTION_MS, tronWallet } from '../src/page/tron-wallet.js';
import type { TronProvider, TronWebLike } from '../src/page/tron-wallet.js';

const OWNER = 'TWHawVh7qNCcNvN3aQeuzguZBGJoCqJ2Cz';

/** A wallet's connection that names `address` and can do nothing else. */
function connectionOf(address: string | false): TronWebLike {
  const never = (): Promise<never> => Promise.reject(new Error('not used here'));
  return {
    defaultAddress: { base58: address },
    fullNode: { request: never },
    transactionBuilder: { triggerSmartContract: never },
    trx: { sign: never, sendRawTransaction: never },
  };
}

/**
 * How a real TronLink behaves when the user lets a page in (read from its code and seen on
 * 2026-12-03): it answers the page's question first, and hands over its connection a moment
 * later. Until then the place where the connection will be says `false`.
 */
describe('a Tron wallet that hands over its connection after its answer', () => {
  /** A clock the test moves: each wait passes at once and is counted. */
  function clock(): { wait: (ms: number) => Promise<void>; waited: () => number } {
    let waited = 0;
    return {
      wait: (ms) => {
        waited += ms;
        return Promise.resolve();
      },
      waited: () => waited,
    };
  }

  it('is waited for: the page takes the account when the connection arrives', async () => {
    const { wait, waited } = clock();
    const provider: { request: TronProvider['request']; tronWeb: TronWebLike | false } = {
      request: () => Promise.resolve([OWNER]),
      tronWeb: false,
    };
    const late = async (ms: number): Promise<void> => {
      await wait(ms);
      // First nothing, then a connection that names nobody yet, then the user's account.
      if (waited() === 300) provider.tronWeb = connectionOf(false);
      if (waited() === 500) provider.tronWeb = connectionOf(OWNER);
    };
    expect(await tronWallet(provider, { wait: late }).connect()).toBe(OWNER);
    expect(waited()).toBe(500);
  });

  it('takes the account at once when the connection is already there', async () => {
    const { wait, waited } = clock();
    const provider = { request: () => Promise.resolve([OWNER]), tronWeb: connectionOf(OWNER) };
    expect(await tronWallet(provider, { wait }).connect()).toBe(OWNER);
    expect(waited()).toBe(0);
  });

  it('is not waited for longer than the deadline, and then says so in words', async () => {
    const { wait, waited } = clock();
    const never = tronWallet({ request: () => Promise.resolve([]), tronWeb: false }, { wait });
    await expect(never.connect()).rejects.toThrow(/has not let this page in/);
    expect(waited()).toBe(TRON_CONNECTION_MS);
    // A connection that never names an account is not an account either.
    const nameless = tronWallet(
      { request: () => Promise.resolve([]), tronWeb: connectionOf(false) },
      { wait },
    );
    await expect(nameless.connect()).rejects.toThrow(/named no account/);
  });

  it('is not waited for at all when the user says no', async () => {
    const { wait, waited } = clock();
    const refusing = tronWallet(
      {
        request: () => Promise.reject(Object.assign(new Error('User rejected'), { code: 4001 })),
        tronWeb: false,
      },
      { wait },
    );
    await expect(refusing.connect()).rejects.toThrow(/You declined in your wallet/);
    expect(waited()).toBe(0);
  });
});
