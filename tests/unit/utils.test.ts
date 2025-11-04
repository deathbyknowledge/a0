import { describe, it, expect } from 'vitest';
import { stableStringify, actionKey, actionCancelKey, nowSec } from '../../src/utils';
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

describe('actionKey', () => {
  it('is stable across key order', () => {
    const x = { kind: 'DO', name: 'x', args: { z: 1, a: 2 } } as any;
    const y = { kind: 'DO', name: 'x', args: { a: 2, z: 1 } } as any;
    expect(actionKey(x)).toBe(actionKey(y));
    const x2 = { kind: 'DO', name: 'x', args: { a: { b: 2, c: [3, 4]}, z: 1 } } as any;
    const y2 = { kind: 'DO', name: 'x', args: { a: { b: 2, c: [3, 4]}, z: 1 } } as any;
    expect(actionKey(x2)).toBe(actionKey(y2));
  });

  it('produces different keys for different actions', () => {
    const a = { kind: 'DO', name: 'action1', args: {} } as Action;
    const b = { kind: 'DO', name: 'action2', args: {} } as Action;
    expect(actionKey(a)).not.toBe(actionKey(b));
  });

  it('includes time in key', () => {
    const a = { kind: 'DO', name: 'test', args: {}, t: 100 } as Action;
    const b = { kind: 'DO', name: 'test', args: {}, t: 200 } as Action;
    expect(actionKey(a)).not.toBe(actionKey(b));
  });

  it('handles INFORM actions', () => {
    const action: Action = { kind: 'INFORM', to: 'user', factText: 'hello', t: 100 };
    const hash = actionKey(action);
    expect(hash).toContain('sha256:');
  });

  it('handles REQUEST actions', () => {
    const action: Action = { 
      kind: 'REQUEST', 
      to: 'agent', 
      action: { kind: 'DO', name: 'help', args: {} },
      t: 100,
    };
    const hash = actionKey(action);
    expect(hash).toContain('sha256:');
  });
});

describe('actionCancelKey', () => {
  it('strips time from key calculation', () => {
    const a = { kind: 'DO', name: 'test', args: {}, t: 100 } as Action;
    const b = { kind: 'DO', name: 'test', args: {}, t: 200 } as Action;
    // Cancel keys should be the same despite different times
    expect(actionCancelKey(a)).toBe(actionCancelKey(b));
  });

  it('still differentiates by action content', () => {
    const a = { kind: 'DO', name: 'action1', args: {}, t: 100 } as Action;
    const b = { kind: 'DO', name: 'action2', args: {}, t: 100 } as Action;
    expect(actionCancelKey(a)).not.toBe(actionCancelKey(b));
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
    expect(actionCancelKey(a)).toBe(actionCancelKey(b));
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
});

