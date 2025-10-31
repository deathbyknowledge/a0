import { describe, it, expect } from 'vitest';
import { Agent } from '../src/agent';

const stubBus: any = {
  send() {},
  drainInbox() { return []; },
};

class StubBeliefs {
  constructor(private texts: string[]) {}
  allCurrent() { return this.texts.map((t, i) => ({ id: String(i), text: t, assertedAt: 0, current: true, agentId: 'assistant' })); }
  B(query: string, aboutTime?: number) { return this.texts.some(t => t.toLowerCase().includes(query.toLowerCase())) ? 'T' : 'U'; }
}
class StubCommits {
  constructor(private hashes: Set<string>) {}
  byHash(h: string) { return this.hashes.has(h) ? [{ id: 'x', actionHash: h, status: 'pending' }] as any : []; }
}

describe('Agent.evalMental', () => {
  it('evaluates TRUE and B/OR/AND/NOT basics', async () => {
    const beliefs = new StubBeliefs(['cats are cute']);
    const commits = new StubCommits(new Set());
    const caps = { get: (_: string) => undefined };
    const a = new Agent('assistant', stubBus, beliefs as any, commits as any, caps as any, []);

    expect(await a.evalMental({ kind: 'TRUE' })).toBe('T');
    expect(await a.evalMental({ kind: 'B', queryText: 'cats' })).toBe('T');
    expect(await a.evalMental({ kind: 'B', queryText: 'dogs' })).toBe('U');
    expect(await a.evalMental({ kind: 'NOT', child: { kind: 'B', queryText: 'dogs' } })).toBe('U');
    expect(await a.evalMental({ kind: 'AND', children: [{ kind: 'TRUE' }, { kind: 'B', queryText: 'cats' }] })).toBe('T');
    expect(await a.evalMental({ kind: 'OR', children: [{ kind: 'B', queryText: 'dogs' }, { kind: 'B', queryText: 'cats' }] })).toBe('T');
  });
});
