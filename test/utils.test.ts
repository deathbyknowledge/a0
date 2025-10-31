import { describe, it, expect } from 'vitest';
import { stableStringify, actionHash } from '../src/utils';

describe('utils', () => {
  it('stableStringify sorts object keys', () => {
    const a = { b: 1, a: 2 };
    const b = { a: 2, b: 1 };
    expect(stableStringify(a)).toBe(stableStringify(b));
  });

  it('actionHash is stable across key order', () => {
    const x = { kind: 'DO', name: 'x', args: { z: 1, a: 2 } } as any;
    const y = { kind: 'DO', name: 'x', args: { a: 2, z: 1 } } as any;
    expect(actionHash(x)).toBe(actionHash(y));
    const x2 = { kind: 'DO', name: 'x', args: { a: { b: 2, c: [3, 4]}, z: 1 } } as any;
    const y2 = { kind: 'DO', name: 'x', args: { a: { b: 2, c: [3, 4]}, z: 1 } } as any;
    expect(actionHash(x2)).toBe(actionHash(y2));
  });
});

