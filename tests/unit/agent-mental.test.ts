import { describe, it, expect } from 'vitest';
import { Agent } from '../../src/agent';
import type { Message, Commitment, Action, Belief } from '../../src/types';
import { actionKey, actionCancelKey } from '../../src/utils';
import { DslEngine } from '../../src/engine';
import type { DslCommitRuleSpec } from '../../src/dsl';

const stubBus: any = {
  send() {},
  drainInbox() { return []; },
  getMessage(id: number) { 
    return { 
      id, 
      type: 'INFORM', 
      src: 'user', 
      dst: 'assistant', 
      sentAt: 0, 
      conversationId: 'default', 
      content: { kind: 'INFORM', factText: 'test' } 
    }; 
  },
};

class StubBeliefs {
  private beliefs: Belief[] = [];
  constructor(private texts: string[]) {
    this.beliefs = texts.map((t, i) => ({ 
      id: String(i), 
      text: t, 
      assertedAt: 0, 
      current: true, 
      agentId: 'assistant' 
    }));
  }
  allCurrent() { return this.beliefs; }
  async B(query: string, aboutTime?: number) { 
    return this.texts.some(t => t.toLowerCase().includes(query.toLowerCase())) ? 'T' : 'U'; 
  }
  async addGullibleFromInform(msg: Message) {
    const belief: Belief = {
      id: crypto.randomUUID(),
      text: (msg.content as any).factText,
      assertedAt: msg.sentAt,
      current: true,
      agentId: 'assistant',
    };
    this.beliefs.push(belief);
    this.texts.push(belief.text);
    return belief;
  }
}

class StubCommits {
  private commits: Commitment[] = [];
  constructor(private hashes: Set<string>) {}
  byKey(h: string) { 
    return this.commits.filter(c => c.actionKey === h && c.status === 'pending');
  }
  byCancelKey(h: string) { 
    return this.commits.filter(c => c.actionCancelKey === h && c.status === 'pending');
  }
  add(c: Commitment) {
    const isRefrain = c.payload.kind === 'REFRAIN';
    const conflicts = this.byCancelKey(c.actionCancelKey).filter((x) => x.id !== c.id);
    if (isRefrain && conflicts.some((x) => x.payload.kind !== 'REFRAIN')) {
      throw new Error('conflict: REFRAIN vs existing action');
    }
    if (!isRefrain && conflicts.some((x) => x.payload.kind === 'REFRAIN')) {
      throw new Error('conflict: action vs existing REFRAIN');
    }
    this.commits.push(c);
  }
  due(now: number) {
    return this.commits.filter(c => c.status === 'pending' && c.dueAt <= now);
  }
  updateStatus(id: string, status: Commitment['status'], now: number) {
    const c = this.commits.find(x => x.id === id);
    if (c) {
      c.status = status;
      c.updatedAt = now;
    }
  }
  cancelByKey(hash: string) {
    let n = 0;
    for (const c of this.commits) {
      if (c.actionKey === hash && c.status === 'pending') {
        c.status = 'canceled';
        n++;
      }
    }
    return n;
  }
  cancelByCancelKey(hash: string) {
    let n = 0;
    for (const c of this.commits) {
      if (c.actionCancelKey === hash && c.status === 'pending') {
        c.status = 'canceled';
        n++;
      }
    }
    return n;
  }
}

describe('Agent.evalMental', () => {
  it('evaluates TRUE and B/OR/AND/NOT basics', async () => {
    const beliefs = new StubBeliefs(['cats are cute']);
    const commits = new StubCommits(new Set());
    const caps = { get: (_: string) => undefined };
    const a = new Agent('assistant', stubBus, beliefs as any, commits as any, caps as any);

    expect(await a.evalMental({ kind: 'TRUE' })).toBe('T');
    expect(await a.evalMental({ kind: 'B', queryText: 'cats' })).toBe('T');
    expect(await a.evalMental({ kind: 'B', queryText: 'dogs' })).toBe('U');
    expect(await a.evalMental({ kind: 'NOT', child: { kind: 'B', queryText: 'dogs' } })).toBe('U');
    expect(await a.evalMental({ kind: 'AND', children: [{ kind: 'TRUE' }, { kind: 'B', queryText: 'cats' }] })).toBe('T');
    expect(await a.evalMental({ kind: 'OR', children: [{ kind: 'B', queryText: 'dogs' }, { kind: 'B', queryText: 'cats' }] })).toBe('T');
  });

  it('evaluates CMT (commitment) mental condition', async () => {
    const beliefs = new StubBeliefs([]);
    const action: Action = { kind: 'DO', name: 'respond', args: { to: 'user' } };
    const hash = actionKey(action);
    const cancelHash = actionCancelKey(action);
    const commits = new StubCommits(new Set([hash]));
    commits.add({
      id: 'c1',
      toAgentId: 'assistant',
      payload: action,
      actionKey: hash,
      actionCancelKey: cancelHash,
      dueAt: 100,
      status: 'pending',
      createdAt: 0,
      updatedAt: 0,
    });
    const caps = { get: (_: string) => undefined };
    const a = new Agent('assistant', stubBus, beliefs as any, commits as any, caps as any);

    // Should return T because commitment exists
    expect(await a.evalMental({ kind: 'CMT', action })).toBe('T');
    
    // Should return F for non-existent commitment
    const otherAction: Action = { kind: 'DO', name: 'other', args: {} };
    expect(await a.evalMental({ kind: 'CMT', action: otherAction })).toBe('F');
  });
});

