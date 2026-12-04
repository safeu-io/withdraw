/**
 * Builds the withdrawal page: one HTML file with its script and styles inside it, and nothing
 * to load from anywhere (docs/02-architecture.md §3.5).
 *
 *   node build-page.mjs          writes dist/site/index.html
 *
 * What the page is for is fixed into it here: the networks and the addresses of SCFU's
 * contracts, taken from the records their deployments left in this repository.
 * `SCFU_WITHDRAW_ENVIRONMENT` chooses the set of contracts (default `staging`),
 * `SCFU_WITHDRAW_RELEASE` names the release (default `dev`) and `SCFU_WITHDRAW_SOLANA_NODE`
 * the public Solana node the page asks by default.
 *
 * The page's first lines tell the browser what the page may do: run this script, use these
 * styles (each named by its SHA-256 fingerprint), and nothing else. A changed script would not
 * run. The page cannot contact anything, with one exception in a release that covers Solana:
 * a Solana node, because a Solana wallet does not read the network for a page.
 */
import { Buffer } from 'node:buffer';
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import process from 'node:process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { build } from 'vite';

const here = dirname(fileURLToPath(import.meta.url));

/**
 * The public Solana node the page asks unless the user names another. Solana's own public node
 * refuses questions that come from web pages; this one answers them (checked 2026-12-02).
 */
const SOLANA_NODE = 'https://solana-rpc.publicnode.com';

const fingerprint = (text) => `'sha256-${createHash('sha256').update(text).digest('base64')}'`;

/**
 * Builds the page for `settings` (see src/page/settings.ts) and returns it as one HTML text.
 */
export async function buildPage(settings) {
  const result = await build({
    configFile: false,
    root: here,
    logLevel: 'error',
    define: {
      __SCFU_WITHDRAW_SETTINGS__: JSON.stringify(settings),
      'process.env.NODE_ENV': JSON.stringify('production'),
    },
    build: {
      write: false,
      target: 'es2022',
      lib: { entry: join(here, 'src/page/main.ts'), formats: ['iife'], name: 'SafeUWithdraw' },
    },
  });
  const outputs = (Array.isArray(result) ? result : [result]).flatMap((part) => part.output);
  const chunks = outputs.filter((part) => part.type === 'chunk');
  if (chunks.length !== 1) throw new Error('The page’s script must be one piece');
  // The script sits inside the page: it must not contain what would end it there.
  const script = chunks[0].code.replaceAll('</script', '<\\/script');
  const style = readFileSync(join(here, 'page/style.css'), 'utf8');
  const policy = [
    "default-src 'none'",
    `script-src ${fingerprint(script)}`,
    `style-src ${fingerprint(style)}`,
    // Only a release that covers Solana may ask anything: a Solana node, over an encrypted
    // connection or on the user's own computer (their wallet does not read for the page).
    ...(settings.solana ? ['connect-src https: http://127.0.0.1:* http://localhost:*'] : []),
    "base-uri 'none'",
    "form-action 'none'",
  ].join('; ');

  const template = readFileSync(join(here, 'page/index.html'), 'utf8');
  const put = (text, pattern, replacement) => {
    if (!pattern.test(text))
      throw new Error(`The page’s frame has no place for ${String(pattern)}`);
    return text.replace(pattern, () => replacement);
  };
  let page = put(template, /__CONTENT_SECURITY_POLICY__/, policy);
  page = put(page, /<!--STYLE-->/, `<style>${style}</style>`);
  page = put(page, /<!--SCRIPT-->/, `<script>${script}</script>`);
  return page;
}

/** The settings of a release, from the deployment records in this repository. */
export async function settingsFromRecords(environment, release, solanaNode = SOLANA_NODE) {
  const { pageSettings } = await import('./dist/page/settings.js');
  const { listChains } = await import('@scfu/chains');
  const evm = {};
  for (const chain of listChains()) {
    if (chain.family !== 'evm') continue;
    const file = join(
      here,
      `../../contracts/evm/deployments/${environment}/${String(chain.evmChainId)}.json`,
    );
    evm[chain.id] = JSON.parse(readFileSync(file, 'utf8'));
  }
  const tron = JSON.parse(
    readFileSync(join(here, `../../contracts/tron/deployments/${environment}/tron.json`), 'utf8'),
  );
  const solana = JSON.parse(
    readFileSync(
      join(here, `../../contracts/solana/deployments/${environment}/solana.json`),
      'utf8',
    ),
  );
  return pageSettings(environment, release, {
    evm,
    tron,
    solana: { record: solana, defaultNode: solanaNode },
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const environment = process.env.SCFU_WITHDRAW_ENVIRONMENT ?? 'staging';
  const release = process.env.SCFU_WITHDRAW_RELEASE ?? 'dev';
  const page = await buildPage(
    await settingsFromRecords(environment, release, process.env.SCFU_WITHDRAW_SOLANA_NODE),
  );
  const file = join(here, 'dist/site/index.html');
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, page);
  const bytes = Buffer.byteLength(page);
  process.stdout.write(
    `The withdrawal page (${environment}, release ${release}): ${file}, ${String(Math.round(bytes / 1024))} kB, SHA-256 ${createHash('sha256').update(page).digest('hex')}\n`,
  );
}
