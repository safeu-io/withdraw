/**
 * The messages the EVM and Tron contracts verify (EIP-712 typed data), and the addresses they
 * derive. Everything here mirrors `contracts/evm/src` exactly and is tested against values
 * produced by the real contracts (test/vectors).
 *
 * Addresses are passed as their 20 bytes, which are the same on EVM networks and on Tron (use
 * `parseEvmAddress` / `parseTronAddress`). Tron signs the same typed data with its own chain id
 * (`typedDataChainId` in @scfu/chains).
 */
import { keccak_256 } from '@noble/hashes/sha3.js';
import { concatBytes, uint256, utf8 } from './bytes.js';

/** The contract and network a signature is bound to. */
export interface Domain {
  readonly chainId: bigint;
  /** 20 bytes: the receive address (forwarder) or the main account. */
  readonly verifyingContract: Uint8Array;
}

export interface TokenTerms {
  readonly token: Uint8Array;
  /** Smallest amount that may be forwarded; a forward must also leave less than this behind. */
  readonly minAmount: bigint;
  /** Largest fee one forward (and so one deposit) may be charged. */
  readonly maxFee: bigint;
}

/** Signed by the owner when a receive address is created. */
export interface ReceiveAuthorization {
  readonly tokens: readonly TokenTerms[];
  /** The only address forwarding fees may go to. */
  readonly feeRecipient: Uint8Array;
  /**
   * The only screening keys whose result may release a payment from this address (the key in
   * use and a standby), as 20-byte addresses. At least one and at most `MAX_ATTESTORS`. A key
   * added to the registry later counts for this address only after the owner signs again.
   */
  readonly attestors: readonly Uint8Array[];
  /** Unix time (seconds) after which the authorization no longer works. */
  readonly validUntil: bigint;
}

/** The most screening keys an owner can name for one receive address (as in the contract). */
export const MAX_ATTESTORS = 4;

/** Signed by the screening service: "this deposit passed and may be forwarded". */
export interface ForwardAttestation {
  readonly token: Uint8Array;
  /** 32 bytes. */
  readonly depositId: Uint8Array;
  readonly amount: bigint;
  readonly fee: bigint;
  readonly policyVersion: bigint;
  readonly expiresAt: bigint;
}

/** Signed by the screening service: "this address received a flagged deposit". */
export interface RetireAttestation {
  readonly depositId: Uint8Array;
  readonly policyVersion: bigint;
  readonly expiresAt: bigint;
}

/** Signed by the owner to move funds from a receive address anywhere (the escape hatch). */
export interface Withdrawal {
  /** 20 zero bytes mean the network's native coin. */
  readonly token: Uint8Array;
  readonly to: Uint8Array;
  readonly amount: bigint;
  readonly fee: bigint;
  readonly feeRecipient: Uint8Array;
  readonly nonce: bigint;
  readonly deadline: bigint;
}

export interface Call {
  readonly to: Uint8Array;
  readonly value: bigint;
  readonly data: Uint8Array;
}

/** Signed by the owner of a main account: "make these calls and pay this fee". */
export interface Execution {
  readonly calls: readonly Call[];
  /** 20 zero bytes mean the network's native coin. */
  readonly feeToken: Uint8Array;
  readonly fee: bigint;
  readonly feeRecipient: Uint8Array;
  readonly nonce: bigint;
  readonly deadline: bigint;
}

const typeHash = (type: string): Uint8Array => keccak_256(utf8(type));

const DOMAIN_TYPEHASH = typeHash(
  'EIP712Domain(string name,string version,uint256 chainId,address verifyingContract)',
);
const VERSION_HASH = keccak_256(utf8('1'));
const FORWARDER_NAME_HASH = keccak_256(utf8('SCFU Forwarder'));
const ACCOUNT_NAME_HASH = keccak_256(utf8('SCFU Account'));

const TOKEN_TERMS_TYPEHASH = typeHash('TokenTerms(address token,uint256 minAmount,uint256 maxFee)');
const RECEIVE_AUTHORIZATION_TYPEHASH = typeHash(
  'ReceiveAuthorization(TokenTerms[] tokens,address feeRecipient,address[] attestors,uint256 validUntil)TokenTerms(address token,uint256 minAmount,uint256 maxFee)',
);
const FORWARD_ATTESTATION_TYPEHASH = typeHash(
  'ForwardAttestation(address token,bytes32 depositId,uint256 amount,uint256 fee,uint256 policyVersion,uint256 expiresAt)',
);
const RETIRE_ATTESTATION_TYPEHASH = typeHash(
  'RetireAttestation(bytes32 depositId,uint256 policyVersion,uint256 expiresAt)',
);
const WITHDRAWAL_TYPEHASH = typeHash(
  'Withdrawal(address token,address to,uint256 amount,uint256 fee,address feeRecipient,uint256 nonce,uint256 deadline)',
);
const OWNER_MESSAGE_TYPEHASH = typeHash('OwnerMessage(bytes32 hash)');
const CALL_TYPEHASH = typeHash('Call(address to,uint256 value,bytes data)');
const EXECUTION_TYPEHASH = typeHash(
  'Execution(Call[] calls,address feeToken,uint256 fee,address feeRecipient,uint256 nonce,uint256 deadline)Call(address to,uint256 value,bytes data)',
);

