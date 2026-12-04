/**
 * SCFU's price list for the network service charge (decision D125).
 *
 * The network service charge is SCFU's own price for sending a transaction and paying the
 * network. For payments that are forwarded automatically nobody looks at a screen at that
 * moment, so the price comes from a published list: one amount per network and kind of
 * forward, in versions, each with the day it was announced and the day it takes effect.
 *
 * The rule the list itself enforces: a charge may only go up 30 days after the increase was
 * announced. A charge may go down, and a network may be added, from one day to the next.
 *
 * Amounts are in millionths of a US dollar (one stablecoin counts as one dollar), written as
 * decimal strings like every amount.
 */
import { isChainId } from './chains.js';
import type { ChainId } from './chains.js';

/** How long before it takes effect an increase must have been announced, in days. */
export const INCREASE_NOTICE_DAYS = 30;

/** The most any single charge may be: 1,000 US dollars. A larger figure is a mistake. */
const MAX_CHARGE_MICRO_USD = 1_000_000_000n;

/** What forwarding from a receive address costs on one network. */
export interface NetworkCharges {
  /** The first forward from a receive address, which also sets the address up on the network. */
  readonly firstForward: bigint;
  /** Every later forward from the same address. */
  readonly forward: bigint;
  /**
   * Tron only: setting up the owner's main account, once, before the first forward to it. It is
   * charged on top of that forward's own charge.
   */
  readonly accountSetup?: bigint;
}

export interface PriceListVersion {
  /** 1 for the first list, then one more with every change. */
  readonly version: number;
  /** The day the version was made public, as YYYY-MM-DD (UTC). */
  readonly announcedOn: string;
  /** The day it takes effect, from 00:00 UTC, as YYYY-MM-DD. */
  readonly effectiveFrom: string;
  readonly charges: Readonly<Partial<Record<ChainId, NetworkCharges>>>;
}

export interface PriceList {
  /** Every version, oldest first. Earlier versions stay in the list: they are its history. */
  readonly versions: readonly PriceListVersion[];
}

const DAY_MS = 24 * 60 * 60 * 1000;
const CHARGE_NAMES = ['firstForward', 'forward', 'accountSetup'] as const;

function fail(message: string): never {
  throw new Error(`The price list is malformed: ${message}`);
}

/** A calendar day as the moment it starts in UTC; refuses anything that is not a real day. */
function dayStart(value: unknown, what: string): number {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    fail(`${what} must be a day written as YYYY-MM-DD`);
  }
  const time = Date.parse(`${value}T00:00:00Z`);
  if (Number.isNaN(time) || new Date(time).toISOString().slice(0, 10) !== value) {
    fail(`${what} is not a day that exists`);
  }
  return time;
}

