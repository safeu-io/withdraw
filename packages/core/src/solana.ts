/**
 * The messages the Solana program verifies and the addresses it derives. Everything here mirrors
 * `contracts/solana/programs/scfu-forwarder` exactly and is tested against values produced by the
 * program's own code (test/vectors).
 *
 * Addresses are passed as their 32 bytes (use `parseSolanaAddress`).
 */
import { ed25519 } from '@noble/curves/ed25519.js';
import { sha256 } from '@noble/hashes/sha2.js';
import { concatBytes, i64le, u32le, u64le, utf8 } from './bytes.js';
import { parseSolanaAddress } from './addresses.js';

/** Fixed start of every signed message. It begins with 0xff, which no transaction can. */
const DOMAIN = concatBytes(new Uint8Array([0xff]), utf8('scfu-forwarder-v1'));
const KIND = {
  receiveAuthorization: 1,
  forwardAttestation: 2,
  retireAttestation: 3,
  ownerMessage: 4,
} as const;

/** Largest number of stablecoins one set of terms may list (the program stores them). */
export const SOLANA_MAX_TOKENS = 4;

/** Largest number of screening keys one set of terms may name (the program stores them). */
export const SOLANA_MAX_ATTESTORS = 4;

export const TOKEN_PROGRAM = parseSolanaAddress('TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA');
export const TOKEN_2022_PROGRAM = parseSolanaAddress('TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb');
export const ASSOCIATED_TOKEN_PROGRAM = parseSolanaAddress(
  'ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL',
);

export interface SolanaTokenTerms {
  readonly mint: Uint8Array;
  readonly minAmount: bigint;
  readonly maxFee: bigint;
}

/** Signed by the owner; stored with the receive address by `set_authorization`. */
export interface SolanaReceiveAuthorization {
  readonly tokens: readonly SolanaTokenTerms[];
  readonly feeRecipient: Uint8Array;
  /**
   * The screening keys whose results this receive address accepts: SCFU's current key and its
   * standby. A key added to the registry later counts here only once the owner signs for it.
   */
  readonly attestors: readonly Uint8Array[];
  /** Unix time (seconds) after which forwarding stops until the owner signs new terms. */
  readonly validUntil: bigint;
  /** Must be higher than the stored one; newer terms replace older ones for good. */
  readonly sequence: bigint;
}

/** Signed by the screening service: "everything waiting here passed and may be forwarded". */
export interface SolanaForwardAttestation {
  readonly mint: Uint8Array;
  /** 32 bytes. */
  readonly depositId: Uint8Array;
  readonly amount: bigint;
  readonly fee: bigint;
  /** The receive address's next forward number: each result works once, in order. */
  readonly nonce: bigint;
  readonly policyVersion: bigint;
  readonly expiresAt: bigint;
}

/** Signed by the screening service: "this address received a flagged deposit". */
export interface SolanaRetireAttestation {
  readonly depositId: Uint8Array;
  readonly policyVersion: bigint;
  readonly expiresAt: bigint;
}

/** Where a signature is valid: one deployment of the program and one receive address. */
export interface SolanaScope {
  readonly programId: Uint8Array;
  readonly forwarder: Uint8Array;
}

function key(value: Uint8Array): Uint8Array {
  if (value.length !== 32) throw new Error('A Solana address is 32 bytes');
  return value;
}

function message(kind: number, scope: SolanaScope, content: Uint8Array): Uint8Array {
  return concatBytes(
    DOMAIN,
    new Uint8Array([kind]),
    key(scope.programId),
    key(scope.forwarder),
    content,
  );
}

/** The exact bytes the owner signs for a receive address's terms. */
export function receiveAuthorizationMessage(
  scope: SolanaScope,
  authorization: SolanaReceiveAuthorization,
): Uint8Array {
  if (authorization.tokens.length > SOLANA_MAX_TOKENS) throw new Error('Too many tokens');
  if (authorization.attestors.length > SOLANA_MAX_ATTESTORS) {
    throw new Error('Too many screening keys');
  }
  return message(
    KIND.receiveAuthorization,
    scope,
    concatBytes(
      u32le(authorization.tokens.length),
      ...authorization.tokens.map((terms) =>
        concatBytes(key(terms.mint), u64le(terms.minAmount), u64le(terms.maxFee)),
      ),
      key(authorization.feeRecipient),
      u32le(authorization.attestors.length),
      ...authorization.attestors.map(key),
      i64le(authorization.validUntil),
      u64le(authorization.sequence),
    ),
  );
}

