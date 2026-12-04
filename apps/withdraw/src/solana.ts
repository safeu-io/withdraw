/**
 * Taking funds out of a receive address on Solana with nothing but the owner's own wallet
 * (docs/02-architecture.md §3.5, decision D136).
 *
 * On Solana a receive address belongs to the user's key directly: SCFU's program works the
 * address out from the key that signs and the address's number, so the instruction
 * `owner_withdraw` can only ever reach the signer's own receive addresses. It needs nothing
 * else of SCFU's: no stored terms, no registry, no screening key.
 *
 * Nothing here signs, sends or keeps anything: these functions read a Solana node, and build
 * the transaction the user's wallet has to be asked to sign.
 */
import {
  ASSOCIATED_TOKEN_PROGRAM,
  associatedTokenAddress,
  isSolanaAddress,
  parseSolanaAddress,
  solanaAddress,
  solanaForwarderAddress,
  solanaRegistryAddress,
  TOKEN_PROGRAM,
} from '@scfu/core';
import {
  AccountRole,
  address,
  appendTransactionMessageInstructions,
  blockhash,
  compileTransaction,
  createTransactionMessage,
  getBase64Decoder,
  getBase64Encoder,
  getTransactionEncoder,
  pipe,
  setTransactionMessageFeePayer,
  setTransactionMessageLifetimeUsingBlockhash,
} from '@solana/kit';
import { DEFAULT_GAP, MAX_RECEIVE_ADDRESSES, UNCONFIRMED } from './evm.js';
import type { ReadNode } from './evm.js';

export interface SolanaToken {
  /** The token's address (its "mint"). */
  readonly mint: string;
  readonly symbol: string;
}

/** What a receive address holds of one token, at the standard place for it. */
export interface SolanaHolding {
  readonly token: SolanaToken;
  /** The token account: where the token is kept for the receive address. */
  readonly tokenAccount: string;
  /** Whether that token account exists on the network. */
  readonly exists: boolean;
  /** In the token's smallest unit. */
  readonly amount: bigint;
}

/** One of the owner's receive addresses on Solana, as the network shows it now. */
export interface SolanaReceiveAddress {
  /** Its number: 0 for the first one the wallet made. */
  readonly index: bigint;
  readonly address: string;
  /** Whether SCFU's record for it exists on the network (it is created with the first forward). */
  readonly exists: boolean;
  readonly holdings: readonly SolanaHolding[];
}

export interface SolanaAccountUse {
  readonly address: string;
  readonly signer: boolean;
  readonly writable: boolean;
}

export interface SolanaInstruction {
  readonly programId: string;
  readonly accounts: readonly SolanaAccountUse[];
  readonly data: Uint8Array;
}

const SYSTEM_PROGRAM = '11111111111111111111111111111111';
const TOKEN_PROGRAM_ADDRESS = solanaAddress(TOKEN_PROGRAM);
const ASSOCIATED_TOKEN_PROGRAM_ADDRESS = solanaAddress(ASSOCIATED_TOKEN_PROGRAM);
/** How large a token account is, and where its fields are. */
const TOKEN_ACCOUNT_BYTES = 165;
const MINT_BYTES = 82;
/**
 * How the program names `owner_withdraw`: the first 8 bytes of SHA-256("global:owner_withdraw").
 * A test works it out again.
 */
export const OWNER_WITHDRAW_SELECTOR: readonly number[] = [
  0x8a, 0xac, 0x67, 0xe4, 0xfe, 0x60, 0x72, 0xb2,
];
/** What the network takes for each signature when the node cannot say (it has been this for years). */
const LAMPORTS_PER_SIGNATURE = 5000n;
const BLOCKHASH = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;

function checked(value: string, what: string): string {
  if (!isSolanaAddress(value)) throw new Error(`${what} is not a Solana address`);
  return solanaAddress(parseSolanaAddress(value));
}

