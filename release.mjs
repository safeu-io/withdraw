/**
 * Builds the page of the release this repository holds and checks that it is, byte for byte,
 * the page SafeU built and tried with real wallets: its SHA-256 fingerprint must be the one in
 * RELEASE.json. It also works out the page's address on IPFS (ipfs.mjs), which must be the
 * one in RELEASE.json, and writes the page as an archive that puts it there.
 *
 *   pnpm build        writes site/index.html, site/RELEASE.json and site/SHA256SUMS.txt,
 *                     and ipfs/page.car with ipfs/ADDRESS.txt
 */
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';
import { pageOnIpfs } from './ipfs.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const record = readFileSync(join(here, 'RELEASE.json'));
const release = JSON.parse(record.toString('utf8'));

// The build takes the release's name and its set of contracts from here, and nothing else
// from the machine it runs on.
const env = {
  ...process.env,
  SCFU_WITHDRAW_ENVIRONMENT: release.environment,
  SCFU_WITHDRAW_RELEASE: release.release,
};
delete env.SCFU_WITHDRAW_SOLANA_NODE;
execFileSync('pnpm', ['-r', 'run', 'build'], {
  cwd: here,
  env,
  stdio: 'inherit',
  shell: process.platform === 'win32',
});

const page = readFileSync(join(here, 'apps/withdraw/dist/site/index.html'));
const fingerprint = createHash('sha256').update(page).digest('hex');
if (fingerprint !== release.page.sha256) {
  process.stderr.write(
    `The page built here has the SHA-256 fingerprint\n  ${fingerprint}\n` +
      `but release ${release.release} has\n  ${release.page.sha256}\n` +
      'They must be the same. Nothing was written to site/.\n',
  );
  process.exit(1);
}

const onIpfs = pageOnIpfs(page);
if (onIpfs.address !== release.page.ipfs) {
  process.stderr.write(
    `The page's address on IPFS, worked out here, is\n  ${onIpfs.address}\n` +
      `but release ${release.release} has\n  ${String(release.page.ipfs)}\n` +
      'They must be the same. Nothing was written.\n',
  );
  process.exit(1);
}

const site = join(here, 'site');
rmSync(site, { recursive: true, force: true });
mkdirSync(site);
writeFileSync(join(site, 'index.html'), page);
writeFileSync(join(site, 'RELEASE.json'), record);
writeFileSync(join(site, 'SHA256SUMS.txt'), `${fingerprint}  index.html\n`);
const ipfs = join(here, 'ipfs');
rmSync(ipfs, { recursive: true, force: true });
mkdirSync(ipfs);
writeFileSync(join(ipfs, 'page.car'), onIpfs.car);
writeFileSync(join(ipfs, 'ADDRESS.txt'), `${onIpfs.address}\n`);
process.stdout.write(
  `Release ${release.release}: the page built here is the released one (SHA-256 ${fingerprint}). It is in site/.\n` +
    `Its address on IPFS is ${onIpfs.address}; ipfs/page.car holds it ready to be put there.\n`,
);
