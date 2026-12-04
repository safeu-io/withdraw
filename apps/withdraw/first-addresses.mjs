/**
 * Prints where a wallet's first receive address is on every network, from the wallet's public
 * addresses (runbook 016). Nothing secret is taken or needed, and nothing is asked of any network.
 *
 *   node first-addresses.mjs --evm 0x… --tron T… --solana …
 *
 * `SCFU_WITHDRAW_ENVIRONMENT` chooses the set of contracts (default `staging`). Build the
 * package first (`pnpm --filter @scfu/withdraw build`).
 */
import process from 'node:process';
import { parseArgs } from 'node:util';
import { settingsFromRecords } from './build-page.mjs';

const { values } = parseArgs({
  options: { evm: { type: 'string' }, tron: { type: 'string' }, solana: { type: 'string' } },
});
if (values.evm === undefined && values.tron === undefined && values.solana === undefined) {
  process.stderr.write('Give at least one of --evm, --tron, --solana (public addresses)\n');
  process.exit(2);
}
const environment = process.env.SCFU_WITHDRAW_ENVIRONMENT ?? 'staging';
const { firstReceiveAddresses } = await import('./dist/first-addresses.js');
const settings = await settingsFromRecords(environment, 'addresses');
process.stdout.write(`Receive address number 1 on SafeU’s ${environment} contracts:\n\n`);
for (const entry of firstReceiveAddresses(settings, values)) {
  process.stdout.write(`${entry.network} (${entry.tokens.join(', ')}): ${entry.receiveAddress}\n`);
  for (const note of entry.notes) process.stdout.write(`  ${note}\n`);
}
