import { describe, it, expect } from 'vitest';
import { actionKey, actionCancelKey } from '../../src/utils';
import { CommitmentLedger } from '../../src/stores';
import type { Commitment, Action } from '../../src/types';

describe('Time-independent cancellation', () => {
  it('UNREQUEST cancels actions scheduled at different times', () => {
    const ledger = new CommitmentLedger();
    
    // Schedule action at t=1000
    const action1: Action = { kind: 'DO', name: 'echo', args: { message: 'hello' }, t: 1000 };
    const c1: Commitment = {
      id: 'c1',
      toAgentId: 'bot',
      payload: action1,
      actionKey: actionKey(action1),
      actionCancelKey: actionCancelKey(action1),
      dueAt: 1000,
      status: 'pending',
      createdAt: 900,
      updatedAt: 900,
    };
    ledger.add(c1);
    
    // Schedule same action at t=2000
    const action2: Action = { kind: 'DO', name: 'echo', args: { message: 'hello' }, t: 2000 };
    const c2: Commitment = {
      id: 'c2',
      toAgentId: 'bot',
      payload: action2,
      actionKey: actionKey(action2),
      actionCancelKey: actionCancelKey(action2),
      dueAt: 2000,
      status: 'pending',
      createdAt: 900,
      updatedAt: 900,
    };
    ledger.add(c2);
    
    // Verify different actionKeys but same cancelKey
    expect(actionKey(action1)).not.toBe(actionKey(action2));
    expect(actionCancelKey(action1)).toBe(actionCancelKey(action2));
    
    // UNREQUEST with different time should cancel both
    const unrequestAction: Action = { kind: 'DO', name: 'echo', args: { message: 'hello' }, t: 999 };
    const cancelKey = actionCancelKey(unrequestAction);
    
    const canceledCount = ledger.cancelByCancelKey(cancelKey);
    
    expect(canceledCount).toBe(2);
    expect(ledger.pending().length).toBe(0);
  });

  it('REFRAIN prevents commitment regardless of time', () => {
    const ledger = new CommitmentLedger();
    
    // Add REFRAIN commitment for action (time-independent)
    const refrainAction: Action = { 
      kind: 'REFRAIN', 
      action: { kind: 'DO', name: 'leak', args: { data: 'secret' } }
    };
    const refrainCommit: Commitment = {
      id: 'r1',
      toAgentId: 'bot',
      payload: refrainAction,
      actionKey: actionKey(refrainAction),
      actionCancelKey: actionCancelKey(refrainAction),
      dueAt: 1000,
      status: 'pending',
      createdAt: 900,
      updatedAt: 900,
    };
    ledger.add(refrainCommit);
    
    // Try to add conflicting action at different time
    const action: Action = { kind: 'DO', name: 'leak', args: { data: 'secret' }, t: 2000 };
    const actionCommit: Commitment = {
      id: 'a1',
      toAgentId: 'bot',
      payload: action,
      actionKey: actionKey(action),
      actionCancelKey: actionCancelKey(action),
      dueAt: 2000,
      status: 'pending',
      createdAt: 900,
      updatedAt: 900,
    };
    
    // Should throw conflict error (checked by cancel key, not action key)
    expect(() => ledger.add(actionCommit)).toThrow('conflict');
  });

  it('actionCancelKey strips time from nested actions', () => {
    const a1: Action = {
      kind: 'REQUEST',
      to: 'bot',
      action: { kind: 'DO', name: 'help', args: {}, t: 100 },
      t: 200,
    };
    const a2: Action = {
      kind: 'REQUEST',
      to: 'bot',
      action: { kind: 'DO', name: 'help', args: {}, t: 999 },
      t: 888,
    };
    
    expect(actionCancelKey(a1)).toBe(actionCancelKey(a2));
  });
});