/** Receive address number `index` of `owner`: worked out here, from public values only. */
export function solanaReceiveAddressOf(programId: string, owner: string, index: bigint): string {
  if (index < 0n || index > 0xffff_ffff_ffff_ffffn) {
    throw new RangeError('A receive address has a number from 0 upwards');
  }
  return solanaAddress(
    solanaForwarderAddress(
      parseSolanaAddress(checked(programId, 'The program')),
      parseSolanaAddress(checked(owner, 'The owner')),
      index,
    ),
  );
}

/** The standard token account of `holder` for the token `mint`. */
export function solanaTokenAccountOf(holder: string, mint: string): string {
  return solanaAddress(
    associatedTokenAddress(
      parseSolanaAddress(checked(holder, 'The holder')),
      parseSolanaAddress(checked(mint, 'The token')),
    ),
  );
}

interface AccountInfo {
  /** The program the account belongs to. */
  readonly owner: string;
  readonly executable: boolean;
  readonly data: Uint8Array;
}

const notAResult = (): Error => new Error('The node gave an answer that is not a result');

function accountInfo(value: unknown): AccountInfo | undefined {
  if (value === null) return undefined;
  if (typeof value !== 'object') throw notAResult();
  const { owner, executable, data } = value as {
    owner?: unknown;
    executable?: unknown;
    data?: unknown;
  };
  if (
    typeof owner !== 'string' ||
    typeof executable !== 'boolean' ||
    !Array.isArray(data) ||
    typeof data[0] !== 'string' ||
    data[1] !== 'base64'
  ) {
    throw notAResult();
  }
  let bytes: Uint8Array;
  try {
    bytes = new Uint8Array(getBase64Encoder().encode(data[0]));
  } catch {
    throw notAResult();
  }
  return { owner, executable, data: bytes };
}

/** What is at each of the addresses now; `undefined` where there is nothing. */
async function accounts(
  read: ReadNode,
  addresses: readonly string[],
): Promise<(AccountInfo | undefined)[]> {
  const answer = await read('getMultipleAccounts', [
    addresses,
    { encoding: 'base64', commitment: 'confirmed' },
  ]);
  const value = (answer as { value?: unknown } | null)?.value;
  if (!Array.isArray(value) || value.length !== addresses.length) throw notAResult();
  return value.map(accountInfo);
}

const sameBytes = (left: Uint8Array, right: Uint8Array): boolean =>
  left.length === right.length && left.every((byte, index) => byte === right[index]);

/** What a token account holds, when it is a token account of `mint`; who may move it. */
function tokenAccount(
  info: AccountInfo | undefined,
  mint: string,
): { authority: string; amount: bigint } | undefined {
  if (
    info?.owner !== TOKEN_PROGRAM_ADDRESS ||
    info.data.length !== TOKEN_ACCOUNT_BYTES ||
    !sameBytes(info.data.subarray(0, 32), parseSolanaAddress(mint))
  ) {
    return undefined;
  }
  return {
    authority: solanaAddress(info.data.subarray(32, 64)),
    amount: new DataView(info.data.buffer, info.data.byteOffset + 64, 8).getBigUint64(0, true),
  };
}

/**
 * Throws unless `programId` is SCFU's program on this network: a program must be there, and the
 * record it keeps of its set-up must exist and belong to it. On Solana the receive addresses
 * follow from the program's address alone, so a page with a wrong address would show a user
 * empty addresses that are not theirs.
 */
export async function checkSolanaProgram(read: ReadNode, programId: string): Promise<void> {
  const program = checked(programId, 'The program');
  const registry = solanaAddress(solanaRegistryAddress(parseSolanaAddress(program)));
  let found: (AccountInfo | undefined)[];
  try {
    found = await accounts(read, [program, registry]);
  } catch (error) {
    throw new Error(UNCONFIRMED, { cause: error });
  }
  const [programInfo, registryInfo] = found;
  if (programInfo?.executable !== true || registryInfo?.owner !== program) {
    throw new Error('This is not SafeU’s program on this network');
  }
}

/**
 * The owner's receive addresses that were ever used: those with SCFU's record on the network,
 * or with a token account for any of the tokens. Addresses are numbered without gaps, so the
 * search goes up from 0 and stops after `gap` unused ones in a row.
 */