describe('Agent.assimilateInbox', () => {
  it('adds beliefs from INFORM messages', async () => {
    const beliefs = new StubBeliefs([]);
    const commits = new StubCommits(new Set());
    const caps = { get: (_: string) => undefined };
    const a = new Agent('assistant', stubBus, beliefs as any, commits as any, caps as any);

    const msg: Message = {
      id: 1,
      type: 'INFORM',
      src: 'user',
      dst: 'assistant',
      sentAt: 100,
      conversationId: 'c1',
      content: { kind: 'INFORM', factText: 'the sky is blue' },
    };

    await a.assimilateInbox([msg]);
    
    const currentBeliefs = (beliefs as any).allCurrent();
    expect(currentBeliefs.length).toBe(1);
    expect(currentBeliefs[0].text).toBe('the sky is blue');
  });

  it('cancels commitments from UNREQUEST messages', async () => {
    const beliefs = new StubBeliefs([]);
    const action: Action = { kind: 'DO', name: 'respond', args: { to: 'user' } };
    const hash = actionKey(action);
    const cancelHash = actionCancelKey(action);
    const commits = new StubCommits(new Set([hash]));
    commits.add({
      id: 'c1',
      toAgentId: 'assistant',
      payload: action,
      actionKey: hash,
      actionCancelKey: cancelHash,
      dueAt: 100,
      status: 'pending',
      createdAt: 0,
      updatedAt: 0,
    });
    const caps = { get: (_: string) => undefined };
    const a = new Agent('assistant', stubBus, beliefs as any, commits as any, caps as any);

    const msg: Message = {
      id: 2,
      type: 'UNREQUEST',
      src: 'user',
      dst: 'assistant',
      sentAt: 110,
      conversationId: 'c1',
      content: { kind: 'UNREQUEST', action },
    };

    await a.assimilateInbox([msg]);
    
    expect(commits.byCancelKey(cancelHash).length).toBe(0); // Should be canceled
  });
});

describe('Agent.applyRules', () => {
  it('creates commitments from rule evaluation', async () => {
    const beliefs = new StubBeliefs(['I can help']);
    const commits = new StubCommits(new Set());
    const caps = { get: (name: string) => name === 'respond' ? { name: 'respond', exec: async () => {} } : undefined };
    
    // Create a rule that fires when there's an INFORM message
    const ruleSpec: DslCommitRuleSpec = {
      msgcond: ['?from', 'INFORM', '?text'],
      mntlcond: { kind: 'TRUE' },
      effects: [{ agent: 'assistant', action: { kind: 'DO', name: 'respond', args: { to: 'user' } } }]
    };
    
    const engine = new DslEngine([ruleSpec]);
    const a = new Agent('assistant', stubBus, beliefs as any, commits as any, caps as any);
    a.program = { engine };

    const msg: Message = {
      id: 1,
      type: 'INFORM',
      src: 'user',
      dst: 'assistant',
      sentAt: 100,
      conversationId: 'c1',
      content: { kind: 'INFORM', factText: 'hello' },
    };

    await a.applyProgram([msg], 100);
    
    const action: Action = { kind: 'DO', name: 'respond', args: { to: 'user' }, t: 100 };
    const hash = actionKey(action);
    expect(commits.byKey(hash).length).toBe(1);
  });

  it('respects capability preconditions', async () => {
    const beliefs = new StubBeliefs([]);
    const commits = new StubCommits(new Set());
    const caps = { 
      get: (name: string) => name === 'respond' ? { 
        name: 'respond', 
        precond: { kind: 'B', queryText: 'authorized' },
        exec: async () => {} 
      } : undefined 
    };
    
    // Create a rule that always fires
    const ruleSpec: DslCommitRuleSpec = {
      msgcond: true,
      mntlcond: { kind: 'TRUE' },
      effects: [{ agent: 'assistant', action: { kind: 'DO', name: 'respond', args: { to: 'user' } } }]
    };
    
    const engine = new DslEngine([ruleSpec]);
    const a = new Agent('assistant', stubBus, beliefs as any, commits as any, caps as any);
    a.program = { engine };

    await a.applyProgram([], 100);
    
    // Precondition not met, so no commitment should be created
    const action: Action = { kind: 'DO', name: 'respond', args: { to: 'user' }, t: 100 };
    const hash = actionKey(action);
    expect(commits.byKey(hash).length).toBe(0);
  });
});

