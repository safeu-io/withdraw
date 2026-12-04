import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  evmReceiveAddressOf,
  solanaReceiveAddressOf,
  solanaTokenAccountOf,
  tronAccountOf,
  tronReceiveAddressOf,
} from '../src/index.js';
import { firstReceiveAddresses } from '../src/first-addresses.js';
import { pageSettings } from '../src/page/settings.js';

const record = (path: string): unknown =>
  JSON.parse(readFileSync(new URL(`../../../contracts/${path}`, import.meta.url), 'utf8'));

/** The staging release, from the deployment records, as the page is built for it. */
const settings = pageSettings('staging', 'test', {
  evm: {
    ethereum: record('evm/deployments/staging/1.json'),
    bnb: record('evm/deployments/staging/56.json'),
    base: record('evm/deployments/staging/8453.json'),
    arbitrum: record('evm/deployments/staging/42161.json'),
  },
  tron: record('tron/deployments/staging/tron.json'),
  solana: {
    record: record('solana/deployments/staging/solana.json'),
    defaultNode: 'https://solana-rpc.publicnode.com',
  },
});
// Public addresses of the well-known test words; nothing of value was ever behind them.
const wallet = {
  evm: '0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266',
  tron: 'TZ6Vduzq7sdfnZE4TymYf5bm2UCXtE1CUJ',
  solana: 'oeYf6KAJkLYhBuR8CiGc6L4D4Xtfepr85fuDgA9kq96',
};

describe('where a wallet’s first receive address is on every network', () => {
  it('gives receive address number 1 on all six networks, as the page works it out', () => {
    const found = firstReceiveAddresses(settings, wallet);
    expect(found.map((entry) => entry.network)).toEqual([
      'Tron',
      'Ethereum',
      'BNB Chain',
      'Base',
      'Arbitrum',
      'Solana',
    ]);
    const { tron, solana } = settings;
    if (!tron || !solana) throw new Error('The release covers Tron and Solana');
    expect(found[0]?.receiveAddress).toBe(tronReceiveAddressOf(tron.contracts, wallet.tron, 0n));
    expect(found[0]?.notes[0]).toContain(tronAccountOf(tron.contracts, wallet.tron));
    for (const [position, network] of settings.evm.entries()) {
      expect(found[position + 1]?.receiveAddress).toBe(
        evmReceiveAddressOf(network.contracts, wallet.evm, 0n),
      );
    }
    const onSolana = solanaReceiveAddressOf(solana.programId, wallet.solana, 0n);
    expect(found[5]?.receiveAddress).toBe(onSolana);
    expect(found[5]?.tokens).toEqual(solana.tokens.map((token) => token.symbol));
    for (const token of solana.tokens) {
      expect(found[5]?.notes.join('\n')).toContain(solanaTokenAccountOf(onSolana, token.address));
    }
    // The same contracts on the four Ethereum-type networks give the same address on each.
    expect(new Set(found.slice(1, 5).map((entry) => entry.receiveAddress)).size).toBe(1);
  });

  it('covers only the networks whose address was given, and refuses an address of another kind', () => {
    expect(firstReceiveAddresses(settings, { tron: wallet.tron }).map((e) => e.network)).toEqual([
      'Tron',
    ]);
    expect(firstReceiveAddresses(settings, {})).toEqual([]);
    expect(() => firstReceiveAddresses(settings, { evm: wallet.tron })).toThrow(/not an address/);
    expect(() => firstReceiveAddresses(settings, { tron: wallet.evm })).toThrow(
      /not a Tron address/,
    );
    expect(() => firstReceiveAddresses(settings, { solana: wallet.evm })).toThrow(
      /not a Solana address/,
    );
  });
});