export async function findSolanaReceiveAddresses(
  read: ReadNode,
  programId: string,
  owner: string,
  tokens: readonly SolanaToken[],
  options: { readonly gap?: number } = {},
): Promise<SolanaReceiveAddress[]> {
  const gap = options.gap ?? DEFAULT_GAP;
  if (!Number.isInteger(gap) || gap < 1 || gap > MAX_RECEIVE_ADDRESSES) {
    throw new RangeError('The gap must be between 1 and 100');
  }
  const program = checked(programId, 'The program');
  await checkSolanaProgram(read, program);
  const found: SolanaReceiveAddress[] = [];
  let unused = 0;
  for (let index = 0n; index < BigInt(MAX_RECEIVE_ADDRESSES) && unused < gap; index++) {
    const receiveAddress = solanaReceiveAddressOf(program, owner, index);
    const tokenAccounts = tokens.map((token) => solanaTokenAccountOf(receiveAddress, token.mint));
    const [record, ...held] = await accounts(read, [receiveAddress, ...tokenAccounts]);
    const exists = record?.owner === program;
    const holdings = tokens.map((token, position): SolanaHolding => {
      const account = tokenAccount(held[position], token.mint);
      // Only what the receive address itself may move counts as its own.
      const own = account?.authority === receiveAddress ? account : undefined;
      return {
        token,
        tokenAccount: tokenAccounts[position] ?? '',
        exists: own !== undefined,
        amount: own?.amount ?? 0n,
      };
    });
    if (exists || holdings.some((holding) => holding.exists)) {
      found.push({ index, address: receiveAddress, exists, holdings });
      unused = 0;
    } else {
      unused += 1;
    }
  }
  return found;
}

/** Where a withdrawal's tokens go. */
export interface SolanaDestination {
  /** The token account that receives them. */
  readonly tokenAccount: string;
  /** Whether it exists; when not, the withdrawal creates it and the owner's wallet pays its deposit. */
  readonly exists: boolean;
  /**
   * The wallet the token account belongs to, when the user gave a wallet's address. Absent when
   * they gave a token account's own address.
   */
  readonly wallet?: string;
}

/**
 * Works out where tokens of `mint` go for the address the user gave. A wallet's address stands
 * for that wallet's standard token account (created with the withdrawal when it is not there);
 * the address of a token account of this token is taken as it is. Anything else is refused,
 * because tokens sent there could be lost.
 */
export async function solanaDestination(
  read: ReadNode,
  to: string,
  mint: string,
): Promise<SolanaDestination> {
  const destination = checked(to, 'The destination');
  const token = checked(mint, 'The token');
  if (destination === token) throw new Error('The destination is the token itself');
  if (destination === SYSTEM_PROGRAM) throw new Error('The destination is the empty address');
  const standard = solanaTokenAccountOf(destination, token);
  const [given, atStandard] = await accounts(read, [destination, standard]);
  if (given === undefined || given.owner === SYSTEM_PROGRAM) {
    if (given?.executable === true) throw new Error('The destination is a program');
    if (atStandard !== undefined && tokenAccount(atStandard, token)?.authority !== destination) {
      throw new Error('The destination’s token account is not an ordinary one');
    }
    return { wallet: destination, tokenAccount: standard, exists: atStandard !== undefined };
  }
  if (given.owner === TOKEN_PROGRAM_ADDRESS && given.data.length === TOKEN_ACCOUNT_BYTES) {
    if (tokenAccount(given, token) === undefined) {
      throw new Error('The destination is a token account of another token');
    }
    return { tokenAccount: destination, exists: true };
  }
  if (given.owner === TOKEN_PROGRAM_ADDRESS && given.data.length === MINT_BYTES) {
    throw new Error('The destination is a token, not a wallet');
  }
  throw new Error('The destination is neither a wallet nor a token account of this token');
}

export interface SolanaWithdrawal {
  readonly programId: string;
  /** The user's own address: the key their wallet signs with. */
  readonly owner: string;
  readonly index: bigint;
  readonly mint: string;
  readonly destination: SolanaDestination;
  /** In the token's smallest unit. */
  readonly amount: bigint;
}

