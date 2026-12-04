/**
 * Where SCFU's contracts are deployed in an environment. The servers load it from their
 * configuration (the API to check receive addresses, the workers to know which contracts to
 * call); the apps carry the same values in their own release, and never take them from a server.
 */
import { parseEvmAddress, parseSolanaAddress, parseTronAddress } from './addresses.js';
import { MAX_ATTESTORS } from './evm.js';

export interface Deployment {
  /** The same addresses on Ethereum, BNB Chain, Base and Arbitrum (decision D25). */
  readonly evm: {
    readonly forwarderFactory: string;
    readonly forwarderImplementation: string;
    /** The only address forwarding fees may go to. */
    readonly feeRecipient: string;
    /**
     * SCFU's screening keys an owner names when a receive address is created: the key in use
     * first, then any standby (decision D122). One to `MAX_ATTESTORS`, each once.
     */
    readonly attestors: readonly string[];
  };
  readonly tron: {
    readonly forwarderFactory: string;
    readonly forwarderImplementation: string;
    readonly accountFactory: string;
    readonly accountImplementation: string;
    readonly feeRecipient: string;
    readonly attestors: readonly string[];
  };
  readonly solana: {
    readonly programId: string;
    readonly feeRecipient: string;
    readonly attestors: readonly string[];
  };
}

/** The deployment as address bytes. */
export interface ResolvedDeployment {
  readonly evm: {
    readonly forwarderFactory: Uint8Array;
    readonly forwarderImplementation: Uint8Array;
    readonly feeRecipient: Uint8Array;
    readonly attestors: readonly Uint8Array[];
  };
  readonly tron: {
    readonly forwarderFactory: Uint8Array;
    readonly forwarderImplementation: Uint8Array;
    readonly accountFactory: Uint8Array;
    readonly accountImplementation: Uint8Array;
    readonly feeRecipient: Uint8Array;
    readonly attestors: readonly Uint8Array[];
  };
  readonly solana: {
    readonly programId: Uint8Array;
    readonly feeRecipient: Uint8Array;
    readonly attestors: readonly Uint8Array[];
  };
}

/** The screening keys of a family: at least one, at most the contract's limit, none twice. */
function attestorSet(
  given: readonly string[] | undefined,
  parse: (address: string) => Uint8Array,
): Uint8Array[] {
  if (!Array.isArray(given) || given.length === 0 || given.length > MAX_ATTESTORS) {
    throw new RangeError(`A deployment names 1 to ${String(MAX_ATTESTORS)} screening keys`);
  }
  const keys = given.map((address: string) => parse(address));
  const seen = new Set(keys.map((key) => key.join(',')));
  if (seen.size !== keys.length) throw new RangeError('A screening key is named twice');
  return keys;
}

/** Parses every address; throws on a malformed one, so the API never starts half-configured. */
export function resolveDeployment(deployment: Deployment): ResolvedDeployment {
  return {
    evm: {
      forwarderFactory: parseEvmAddress(deployment.evm.forwarderFactory),
      forwarderImplementation: parseEvmAddress(deployment.evm.forwarderImplementation),
      feeRecipient: parseEvmAddress(deployment.evm.feeRecipient),
      attestors: attestorSet(deployment.evm.attestors, parseEvmAddress),
    },
    tron: {
      forwarderFactory: parseTronAddress(deployment.tron.forwarderFactory),
      forwarderImplementation: parseTronAddress(deployment.tron.forwarderImplementation),
      accountFactory: parseTronAddress(deployment.tron.accountFactory),
      accountImplementation: parseTronAddress(deployment.tron.accountImplementation),
      feeRecipient: parseTronAddress(deployment.tron.feeRecipient),
      attestors: attestorSet(deployment.tron.attestors, parseTronAddress),
    },
    solana: {
      programId: parseSolanaAddress(deployment.solana.programId),
      feeRecipient: parseSolanaAddress(deployment.solana.feeRecipient),
      attestors: attestorSet(deployment.solana.attestors, parseSolanaAddress),
    },
  };
}
