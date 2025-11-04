import { describe, it, expect } from 'vitest';
import { DslCommitRule, type DslCommitRuleSpec } from '../../src/dsl';
import type { RuntimeMessage } from '../../src/dsl';

describe('Structural pattern matching for REQUEST/UNREQUEST', () => {
  it('matches REQUEST with nested DO action pattern', async () => {
    const ruleSpec: DslCommitRuleSpec = {
      msgcond: ['?who', 'REQUEST', ['DO', 'now', '?actionName', ':message', '?msg']],
      mntlcond: { kind: 'TRUE' },
      effects: [{ agent: 'bot', action: { kind: 'DO', name: 'respond', args: {} } }]
    };
    
    const rule = new DslCommitRule(ruleSpec);
    
    const msg: RuntimeMessage = {
      id: 1,
      type: 'REQUEST',
      src: 'user',
      dst: 'bot',
      sentAt: 100,
      conversationId: 'c1',
      content: {
        kind: 'REQUEST',
        action: { kind: 'DO', name: 'echo', args: { message: 'hello' } }
      }
    };
    
    const stubAgent = {
      evalMental: async () => 'T' as const
    };
    
    const actions = await rule.evaluate(stubAgent, { inbox: [msg], beliefs: [], now: 100 });
    
    // Rule should match and extract variables
    expect(actions.length).toBe(1);
  });

  it('extracts variables from nested REQUEST action', async () => {
    const ruleSpec: DslCommitRuleSpec = {
      msgcond: ['?sender', 'REQUEST', ['DO', 'now', '?capName']],
      mntlcond: { kind: 'TRUE' },
      effects: [{ agent: 'myself', action: { kind: 'INFORM', to: '?sender', factText: 'processing ?capName' } }]
    };
    
    const rule = new DslCommitRule(ruleSpec);
    
    const msg: RuntimeMessage = {
      id: 1,
      type: 'REQUEST',
      src: 'alice',
      dst: 'bot',
      sentAt: 100,
      conversationId: 'c1',
      content: {
        kind: 'REQUEST',
        action: { kind: 'DO', name: 'help', args: {} }
      }
    };
    
    const stubAgent = {
      evalMental: async () => 'T' as const
    };
    
    const { actions } = await rule.evaluateWithCauses(stubAgent, { inbox: [msg], beliefs: [], now: 100 });
    
    expect(actions.length).toBe(1);
    expect(actions[0].kind).toBe('INFORM');
    expect((actions[0] as any).to).toBe('alice');
    expect((actions[0] as any).factText).toBe('processing help');
  });

  it('matches deeply nested REQUEST/DO pattern', async () => {
    const ruleSpec: DslCommitRuleSpec = {
      msgcond: ['?user', 'REQUEST', ['REQUEST', 'now', '?target', ['DO', 'now', '?cmd']]],
      mntlcond: { kind: 'TRUE' },
      effects: [{ agent: 'myself', action: { kind: 'DO', name: 'log', args: {} } }]
    };
    
    const rule = new DslCommitRule(ruleSpec);
    
    const msg: RuntimeMessage = {
      id: 1,
      type: 'REQUEST',
      src: 'coordinator',
      dst: 'bot',
      sentAt: 100,
      conversationId: 'c1',
      content: {
        kind: 'REQUEST',
        action: {
          kind: 'REQUEST',
          to: 'worker',
          action: { kind: 'DO', name: 'execute', args: {} }
        }
      }
    };
    
    const stubAgent = {
      evalMental: async () => 'T' as const
    };
    
    const { actions, msgIdsPerAction } = await rule.evaluateWithCauses(stubAgent, { inbox: [msg], beliefs: [], now: 100 });
    
    expect(actions.length).toBe(1);
    expect(msgIdsPerAction[0]).toEqual([1]);
  });

  it('matches UNREQUEST with action pattern', async () => {
    const ruleSpec: DslCommitRuleSpec = {
      msgcond: ['?from', 'UNREQUEST', ['DO', 'now', 'dangerous-op']],
      mntlcond: { kind: 'TRUE' },
      effects: [{ agent: 'myself', action: { kind: 'DO', name: 'cancel-operation', args: {} } }]
    };
    
    const rule = new DslCommitRule(ruleSpec);
    
    const msg: RuntimeMessage = {
      id: 1,
      type: 'UNREQUEST',
      src: 'admin',
      dst: 'bot',
      sentAt: 100,
      conversationId: 'c1',
      content: {
        kind: 'UNREQUEST',
        action: { kind: 'DO', name: 'dangerous-op', args: {} }
      }
    };
    
    const stubAgent = {
      evalMental: async () => 'T' as const
    };
    
    const actions = await rule.evaluate(stubAgent, { inbox: [msg], beliefs: [], now: 100 });
    
    expect(actions.length).toBe(1);
    expect(actions[0].kind).toBe('DO');
    expect((actions[0] as any).name).toBe('cancel-operation');
  });

  it('fails to match when action kind differs', async () => {
    const ruleSpec: DslCommitRuleSpec = {
      msgcond: ['?who', 'REQUEST', ['INFORM', 'now', '?to', '?text']],
      mntlcond: { kind: 'TRUE' },
      effects: [{ agent: 'bot', action: { kind: 'DO', name: 'respond', args: {} } }]
    };
    
    const rule = new DslCommitRule(ruleSpec);
    
    const msg: RuntimeMessage = {
      id: 1,
      type: 'REQUEST',
      src: 'user',
      dst: 'bot',
      sentAt: 100,
      conversationId: 'c1',
      content: {
        kind: 'REQUEST',
        action: { kind: 'DO', name: 'echo', args: {} } // Different from pattern
      }
    };
    
    const stubAgent = {
      evalMental: async () => 'T' as const
    };
    
    const actions = await rule.evaluate(stubAgent, { inbox: [msg], beliefs: [], now: 100 });
    
    // Should not match
    expect(actions.length).toBe(0);
  });

  it('extracts args from DO action pattern', async () => {
    const ruleSpec: DslCommitRuleSpec = {
      msgcond: ['?user', 'REQUEST', ['DO', 'now', 'send', ':recipient', '?target']],
      mntlcond: { kind: 'TRUE' },
      effects: [{ agent: 'myself', action: { kind: 'DO', name: 'notify', args: { to: '?target' } } }]
    };
    
    const rule = new DslCommitRule(ruleSpec);
    
    const msg: RuntimeMessage = {
      id: 1,
      type: 'REQUEST',
      src: 'alice',
      dst: 'bot',
      sentAt: 100,
      conversationId: 'c1',
      content: {
        kind: 'REQUEST',
        action: { kind: 'DO', name: 'send', args: { recipient: 'bob' } }
      }
    };
    
    const stubAgent = {
      evalMental: async () => 'T' as const
    };
    
    const { actions } = await rule.evaluateWithCauses(stubAgent, { inbox: [msg], beliefs: [], now: 100 });
    
    expect(actions.length).toBe(1);
    expect((actions[0] as any).args.to).toBe('bob');
  });
});