const use = (address_: string, writable: boolean, signer = false): SolanaAccountUse => ({
  address: address_,
  signer,
  writable,
});

function u64(value: bigint): Uint8Array {
  const out = new Uint8Array(8);
  new DataView(out.buffer).setBigUint64(0, value, true);
  return out;
}

/**
 * The instructions that move `amount` of a token from the owner's receive address to the
 * destination: the creation of the destination's token account first when it is missing, then
 * the owner's withdrawal. The program derives the receive address from whoever signs, so these
 * instructions do nothing for anybody but the owner.
 */
export function solanaWithdrawal(request: SolanaWithdrawal): SolanaInstruction[] {
  const program = checked(request.programId, 'The program');
  const owner = checked(request.owner, 'The owner');
  const mint = checked(request.mint, 'The token');
  const destination = checked(request.destination.tokenAccount, 'The destination');
  if (request.amount <= 0n || request.amount > 0xffff_ffff_ffff_ffffn) {
    throw new RangeError('The amount must be more than nothing');
  }
  const receiveAddress = solanaReceiveAddressOf(program, owner, request.index);
  const source = solanaTokenAccountOf(receiveAddress, mint);
  if (destination === source) throw new Error('The destination is the receive address itself');

  const instructions: SolanaInstruction[] = [];
  if (!request.destination.exists) {
    const wallet = request.destination.wallet;
    if (wallet === undefined || solanaTokenAccountOf(wallet, mint) !== destination) {
      throw new Error('A token account that does not exist can only be created for a wallet');
    }
    instructions.push({
      programId: ASSOCIATED_TOKEN_PROGRAM_ADDRESS,
      accounts: [
        use(owner, true, true),
        use(destination, true),
        use(wallet, false),
        use(mint, false),
        use(SYSTEM_PROGRAM, false),
        use(TOKEN_PROGRAM_ADDRESS, false),
      ],
      // 1: "create, and do nothing if it is already there".
      data: Uint8Array.of(1),
    });
  }
  const data = new Uint8Array(24);
  data.set(OWNER_WITHDRAW_SELECTOR, 0);
  data.set(u64(request.index), 8);
  data.set(u64(request.amount), 16);
  instructions.push({
    programId: program,
    accounts: [
      use(owner, false, true),
      use(receiveAddress, false),
      use(source, true),
      use(mint, false),
      use(destination, true),
      use(TOKEN_PROGRAM_ADDRESS, false),
    ],
    data,
  });
  return instructions;
}

/** A transaction for the user's own Solana wallet to sign and send. */
export interface SolanaWalletTransaction {
  /** The transaction without its signature, in the form wallets take. */
  readonly bytes: Uint8Array;
  /** The part of it the wallet signs, in base64 (the form a node takes it in). */
  readonly message: string;
  /** The network accepts it until this block; after that it has to be built again. */
  readonly lastValidBlockHeight: bigint;
  /** Whether it creates a token account for the destination (the owner's wallet pays its deposit). */
  readonly createsTokenAccount: boolean;
}

function compile(
  owner: string,
  instructions: readonly SolanaInstruction[],
  recent: { readonly blockhash: string; readonly lastValidBlockHeight: bigint },
): ReturnType<typeof compileTransaction> {
  if (instructions.length === 0) throw new Error('A transaction needs at least one instruction');
  for (const instruction of instructions) {
    for (const account of instruction.accounts) {
      // The owner's wallet is the only signer: nobody else's signature can be asked for.
      if (account.signer && account.address !== owner) {
        throw new Error('Only the owner signs the owner’s withdrawal');
      }
    }
  }
  const message = pipe(
    createTransactionMessage({ version: 0 }),
    (m) => setTransactionMessageFeePayer(address(owner), m),
    (m) =>
      setTransactionMessageLifetimeUsingBlockhash(
        {
          blockhash: blockhash(recent.blockhash),
          lastValidBlockHeight: recent.lastValidBlockHeight,
        },
        m,
      ),
    (m) =>
      appendTransactionMessageInstructions(
        instructions.map((instruction) => ({
          programAddress: address(instruction.programId),
          accounts: instruction.accounts.map((account) => ({
            address: address(account.address),
            role: account.signer
              ? account.writable
                ? AccountRole.WRITABLE_SIGNER
                : AccountRole.READONLY_SIGNER
              : account.writable
                ? AccountRole.WRITABLE
                : AccountRole.READONLY,
          })),
          data: instruction.data,
        })),
        m,
      ),
  );
  return compileTransaction(message);
}

