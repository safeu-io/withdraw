# Withdraw without SafeU

One web page that takes your funds out of SafeU's contracts with **your own wallet**, without
any SafeU server. It exists so that you can always leave: also when SafeU's apps, sites or
servers are not there.

SafeU is a non-custodial stablecoin wallet. Payments to you arrive at receive addresses, which
are small contracts that only your key can empty. This page finds what is waiting at your
receive addresses and has your wallet (MetaMask, TronLink, Phantom, or any wallet that speaks
their standards) sign the withdrawal to an address you choose.

> **Test release.** The page published from this repository today is for SafeU's **test
> contracts** (the "staging" set), not yet for the released wallet. It says so at its top. The
> page for the released wallet follows with the contracts' production deployment, after their
> external audit.

## What the page never does

- It **never asks for your recovery phrase** and has no place to type one. A page that looks
  like this one and asks for your recovery phrase is a thief's page.
- It talks to **no SafeU server**. On Ethereum, BNB Chain, Base, Arbitrum and Tron it makes no
  network request of its own at all: it reads the network through your wallet. On Solana a
  wallet does not read for a page, so there the page asks a public Solana node reading
  questions (you can name your own node); it sends nothing but public addresses.
- It **never signs or sends by itself**. Every transaction is shown by your wallet, and only
  you approve it there.
- It loads nothing: the page is one file with its script and styles inside it, and its first
  lines have the browser refuse anything else. You can save the file and use it later.
- It does not run inside another site's page.

## Where it is

The page's address is shown at the top right of this repository ("About"). It is served by
GitHub Pages straight from this repository's `main` branch: the workflow
[`Page`](.github/workflows/page.yml) builds it from the code here and publishes it only if it
comes out, byte for byte, as the release SafeU built and tried with real wallets.

## Checking a copy of the page

Every release has a SHA-256 fingerprint, written in [`RELEASE.json`](RELEASE.json) and served
next to the page as `SHA256SUMS.txt`. Any copy of the page, from any address, is the released
page exactly when its fingerprint is that one:

```bash
curl -sS <the page's address> | sha256sum
```

To check that the fingerprint really belongs to this code, build the page yourself:

```bash
corepack enable
pnpm install --frozen-lockfile
pnpm build
```

`pnpm build` builds the page and stops with an error unless it has the fingerprint in
`RELEASE.json`; the page is then in `site/index.html` (and, for IPFS, in `ipfs/page.car`). It needs Node.js 22 and nothing else.
`pnpm test` runs the tests that need only this repository.

## The copy on IPFS

The page is also kept on IPFS, a network where a file is found by an address worked out from
its bytes instead of by the name of a server. Whoever holds the page can serve it there, and
whoever fetches it can check that it is the right one. That copy depends neither on GitHub nor
on any site of SafeU's.

- **Its address** is in [`RELEASE.json`](RELEASE.json) as `page.ipfs` (it starts with `bafy`).
  It follows from the page's bytes alone, so every release has its own, and nobody can put
  another page under it. `pnpm build` works it out again ([`ipfs.mjs`](ipfs.mjs)) and stops if
  it is not the one in `RELEASE.json`.
- **In a browser:** `https://<address>.ipfs.inbrowser.link/`. That is the IPFS project's
  reader: it fetches the page and checks it against the address inside your browser. Use an
  address of this form, with the IPFS address in front, and not one that ends in
  `/ipfs/<address>`: only then do your browser and your wallet keep this page apart from
  every other page the same reader shows.
- **With IPFS software of your own** (IPFS Desktop, Kubo): `ipfs://<address>`.
- **To help keep it there:** `ipfs pin add <address>`. Without anybody else: `pnpm build`,
  then `ipfs dag import ipfs/page.car`.
- **To check a copy from IPFS** like any other copy: its `index.html` must have the SHA-256
  fingerprint of `RELEASE.json`.

Readers for IPFS ("gateways") are run by others. They come and go, and several refuse to
show web pages at all. When none works, the page at its normal address and a saved copy are
the same file.

## What is in this repository

| Folder | What it is |
| --- | --- |
| `apps/withdraw` | The withdrawal tool: working out your receive addresses, building the withdrawal for each network, and the page (`src/page`, `page/`, `build-page.mjs`) |
| `packages/chains` | The list of networks and stablecoins SafeU supports |
| `packages/core` | SafeU's address and message formats: how a receive address follows from your key, and the exact messages the contracts check |
| `contracts/*/deployments` | Where SafeU's contracts are on each network; the build fixes these addresses into the page |
| `contracts/interfaces` | The interfaces (ABIs) of SafeU's contracts on the Ethereum-type networks and on Tron |
| `RELEASE.json` | The release: its name, the commit of SafeU's own repository it was made from, the page's fingerprint and its address on IPFS |
| `release.mjs`, `ipfs.mjs` | What `pnpm build` runs: builds the page, holds it against `RELEASE.json`, and works out its address on IPFS |

The networks: Ethereum, BNB Chain, Base, Arbitrum, Tron and Solana, with USDT and USDC.

Good to know when reading the code:

- This repository is a copy. SafeU is developed in a repository that is not public yet; each
  release of the tool is copied here by a script, so the history here has one commit per
  release. Comments mention SafeU's design documents (`docs/…`) and numbered decisions
  (`D136`); those are not public yet. The project's internal name is SCFU, which is why
  packages are called `@scfu/…`.
- The tool's tests that run on local copies of all six networks, and the test that opens the
  page in a real browser, need the compiled contracts and stay in SafeU's repository for now.
  The contracts' source code is published on the networks' explorers at the latest with the
  production deployment, after the external audit.
- `packages/core` here is the part of SafeU's core library that the tool is built on: the
  address and message formats. The part that makes keys from a recovery phrase and signs
  belongs to SafeU's apps and is not in this repository; neither are the library's tests,
  which work by signing with that part.
- The Solana program's interface is not here as a file yet; the one instruction the tool uses
  (`owner_withdraw`) is written out in `apps/withdraw/src/solana.ts`.

## Risks and disclaimer

The page and this code are free and come without any warranty. You approve every transaction
yourself in your wallet, and a transaction on a blockchain cannot be taken back. Anybody who
copies, changes or hosts this code does so at their own risk. The full text is in
[DISCLAIMER.md](DISCLAIMER.md); please read it before you use the page or the code.

## Reporting a problem

Security problems: see [SECURITY.md](SECURITY.md). Anything else: open an issue.

## Licence

[MIT](LICENSE). The licence covers the code. It gives no right to the name SafeU (see
[DISCLAIMER.md](DISCLAIMER.md)).
