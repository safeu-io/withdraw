/**
 * Public nodes answer only so many questions in a short time, and now and then not at all.
 * The tool asks a node many small questions in a row (one receive address after the other),
 * so a question that fails is asked again after a pause, a few times, before the tool gives up.
 * Only reading is ever repeated here: asking twice changes nothing.
 */
import { isRevert } from './evm.js';

// Browsers and Node both have it; this package is built without either's list of what exists.
declare const setTimeout: (callback: () => void, milliseconds: number) => unknown;

export interface Patience {
  /** How often a question is asked at most. Default 5. */
  readonly tries?: number;
  /** The pause before the second try, in milliseconds; it doubles with each further try. Default 500. */
  readonly pauseMs?: number;
  /** For tests. */
  readonly wait?: (milliseconds: number) => Promise<void>;
}

/**
 * The same node, asked with patience. An answer that a contract refused the call is final and
 * is not asked again.
 */
export function patient<Question extends readonly unknown[]>(
  ask: (...question: Question) => Promise<unknown>,
  options: Patience = {},
): (...question: Question) => Promise<unknown> {
  const tries = options.tries ?? 5;
  const pauseMs = options.pauseMs ?? 500;
  if (!Number.isInteger(tries) || tries < 1 || tries > 10) {
    throw new RangeError('The number of tries must be between 1 and 10');
  }
  if (!Number.isFinite(pauseMs) || pauseMs < 0 || pauseMs > 10_000) {
    throw new RangeError('The pause must be between 0 and 10 seconds');
  }
  const wait =
    options.wait ??
    ((milliseconds: number) => new Promise<void>((resolve) => setTimeout(resolve, milliseconds)));
  return async (...question) => {
    for (let attempt = 1; ; attempt++) {
      try {
        return await ask(...question);
      } catch (error) {
        if (attempt >= tries || isRevert(error)) throw error;
        await wait(pauseMs * 2 ** (attempt - 1));
      }
    }
  };
}