const lamports = (value: unknown): bigint => {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) {
    throw new Error('The node gave an answer that is not a number');
  }
  return BigInt(value);
};

/**
 * Builds the transaction for `instructions`, paid by the owner, on top of the network's newest
 * block (every Solana transaction must name a recent one, and is accepted for about a minute).
 */
export async function solanaTransaction(
  read: ReadNode,
  owner: string,
  instructions: readonly SolanaInstruction[],
): Promise<SolanaWalletTransaction> {
  const payer = checked(owner, 'The owner');
  const answer = await read('getLatestBlockhash', [{ commitment: 'confirmed' }]);
  const value = (answer as { value?: Record<string, unknown> } | null)?.value;
  if (typeof value?.blockhash !== 'string' || !BLOCKHASH.test(value.blockhash)) {
    throw notAResult();
  }
  const compiled = compile(payer, instructions, {
    blockhash: value.blockhash,
    lastValidBlockHeight: lamports(value.lastValidBlockHeight),
  });
  return {
    bytes: new Uint8Array(getTransactionEncoder().encode(compiled)),
    message: getBase64Decoder().decode(compiled.messageBytes),
    lastValidBlockHeight: lamports(value.lastValidBlockHeight),
    createsTokenAccount: instructions.some(
      (instruction) => instruction.programId === ASSOCIATED_TOKEN_PROGRAM_ADDRESS,
    ),
  };
}

/** What the network will take for the transaction, in lamports (1 SOL = 1,000,000,000). */
export interface SolanaNetworkCharge {
  /** The network's fee for the transaction. */
  readonly fee: bigint;
  /**
   * The deposit for the destination's new token account, when the transaction creates one. It
   * stays with that account, which belongs to the destination's wallet.
   */
  readonly deposit: bigint;
  /** `fee` + `deposit`: what the owner's wallet needs in SOL. */
  readonly charge: bigint;
}

/**
 * Tries the transaction out on the node (nothing is sent, no signature is needed) and says what
 * the network will take for it. Throws when the network would refuse it, with the reason, so
 * that the user is not asked to sign something that cannot work.
 */
export async function solanaNetworkCharge(
  read: ReadNode,
  transaction: SolanaWalletTransaction,
): Promise<SolanaNetworkCharge> {
  const trial = await read('simulateTransaction', [
    getBase64Decoder().decode(transaction.bytes),
    { encoding: 'base64', commitment: 'confirmed', sigVerify: false },
  ]);
  const outcome = (trial as { value?: { err?: unknown; logs?: unknown } } | null)?.value;
  if (typeof outcome !== 'object') throw notAResult();
  if (outcome.err !== null && outcome.err !== undefined) {
    const logs = Array.isArray(outcome.logs)
      ? outcome.logs.filter((line): line is string => typeof line === 'string')
      : [];
    // The program's own words for it where it gave any, else the network's last word.
    const reason =
      logs.findLast((line) => /Error Message:|insufficient/i.test(line)) ??
      logs.findLast((line) => /failed/i.test(line)) ??
      JSON.stringify(outcome.err);
    throw new Error(`The network would refuse this withdrawal: ${reason}`);
  }
  const quoted = await read('getFeeForMessage', [transaction.message, { commitment: 'confirmed' }]);
  const quotedValue = (quoted as { value?: unknown } | null)?.value;
  const fee =
    quotedValue === null || quotedValue === undefined
      ? LAMPORTS_PER_SIGNATURE
      : lamports(quotedValue);
  const deposit = transaction.createsTokenAccount
    ? lamports(await read('getMinimumBalanceForRentExemption', [TOKEN_ACCOUNT_BYTES]))
    : 0n;
  return { fee, deposit, charge: fee + deposit };
}
