import { describe, it, expect } from 'vitest';
import { BeliefStore, CommitmentLedger } from '../src/stores';
import type { Message, Commitment } from '../src/types';
import { nowSec } from '../src/utils';
import type { LlmBeliefOracle, OracleVerdict } from '../src/logic';

class DummyOracle implements LlmBeliefOracle {
  async entailedBy(): Promise<OracleVerdict> { throw new Error('unimplemented'); }
}

describe('stores (in-memory fallback)', () => {
  it('BeliefStore.addGullibleFromInform inserts belief and allCurrent returns it', async () => {
    const bs = new BeliefStore(new DummyOracle());
    const msg: Message = {
      id: 1,
      type: 'INFORM',
      src: 'u',
      dst: 'a',
      sentAt: nowSec(),
      conversationId: 'c',
      content: { kind: 'INFORM', factText: 'sky is blue' },
    };
    await bs.addGullibleFromInform(msg);
    const all = bs.allCurrent();
    expect(all.length).toBe(1);
    expect(all[0].text).toContain('sky is blue');
  });

  it('CommitmentLedger add/due/cancel and REFRAIN conflicts', () => {
    const cl = new CommitmentLedger();
    const base: Omit<Commitment, 'id'> = {
      toAgentId: 'assistant',
      payload: { kind: 'DO', name: 'respond', args: { to: 'u' } },
      actionHash: 'h1',
      dueAt: nowSec(),
      status: 'pending',
      createdAt: nowSec(),
      updatedAt: nowSec(),
      causeMsgId: 1,
    };
    const c1: Commitment = { ...base, id: 'c1' };
    cl.add(c1);
    expect(cl.due(nowSec()).length).toBe(1);
    expect(cl.byHash('h1').length).toBe(1);
    expect(cl.cancelByHash('h1')).toBe(1);

    // conflict: add REFRAIN when pending normal exists
    const c2: Commitment = { ...base, id: 'c2' };
    cl.add(c2);
    const refrain: Commitment = { ...base, id: 'c3', payload: { kind: 'REFRAIN', action: base.payload }};
    expect(() => cl.add(refrain)).toThrow();
  });
});

