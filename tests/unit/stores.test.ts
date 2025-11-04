import { describe, it, expect } from 'vitest';
import { BeliefStore, CommitmentLedger } from '../../src/stores';
import type { Message, Commitment, Truth } from '../../src/types';
import { nowSec } from '../../src/utils';
import type { LlmBeliefOracle, OracleVerdict } from '../../src/logic';

class RecordingOracle implements LlmBeliefOracle {
  public entailedByCalls: { query: { text: string; aboutTime?: number }; workingSetLength: number }[] = [];
  public contradictsCalls: { a: string; b: string }[] = [];
  constructor(
    private opts: {
      entailedVerdict?: Truth | ((query: { text: string; aboutTime?: number }, workingSetLength: number) => Truth);
      contradictVerdict?: (a: string, b: string) => Truth;
    } = {}
  ) {}

  async entailedBy(
    query: { text: string; aboutTime?: number },
    workingSet: any[]
  ): Promise<OracleVerdict> {
    this.entailedByCalls.push({ query, workingSetLength: workingSet.length });
    const verdict =
      typeof this.opts.entailedVerdict === 'function'
        ? this.opts.entailedVerdict(query, workingSet.length)
        : this.opts.entailedVerdict ?? 'U';
    return { verdict };
  }

  async contradicts(a: any, b: any): Promise<OracleVerdict> {
    this.contradictsCalls.push({ a: a.text, b: b.text });
    const verdict = this.opts.contradictVerdict
      ? this.opts.contradictVerdict(a.text, b.text)
      : 'U';
    return { verdict };
  }
}

describe('stores (in-memory fallback)', () => {
  it('BeliefStore.addGullibleFromInform inserts belief and allCurrent returns it', async () => {
    const bs = new BeliefStore(new RecordingOracle(), 'assistant');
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

  it('BeliefStore.addGullibleFromInform checks contradictions and retires conflicting beliefs', async () => {
    const oracle = new RecordingOracle({
      contradictVerdict: (a, b) => (a.includes('not') && b.includes('blue') ? 'T' : 'U'),
    });
    const bs = new BeliefStore(oracle, 'assistant');
    const now = nowSec();
    await bs.addGullibleFromInform({
      id: 1,
      type: 'INFORM',
      src: 'u',
      dst: 'assistant',
      sentAt: now,
      conversationId: 'c',
      content: { kind: 'INFORM', factText: 'sky is blue' },
    });
    await bs.addGullibleFromInform({
      id: 2,
      type: 'INFORM',
      src: 'u',
      dst: 'assistant',
      sentAt: now + 1,
      conversationId: 'c',
      content: { kind: 'INFORM', factText: 'sky is not blue' },
    });
    expect(oracle.contradictsCalls.length).toBeGreaterThan(0);
    const current = bs.allCurrent();
    expect(current.length).toBe(1);
    expect(current[0]?.text).toBe('sky is not blue');
  });

  it('BeliefStore.B delegates to oracle entailedBy verdicts', async () => {
    const oracle = new RecordingOracle({
      entailedVerdict: () => 'F',
    });
    const bs = new BeliefStore(oracle, 'assistant');
    const truth = await bs.B('cats are cute');
    expect(truth).toBe('F');
    expect(oracle.entailedByCalls.length).toBe(1);
    expect(oracle.entailedByCalls[0]?.query.text).toBe('cats are cute');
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