/** The exact bytes the screening service signs to let a balance be forwarded. */
export function forwardAttestationMessage(
  scope: SolanaScope,
  attestation: SolanaForwardAttestation,
): Uint8Array {
  return message(
    KIND.forwardAttestation,
    scope,
    concatBytes(
      key(attestation.mint),
      key(attestation.depositId),
      u64le(attestation.amount),
      u64le(attestation.fee),
      u64le(attestation.nonce),
      u64le(attestation.policyVersion),
      i64le(attestation.expiresAt),
    ),
  );
}

/** The exact bytes the screening service signs to retire a receive address. */
export function retireAttestationMessage(
  scope: SolanaScope,
  attestation: SolanaRetireAttestation,
): Uint8Array {
  return message(
    KIND.retireAttestation,
    scope,
    concatBytes(
      key(attestation.depositId),
      u64le(attestation.policyVersion),
      i64le(attestation.expiresAt),
    ),
  );
}

/**
 * The exact bytes the owner signs to prove a receive address is theirs (for example to a
 * provider that asks who controls an address). A receive address on Solana cannot sign, so the
 * proof is the owner's signature over these bytes, which name the address; whoever checks it
 * derives the address from the owner's key and its number. `hash` is 32 bytes: the hash of
 * whatever is being confirmed. These bytes can never be a transaction or another SCFU message.
 */
export function ownerMessage(scope: SolanaScope, hash: Uint8Array): Uint8Array {
  if (hash.length !== 32) throw new Error('The hash must be 32 bytes');
  return message(KIND.ownerMessage, scope, hash);
}

// -------------------------------------------------------------------------------------------------
// Addresses known before anything exists on-chain
// -------------------------------------------------------------------------------------------------

const PDA_MARKER = utf8('ProgramDerivedAddress');

/** Whether 32 bytes are a point on the ed25519 curve (that is, could be an ordinary key). */
function isOnCurve(bytes: Uint8Array): boolean {
  try {
    ed25519.Point.fromBytes(bytes, true);
    return true;
  } catch {
    return false;
  }
}

/**
 * A program-derived address: the first hash of (seeds, bump, program) that is not an ordinary key,
 * trying bump 255 downwards, exactly as Solana does.
 */
export function programDerivedAddress(
  programId: Uint8Array,
  seeds: readonly Uint8Array[],
): { address: Uint8Array; bump: number } {
  for (let bump = 255; bump >= 0; bump--) {
    const candidate = sha256(
      concatBytes(...seeds, new Uint8Array([bump]), key(programId), PDA_MARKER),
    );
    if (!isOnCurve(candidate)) return { address: candidate, bump };
  }
  throw new Error('No program-derived address exists for these seeds');
}

/** Receive address `index` of `owner`. Mirrors the program's `["fwd", owner, index]`. */
export function solanaForwarderAddress(
  programId: Uint8Array,
  owner: Uint8Array,
  index: bigint,
): Uint8Array {
  return programDerivedAddress(programId, [utf8('fwd'), key(owner), u64le(index)]).address;
}

/** The registry account of a deployment. */
export function solanaRegistryAddress(programId: Uint8Array): Uint8Array {
  return programDerivedAddress(programId, [utf8('registry')]).address;
}

/** The registry entry of one screening key. */
export function solanaAttestorAddress(programId: Uint8Array, attestor: Uint8Array): Uint8Array {
  return programDerivedAddress(programId, [utf8('attestor'), key(attestor)]).address;
}

/**
 * The standard ("associated") token account of `wallet` for `mint`: where senders pay a receive
 * address, and where forwards pay the owner.
 */
export function associatedTokenAddress(
  wallet: Uint8Array,
  mint: Uint8Array,
  tokenProgram: Uint8Array = TOKEN_PROGRAM,
): Uint8Array {
  return programDerivedAddress(ASSOCIATED_TOKEN_PROGRAM, [
    key(wallet),
    key(tokenProgram),
    key(mint),
  ]).address;
}
