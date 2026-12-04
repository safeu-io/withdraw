import { describe, expect, it } from 'vitest';
import { patient } from '../src/index.js';
import type { ReadNode, TronReadNode } from '../src/index.js';

describe('asking a public node with patience', () => {
  const waits: number[] = [];
  const wait = (milliseconds: number): Promise<void> => {
    waits.push(milliseconds);
    return Promise.resolve();
  };
  /** A node that fails `failures` times and then answers with the question itself. */
  const node = (failures: number, error: Error = new Error('HTTP 429')) => {
    let asked = 0;
    const read: ReadNode = (method, params) => {
      asked += 1;
      return asked <= failures ? Promise.reject(error) : Promise.resolve({ method, params });
    };
    return { read, asked: () => asked };
  };

  it('passes a question and its answer through unchanged', async () => {
    waits.length = 0;
    const { read, asked } = node(0);
    expect(await patient(read, { wait })('eth_call', [1, 'latest'])).toEqual({
      method: 'eth_call',
      params: [1, 'latest'],
    });
    expect(asked()).toBe(1);
    expect(waits).toEqual([]);
    // A Tron node's shape as well.
    const tron: TronReadNode = (path, body) => Promise.resolve({ path, body });
    expect(await patient(tron, { wait })('wallet/getcontract', { value: 'T' })).toEqual({
      path: 'wallet/getcontract',
      body: { value: 'T' },
    });
  });

  it('asks again after a pause that doubles', async () => {
    waits.length = 0;
    const { read, asked } = node(3);
    expect(await patient(read, { wait })('eth_gasPrice', [])).toEqual({
      method: 'eth_gasPrice',
      params: [],
    });
    expect(asked()).toBe(4);
    expect(waits).toEqual([500, 1000, 2000]);
  });

  it('gives up after the number of tries, with the node’s own error', async () => {
    waits.length = 0;
    const { read, asked } = node(99);
    await expect(patient(read, { wait, tries: 3, pauseMs: 100 })('eth_call', [])).rejects.toThrow(
      'HTTP 429',
    );
    expect(asked()).toBe(3);
    expect(waits).toEqual([100, 200]);
  });

  it('does not ask again when a contract refused the call', async () => {
    waits.length = 0;
    for (const refusal of [
      Object.assign(new Error('execution reverted'), { code: -32000 }),
      Object.assign(new Error('refused'), { code: 3 }),
    ]) {
      const { read, asked } = node(99, refusal);
      await expect(patient(read, { wait })('eth_call', [])).rejects.toBe(refusal);
      expect(asked()).toBe(1);
    }
    expect(waits).toEqual([]);
  });

  it('refuses settings that make no sense', () => {
    const { read } = node(0);
    expect(() => patient(read, { tries: 0 })).toThrow(/between 1 and 10/);
    expect(() => patient(read, { tries: 11 })).toThrow(/between 1 and 10/);
    expect(() => patient(read, { pauseMs: -1 })).toThrow(/between 0 and 10 seconds/);
    expect(() => patient(read, { pauseMs: 60_000 })).toThrow(/between 0 and 10 seconds/);
  });
});