/** A 20-byte address as a 32-byte word. */
function addressWord(address: Uint8Array): Uint8Array {
  if (address.length !== 20) throw new Error('An address is 20 bytes');
  const word = new Uint8Array(32);
  word.set(address, 12);
  return word;
}

function bytes32(value: Uint8Array): Uint8Array {
  if (value.length !== 32) throw new Error('Expected 32 bytes');
  return value;
}

function domainSeparator(nameHash: Uint8Array, domain: Domain): Uint8Array {
  return keccak_256(
    concatBytes(
      DOMAIN_TYPEHASH,
      nameHash,
      VERSION_HASH,
      uint256(domain.chainId),
      addressWord(domain.verifyingContract),
    ),
  );
}

function typedDigest(separator: Uint8Array, structHash: Uint8Array): Uint8Array {
  return keccak_256(concatBytes(new Uint8Array([0x19, 0x01]), separator, structHash));
}

/** The 32-byte digest the owner signs for a receive address's terms. */
export function receiveAuthorizationDigest(
  forwarder: Domain,
  authorization: ReceiveAuthorization,
): Uint8Array {
  const termHashes = authorization.tokens.map((terms) =>
    keccak_256(
      concatBytes(
        TOKEN_TERMS_TYPEHASH,
        addressWord(terms.token),
        uint256(terms.minAmount),
        uint256(terms.maxFee),
      ),
    ),
  );
  const structHash = keccak_256(
    concatBytes(
      RECEIVE_AUTHORIZATION_TYPEHASH,
      keccak_256(concatBytes(...termHashes)),
      addressWord(authorization.feeRecipient),
      // A list of addresses is hashed as its addresses, each padded to 32 bytes, in order.
      keccak_256(concatBytes(...authorization.attestors.map(addressWord))),
      uint256(authorization.validUntil),
    ),
  );
  return typedDigest(domainSeparator(FORWARDER_NAME_HASH, forwarder), structHash);
}

/** The digest the screening service signs to let a deposit be forwarded. */
export function forwardAttestationDigest(
  forwarder: Domain,
  attestation: ForwardAttestation,
): Uint8Array {
  const structHash = keccak_256(
    concatBytes(
      FORWARD_ATTESTATION_TYPEHASH,
      addressWord(attestation.token),
      bytes32(attestation.depositId),
      uint256(attestation.amount),
      uint256(attestation.fee),
      uint256(attestation.policyVersion),
      uint256(attestation.expiresAt),
    ),
  );
  return typedDigest(domainSeparator(FORWARDER_NAME_HASH, forwarder), structHash);
}

/** The digest the screening service signs to retire a receive address. */
export function retireAttestationDigest(
  forwarder: Domain,
  attestation: RetireAttestation,
): Uint8Array {
  const structHash = keccak_256(
    concatBytes(
      RETIRE_ATTESTATION_TYPEHASH,
      bytes32(attestation.depositId),
      uint256(attestation.policyVersion),
      uint256(attestation.expiresAt),
    ),
  );
  return typedDigest(domainSeparator(FORWARDER_NAME_HASH, forwarder), structHash);
}

/**
 * What the owner signs so that a receive address counts as having signed `hash` (ERC-1271): the
 * way a receive address proves who owns it, for example to an exchange. `hash` is the 32-byte
 * hash of the message the other side asked to have signed. The signature is valid for this one
 * address on this one network only.
 */
export function ownerMessageDigest(forwarder: Domain, hash: Uint8Array): Uint8Array {
  if (hash.length !== 32) throw new RangeError('The message hash must be 32 bytes');
  const structHash = keccak_256(concatBytes(OWNER_MESSAGE_TYPEHASH, hash));
  return typedDigest(domainSeparator(FORWARDER_NAME_HASH, forwarder), structHash);
}