describe('Agent.executeDue', () => {
  it('executes due commitments and updates status', async () => {
    const beliefs = new StubBeliefs([]);
    const commits = new StubCommits(new Set());
    let capExecuted = false;
    const caps = { 
      get: (name: string) => name === 'test' ? { 
        name: 'test', 
        exec: async () => { capExecuted = true; } 
      } : undefined 
    };
    
    const a = new Agent('assistant', stubBus, beliefs as any, commits as any, caps as any);
    
    const action: Action = { kind: 'DO', name: 'test', args: {} };
    const commitment: Commitment = {
      id: 'c1',
      toAgentId: 'assistant',
      payload: action,
      actionKey: actionKey(action),
      actionCancelKey: actionCancelKey(action),
      dueAt: 100,
      status: 'pending',
      createdAt: 90,
      updatedAt: 90,
    };
    commits.add(commitment);

    await a.executeDue(110);
    
    expect(capExecuted).toBe(true);
    expect(commits.due(110).length).toBe(0); // Should be executed now
  });

  it('handles capability execution errors', async () => {
    const beliefs = new StubBeliefs([]);
    const commits = new StubCommits(new Set());
    const caps = { 
      get: (name: string) => name === 'fail' ? { 
        name: 'fail', 
        exec: async () => { throw new Error('test error'); } 
      } : undefined 
    };
    
    const a = new Agent('assistant', stubBus, beliefs as any, commits as any, caps as any);
    
    const action: Action = { kind: 'DO', name: 'fail', args: {} };
    const commitment: Commitment = {
      id: 'c1',
      toAgentId: 'assistant',
      payload: action,
      actionKey: actionKey(action),
      actionCancelKey: actionCancelKey(action),
      dueAt: 100,
      status: 'pending',
      createdAt: 90,
      updatedAt: 90,
    };
    commits.add(commitment);

    await a.executeDue(110);
    
    // Should mark as failed, not throw
    expect(commits.due(110).length).toBe(0);
  });

  it('marks commitment as failed when precondition fails at execution time', async () => {
    const beliefs = new StubBeliefs([]);
    const commits = new StubCommits(new Set());
    let capExecuted = false;
    const caps = { 
      get: (name: string) => name === 'restricted' ? { 
        name: 'restricted',
        precond: { kind: 'B', queryText: 'authorized' },
        exec: async () => { capExecuted = true; } 
      } : undefined 
    };
    
    const a = new Agent('assistant', stubBus, beliefs as any, commits as any, caps as any);
    
    const action: Action = { kind: 'DO', name: 'restricted', args: {} };
    const commitment: Commitment = {
      id: 'c1',
      toAgentId: 'assistant',
      payload: action,
      actionKey: actionKey(action),
      actionCancelKey: actionCancelKey(action),
      dueAt: 100,
      status: 'pending',
      createdAt: 90,
      updatedAt: 90,
    };
    commits.add(commitment);

    await a.executeDue(110);
    
    // Precondition not met, capability should NOT execute
    expect(capExecuted).toBe(false);
    // Commitment should be marked as failed (not executed)
    const allCommits = (commits as any).commits as Commitment[];
    expect(allCommits[0].status).toBe('failed');
  });
});

describe('Agent IF condition parsing', () => {
  it('parses IF with TRUE condition', () => {
    const a = new Agent('assistant', stubBus, new StubBeliefs([]) as any, new StubCommits(new Set()) as any, { get: () => undefined } as any);
    const actions = a.parseAgent0Text('(IF TRUE (DO now noop))', 100);
    
    expect(actions.length).toBe(1);
    expect(actions[0].kind).toBe('IF');
    expect((actions[0] as any).cond.kind).toBe('TRUE');
  });

  it('parses IF with B (belief) condition', () => {
    const a = new Agent('assistant', stubBus, new StubBeliefs([]) as any, new StubCommits(new Set()) as any, { get: () => undefined } as any);
    const actions = a.parseAgent0Text('(IF (B "user is authenticated") (DO now respond))', 100);
    
    expect(actions.length).toBe(1);
    expect(actions[0].kind).toBe('IF');
    const cond = (actions[0] as any).cond;
    expect(cond.kind).toBe('B');
    expect(cond.queryText).toBe('user is authenticated');
  });

  it('parses IF with AND condition', () => {
    const a = new Agent('assistant', stubBus, new StubBeliefs([]) as any, new StubCommits(new Set()) as any, { get: () => undefined } as any);
    const actions = a.parseAgent0Text('(IF (AND (B "condition1") (B "condition2")) (DO now act))', 100);
    
    expect(actions.length).toBe(1);
    const cond = (actions[0] as any).cond;
    expect(cond.kind).toBe('AND');
    expect(cond.children.length).toBe(2);
    expect(cond.children[0].kind).toBe('B');
    expect(cond.children[1].kind).toBe('B');
  });

  it('parses IF with NOT condition', () => {
    const a = new Agent('assistant', stubBus, new StubBeliefs([]) as any, new StubCommits(new Set()) as any, { get: () => undefined } as any);
    const actions = a.parseAgent0Text('(IF (NOT (B "blocked")) (DO now proceed))', 100);
    
    expect(actions.length).toBe(1);
    const cond = (actions[0] as any).cond;
    expect(cond.kind).toBe('NOT');
    expect(cond.child.kind).toBe('B');
  });
});