function charge(value: unknown, what: string): bigint {
  if (typeof value !== 'string' || !/^(0|[1-9]\d*)$/.test(value)) {
    fail(`${what} must be a whole number of millionths of a dollar, written as a string`);
  }
  const amount = BigInt(value);
  if (amount > MAX_CHARGE_MICRO_USD) fail(`${what} is above 1,000 dollars`);
  return amount;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function networkCharges(chainId: ChainId, value: unknown, what: string): NetworkCharges {
  if (!isRecord(value)) fail(`${what} must name its charges`);
  for (const name of Object.keys(value)) {
    if (!(CHARGE_NAMES as readonly string[]).includes(name)) {
      fail(`${what} has a charge this list does not know: ${name}`);
    }
  }
  const charges = {
    firstForward: charge(value.firstForward, `${what}.firstForward`),
    forward: charge(value.forward, `${what}.forward`),
  };
  // Only on Tron is the owner's main account something SCFU has to set up.
  if (chainId === 'tron') {
    return { ...charges, accountSetup: charge(value.accountSetup, `${what}.accountSetup`) };
  }
  if (value.accountSetup !== undefined) fail(`${what}.accountSetup exists on Tron only`);
  return charges;
}

/**
 * Reads a price list from its JSON form and checks all of it: the versions' order, every
 * amount, and that no charge goes up without the notice. Throws with what is wrong.
 */
export function parsePriceList(value: unknown): PriceList {
  if (!isRecord(value) || !Array.isArray(value.versions) || value.versions.length === 0) {
    fail('it must hold at least one version');
  }
  const versions: PriceListVersion[] = [];
  for (const [index, entry] of (value.versions as unknown[]).entries()) {
    const what = `version ${String(index + 1)}`;
    if (!isRecord(entry)) fail(`${what} is not a version`);
    if (entry.version !== index + 1) fail(`versions must be numbered 1, 2, 3 in their order`);
    const announced = dayStart(entry.announcedOn, `${what}.announcedOn`);
    const effective = dayStart(entry.effectiveFrom, `${what}.effectiveFrom`);
    if (announced > effective) fail(`${what} takes effect before it is announced`);
    if (!isRecord(entry.charges) || Object.keys(entry.charges).length === 0) {
      fail(`${what} must hold charges for at least one network`);
    }
    const charges: Partial<Record<ChainId, NetworkCharges>> = {};
    for (const [chainId, figures] of Object.entries(entry.charges)) {
      if (!isChainId(chainId)) fail(`${what} names a network that does not exist: ${chainId}`);
      charges[chainId] = networkCharges(chainId, figures, `${what}.charges.${chainId}`);
    }

    const earlier = versions.at(-1);
    if (earlier) {
      if (effective <= dayStart(earlier.effectiveFrom, 'effectiveFrom')) {
        fail(`${what} must take effect later than the version before it`);
      }
      if (announced < dayStart(earlier.announcedOn, 'announcedOn')) {
        fail(`${what} is announced before the version before it`);
      }
      const noticed = effective - announced >= INCREASE_NOTICE_DAYS * DAY_MS;
      for (const [chainId, before] of Object.entries(earlier.charges) as [
        ChainId,
        NetworkCharges,
      ][]) {
        const after = charges[chainId];
        // A network that is on the list stays on it: its users were told a price.
        if (!after) fail(`${what} drops ${chainId}, which the version before it lists`);
        for (const name of CHARGE_NAMES) {
          const was = before[name];
          const is = after[name];
          if (was !== undefined && is !== undefined && is > was && !noticed) {
            fail(
              `${what} raises ${chainId}.${name} with less than ` +
                `${String(INCREASE_NOTICE_DAYS)} days between its announcement and its effect`,
            );
          }
        }
      }
    }
    versions.push({
      version: index + 1,
      announcedOn: entry.announcedOn as string,
      effectiveFrom: entry.effectiveFrom as string,
      charges,
    });
  }
  return { versions };
}

/**
 * The version in force at a moment: the newest one whose day has come. Undefined before the
 * first version takes effect.
 */
export function priceListInForce(list: PriceList, at: Date): PriceListVersion | undefined {
  const now = at.getTime();
  return list.versions.findLast(
    (version) => Date.parse(`${version.effectiveFrom}T00:00:00Z`) <= now,
  );
}

/** The versions that are announced and not in force yet, oldest first. */
export function priceListAnnounced(list: PriceList, at: Date): PriceListVersion[] {
  const now = at.getTime();
  return list.versions.filter((version) => Date.parse(`${version.effectiveFrom}T00:00:00Z`) > now);
}

/** A version in its published form: every amount a decimal string. */
export function priceListVersionJson(version: PriceListVersion): Record<string, unknown> {
  return {
    version: version.version,
    announcedOn: version.announcedOn,
    effectiveFrom: version.effectiveFrom,
    charges: Object.fromEntries(
      Object.entries(version.charges).map(([chainId, charges]) => [
        chainId,
        Object.fromEntries(
          Object.entries(charges).map(([name, amount]) => [name, (amount as bigint).toString()]),
        ),
      ]),
    ),
  };
}