/** The digest the owner signs to withdraw from a receive address. */
export function withdrawalDigest(forwarder: Domain, withdrawal: Withdrawal): Uint8Array {
  const structHash = keccak_256(
    concatBytes(
      WITHDRAWAL_TYPEHASH,
      addressWord(withdrawal.token),
      addressWord(withdrawal.to),
      uint256(withdrawal.amount),
      uint256(withdrawal.fee),
      addressWord(withdrawal.feeRecipient),
      uint256(withdrawal.nonce),
      uint256(withdrawal.deadline),
    ),
  );
  return typedDigest(domainSeparator(FORWARDER_NAME_HASH, forwarder), structHash);
}

/** The digest the owner signs for a main-account instruction (calls plus the exact fee). */
export function executionDigest(account: Domain, execution: Execution): Uint8Array {
  const callHashes = execution.calls.map((call) =>
    keccak_256(
      concatBytes(CALL_TYPEHASH, addressWord(call.to), uint256(call.value), keccak_256(call.data)),
    ),
  );
  const structHash = keccak_256(
    concatBytes(
      EXECUTION_TYPEHASH,
      keccak_256(concatBytes(...callHashes)),
      addressWord(execution.feeToken),
      uint256(execution.fee),
      addressWord(execution.feeRecipient),
      uint256(execution.nonce),
      uint256(execution.deadline),
    ),
  );
  return typedDigest(domainSeparator(ACCOUNT_NAME_HASH, account), structHash);
}

// -------------------------------------------------------------------------------------------------
// Addresses known before anything is deployed
// -------------------------------------------------------------------------------------------------

/** EVM networks derive CREATE2 addresses with the prefix byte 0xff; Tron uses 0x41. */
const CREATE2_PREFIX = { evm: 0xff, tron: 0x41 } as const;

/**
 * Creation code of the minimal-proxy clone the factories deploy (OpenZeppelin
 * `Clones.cloneDeterministicWithImmutableArgs` with the owner as its one argument).
 */
function cloneCreationCode(implementation: Uint8Array, owner: Uint8Array): Uint8Array {
  if (implementation.length !== 20) throw new Error('An address is 20 bytes');
  const args = addressWord(owner);
  const length = args.length + 0x2d;
  return concatBytes(
    new Uint8Array([0x61, length >> 8, length & 0xff]),
    Uint8Array.from([
      0x3d, 0x81, 0x60, 0x0a, 0x3d, 0x39, 0xf3, 0x36, 0x3d, 0x3d, 0x37, 0x3d, 0x3d, 0x3d, 0x36,
      0x3d, 0x73,
    ]),
    implementation,
    Uint8Array.from([
      0x5a, 0xf4, 0x3d, 0x82, 0x80, 0x3e, 0x90, 0x3d, 0x91, 0x60, 0x2b, 0x57, 0xfd, 0x5b, 0xf3,
    ]),
    args,
  );
}

function predictClone(
  family: 'evm' | 'tron',
  factory: Uint8Array,
  implementation: Uint8Array,
  owner: Uint8Array,
  salt: Uint8Array,
): Uint8Array {
  if (factory.length !== 20) throw new Error('An address is 20 bytes');
  const codeHash = keccak_256(cloneCreationCode(implementation, owner));
  return keccak_256(
    concatBytes(new Uint8Array([CREATE2_PREFIX[family]]), factory, salt, codeHash),
  ).subarray(12);
}

export interface ForwarderLocation {
  /** `tron` for Tron, `evm` for Ethereum, BNB Chain, Base and Arbitrum. */
  readonly family: 'evm' | 'tron';
  /** The forwarder factory of the environment. */
  readonly factory: Uint8Array;
  /** The shared forwarder code the factory points its clones at. */
  readonly implementation: Uint8Array;
  /** The main account the receive address belongs to. */
  readonly owner: Uint8Array;
  /** Receive address number, starting at 0. */
  readonly index: bigint;
}

/**
 * The 20 bytes of receive address `index` of `owner`, before or after it exists on-chain.
 * Mirrors `ScfuForwarderFactory.predict` (and the Tron factory).
 */
export function predictForwarderAddress(location: ForwarderLocation): Uint8Array {
  const salt = keccak_256(concatBytes(addressWord(location.owner), uint256(location.index)));
  return predictClone(
    location.family,
    location.factory,
    location.implementation,
    location.owner,
    salt,
  );
}

/**
 * The 20 bytes of the main account of `owner` on Tron (a contract wallet, because Tron cannot
 * attach code to an ordinary address). Mirrors `ScfuTronAccountFactory.predict`.
 */
export function predictTronAccountAddress(
  factory: Uint8Array,
  implementation: Uint8Array,
  owner: Uint8Array,
): Uint8Array {
  return predictClone('tron', factory, implementation, owner, keccak_256(addressWord(owner)));
}
