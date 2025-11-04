import { describe, it, expect } from 'vitest';
import { stableStringify, actionHash, actionCancelHash, nowSec } from '../../src/utils';
import type { Action } from '../../src/types';

describe('stableStringify', () => {
  it('sorts object keys', () => {
    const a = { b: 1, a: 2 };
    const b = { a: 2, b: 1 };
    expect(stableStringify(a)).toBe(stableStringify(b));
  });

  it('handles nested objects', () => {
    const a = { outer: { b: 1, a: 2 }, x: 3 };
    const b = { x: 3, outer: { a: 2, b: 1 } };
    expect(stableStringify(a)).toBe(stableStringify(b));
  });

  it('handles arrays', () => {
    const a = { items: [1, 2, 3] };
    const b = { items: [1, 2, 3] };
    expect(stableStringify(a)).toBe(stableStringify(b));
  });

  it('handles circular references gracefully', () => {
    const obj: any = { a: 1 };
    obj.self = obj;
    // Should not throw, handles circular refs by returning null
    expect(() => stableStringify(obj)).not.toThrow();
  });

  it('handles primitives', () => {
    expect(stableStringify(42)).toBe('42');
    expect(stableStringify('hello')).toBe('"hello"');
    expect(stableStringify(null)).toBe('null');
    expect(stableStringify(true)).toBe('true');
  });

  it('handles deep nesting', () => {
    const deep = {
      level1: {
        level2: {
          level3: {
            level4: {
              value: 'deep',
            },
          },
        },
      },
    };
    expect(stableStringify(deep)).toContain('deep');
  });
});

describe('actionHash', () => {
  it('is stable across key order', () => {
    const x = { kind: 'DO', name: 'x', args: { z: 1, a: 2 } } as any;
    const y = { kind: 'DO', name: 'x', args: { a: 2, z: 1 } } as any;
    expect(actionHash(x)).toBe(actionHash(y));
    const x2 = { kind: 'DO', name: 'x', args: { a: { b: 2, c: [3, 4]}, z: 1 } } as any;
    const y2 = { kind: 'DO', name: 'x', args: { a: { b: 2, c: [3, 4]}, z: 1 } } as any;
    expect(actionHash(x2)).toBe(actionHash(y2));
  });

  it('produces different hashes for different actions', () => {
    const a = { kind: 'DO', name: 'action1', args: {} } as Action;
    const b = { kind: 'DO', name: 'action2', args: {} } as Action;
    expect(actionHash(a)).not.toBe(actionHash(b));
  });

  it('includes time in hash', () => {
    const a = { kind: 'DO', name: 'test', args: {}, t: 100 } as Action;
    const b = { kind: 'DO', name: 'test', args: {}, t: 200 } as Action;
    expect(actionHash(a)).not.toBe(actionHash(b));
  });

  it('handles INFORM actions', () => {
    const action: Action = { kind: 'INFORM', to: 'user', factText: 'hello', t: 100 };
    const hash = actionHash(action);
    expect(hash).toContain('sha256:');
  });

  it('handles REQUEST actions', () => {
    const action: Action = { 
      kind: 'REQUEST', 
      to: 'agent', 
      action: { kind: 'DO', name: 'help', args: {} },
      t: 100,
    };
    const hash = actionHash(action);
    expect(hash).toContain('sha256:');
  });
});

describe('actionCancelHash', () => {
  it('strips time from hash calculation', () => {
    const a = { kind: 'DO', name: 'test', args: {}, t: 100 } as Action;
    const b = { kind: 'DO', name: 'test', args: {}, t: 200 } as Action;
    // Cancel hashes should be the same despite different times
    expect(actionCancelHash(a)).toBe(actionCancelHash(b));
  });

  it('still differentiates by action content', () => {
    const a = { kind: 'DO', name: 'action1', args: {}, t: 100 } as Action;
    const b = { kind: 'DO', name: 'action2', args: {}, t: 100 } as Action;
    expect(actionCancelHash(a)).not.toBe(actionCancelHash(b));
  });

  it('strips time from nested actions', () => {
    const a: Action = { 
      kind: 'REQUEST', 
      to: 'agent', 
      action: { kind: 'DO', name: 'help', args: {}, t: 100 },
      t: 200,
    };
    const b: Action = { 
      kind: 'REQUEST', 
      to: 'agent', 
      action: { kind: 'DO', name: 'help', args: {}, t: 999 },
      t: 888,
    };
    expect(actionCancelHash(a)).toBe(actionCancelHash(b));
  });
});

describe('nowSec', () => {
  it('returns current time in seconds', () => {
    const now = nowSec();
    const jsNow = Math.floor(Date.now() / 1000);
    // Should be very close (within 1 second)
    expect(Math.abs(now - jsNow)).toBeLessThan(2);
  });

  it('returns an integer', () => {
    const now = nowSec();
    expect(Number.isInteger(now)).toBe(true);
  });

  it('increases over time', async () => {
    const t1 = nowSec();
    await new Promise(resolve => setTimeout(resolve, 1100)); // Wait 1.1 seconds
    const t2 = nowSec();
    expect(t2).toBeGreaterThan(t1);
  });
});

