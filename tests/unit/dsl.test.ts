import { describe, it, expect } from 'vitest';
import { parseSExpr, ProgramCompiler, DslCommitRule, evaluateTimeExpr } from '../../src/dsl';
import type { Message } from '../../src/types';

describe('dsl parsing', () => {
  it('parses basic s-expressions', () => {
    const src = `(timegrain := 500)\n(capabilities := (do echo true))`;
    const sexprs = parseSExpr(src);
    expect(sexprs.length).toBe(2);
  });

  it('parses strings with escapes', () => {
    const src = `"hello \\"world\\""`;
    const sexprs = parseSExpr(src);
    expect(sexprs[0]).toBe('hello "world"');
  });

  it('parses comments', () => {
    const src = `
      ; This is a comment
      (timegrain := 500) ; another comment
      ; final comment
    `;
    const sexprs = parseSExpr(src);
    expect(sexprs.length).toBe(1);
  });

  it('parses numbers', () => {
    const src = `(timegrain := 42) (negative := -100)`;
    const sexprs = parseSExpr(src);
    expect(sexprs.length).toBe(2);
  });
});

describe('dsl compilation', () => {
  it('compiles capabilities and rules', () => {
    const prog = `
      (timegrain := 250)
      (capabilities := (do respond true))
      (commit
        (?who INFORM ?text)
        TRUE
        (assistant (DO now respond :to ?who :text ?text))
      )
    `;
    const pc = new ProgramCompiler('assistant');
    const spec = pc.compile(prog);
    expect(spec.timegrainMs).toBe(250);
    expect(spec.capabilityDefs[0].name).toBe('respond');
    expect(spec.rules.length).toBe(1);
  });

  it('compiles initial beliefs', () => {
    const prog = `
      (initial beliefs
        "I am helpful"
        "I can answer questions"
      )
    `;
    const pc = new ProgramCompiler('assistant');
    const spec = pc.compile(prog);
    expect(spec.initialBeliefs.length).toBe(2);
    expect(spec.initialBeliefs[0]).toBe('I am helpful');
    expect(spec.initialBeliefs[1]).toBe('I can answer questions');
  });

  it('resolves "myself" to agent id', () => {
    const prog = `
      (commit (?who INFORM ?text) TRUE (myself (DO now respond :to ?who :text ?text)))
    `;
    const pc = new ProgramCompiler('helper');
    const spec = pc.compile(prog);
    expect(spec.rules[0].effects[0].agent).toBe('helper');
  });

  it('compiles capabilities with preconditions', () => {
    const prog = `
      (capabilities := (respond (B "authorized")) (echo TRUE))
    `;
    const pc = new ProgramCompiler('assistant');
    const spec = pc.compile(prog);
    expect(spec.capabilityDefs.length).toBe(2);
    expect(spec.capabilityDefs[0].name).toBe('respond');
    expect(spec.capabilityDefs[0].precond?.kind).toBe('B');
    expect(spec.capabilityDefs[1].name).toBe('echo');
    expect(spec.capabilityDefs[1].precond?.kind).toBe('TRUE');
  });

  it('compiles llm-sampling flag', () => {
    const prog1 = `(llm-sampling := true)`;
    const pc1 = new ProgramCompiler('assistant');
    const spec1 = pc1.compile(prog1);
    expect(spec1.llmSamplingEnabled).toBe(true);

    const prog2 = `(llm-sampling := false)`;
    const pc2 = new ProgramCompiler('assistant');
    const spec2 = pc2.compile(prog2);
    expect(spec2.llmSamplingEnabled).toBe(false);

    const prog3 = `(timegrain := 500)`;
    const pc3 = new ProgramCompiler('assistant');
    const spec3 = pc3.compile(prog3);
    expect(spec3.llmSamplingEnabled).toBe(false); // default false
  });
});

describe('dsl time arithmetic', () => {
  it('evaluates (+ now N)', () => {
    const now = 1730724000;
    const expr = ['+', 'now', 5];
    expect(evaluateTimeExpr(expr, now)).toBe(1730724005);
  });

  it('evaluates (- now N)', () => {
    const now = 1730724000;
    const expr = ['-', 'now', 10];
    expect(evaluateTimeExpr(expr, now)).toBe(1730723990);
  });

  it('evaluates (+ timestamp N)', () => {
    const now = 1730724000;
    const expr = ['+', 1730720000, 100];
    expect(evaluateTimeExpr(expr, now)).toBe(1730720100);
  });

  it('evaluates (- timestamp N)', () => {
    const now = 1730724000;
    const expr = ['-', 1730720000, 50];
    expect(evaluateTimeExpr(expr, now)).toBe(1730719950);
  });

  it('handles plain numbers', () => {
    const now = 1730724000;
    expect(evaluateTimeExpr(1730720000, now)).toBe(1730720000);
  });

  it('handles "now" string', () => {
    const now = 1730724000;
    expect(evaluateTimeExpr('now', now)).toBe(1730724000);
  });

  it('handles undefined', () => {
    const now = 1730724000;
    expect(evaluateTimeExpr(undefined, now)).toBe(1730724000);
  });

  it('compiles actions with time arithmetic', async () => {
    const pc = new ProgramCompiler('assistant');
    const spec = pc.compile(`
      (commit (?who INFORM ?text) TRUE 
        (planner (INFORM (+ now 5) ?who ?text)))
    `);
    const rule = new DslCommitRule(spec.rules[0]);
    const inbox: Message[] = [{
      id: 1,
      type: 'INFORM',
      src: 'user',
      dst: 'assistant',
      sentAt: 1730724000,
      conversationId: 'test',
      content: { kind: 'INFORM', factText: 'hello' }
    }];
    const mockAgent = {
      evalMental: async () => 'T' as const
    };
    const actions = await rule.evaluate(mockAgent, { inbox: inbox as any, beliefs: [], now: 1730724000 });
    expect(actions.length).toBe(1);
    expect(actions[0].kind).toBe('INFORM');
    expect(actions[0].t).toBe(1730724005); // now + 5
  });
});

describe('dsl message conditions', () => {
  it('matches simple INFORM pattern', async () => {
    const pc = new ProgramCompiler('assistant');
    const spec = pc.compile(`
      (commit (?who INFORM ?text) TRUE (assistant (DO now respond :to ?who :text ?text)))
    `);
    const rule = new DslCommitRule(spec.rules[0]);
    const inbox: Message[] = [
      {
        id: 1,
        type: 'INFORM',
        src: 'user',
        dst: 'assistant',
        sentAt: 1,
        conversationId: 'c',
        content: { kind: 'INFORM', factText: 'hello' },
      },
    ];
    const actions = await rule.evaluate(
      { evalMental: async () => 'T' as const },
      { inbox: inbox as any, beliefs: [], now: 100 }
    );
    expect(actions.length).toBe(1);
    const a: any = actions[0];
    expect(a.kind).toBe('DO');
    expect(a.name).toBe('respond');
    expect(a.args.to).toBe('user');
    expect(a.args.text).toBe('hello');
  });

  it('matches OR message conditions', async () => {
    const pc = new ProgramCompiler('assistant');
    const spec = pc.compile(`
      (commit 
        (OR (?who INFORM ?text) (?who REQUEST ?action))
        TRUE 
        (assistant (DO now log :from ?who)))
    `);
    const rule = new DslCommitRule(spec.rules[0]);
    const inbox: Message[] = [
      {
        id: 1,
        type: 'INFORM',
        src: 'user',
        dst: 'assistant',
        sentAt: 1,
        conversationId: 'c',
        content: { kind: 'INFORM', factText: 'hello' },
      },
    ];
    const actions = await rule.evaluate(
      { evalMental: async () => 'T' as const },
      { inbox: inbox as any, beliefs: [], now: 100 }
    );
    expect(actions.length).toBeGreaterThan(0);
  });

  it('matches AND message conditions', async () => {
    const pc = new ProgramCompiler('assistant');
    const spec = pc.compile(`
      (commit 
        (AND (?who1 INFORM ?text1) (?who2 INFORM ?text2))
        TRUE 
        (assistant (DO now combine :a ?who1 :b ?who2)))
    `);
    const rule = new DslCommitRule(spec.rules[0]);
    const inbox: Message[] = [
      {
        id: 1,
        type: 'INFORM',
        src: 'user1',
        dst: 'assistant',
        sentAt: 1,
        conversationId: 'c',
        content: { kind: 'INFORM', factText: 'hello' },
      },
      {
        id: 2,
        type: 'INFORM',
        src: 'user2',
        dst: 'assistant',
        sentAt: 2,
        conversationId: 'c',
        content: { kind: 'INFORM', factText: 'world' },
      },
    ];
    const actions = await rule.evaluate(
      { evalMental: async () => 'T' as const },
      { inbox: inbox as any, beliefs: [], now: 100 }
    );
    expect(actions.length).toBeGreaterThan(0);
  });
});

describe('dsl mental conditions', () => {
  it('evaluates B conditions in rules', async () => {
    const pc = new ProgramCompiler('assistant');
    const spec = pc.compile(`
      (commit (?who INFORM ?text) (B "authorized") (assistant (DO now respond :to ?who)))
    `);
    const rule = new DslCommitRule(spec.rules[0]);
    const inbox: Message[] = [
      {
        id: 1,
        type: 'INFORM',
        src: 'user',
        dst: 'assistant',
        sentAt: 1,
        conversationId: 'c',
        content: { kind: 'INFORM', factText: 'hello' },
      },
    ];
    
    // Mental condition fails
    let actions = await rule.evaluate(
      { evalMental: async () => 'F' as const },
      { inbox: inbox as any, beliefs: [], now: 100 }
    );
    expect(actions.length).toBe(0);
    
    // Mental condition succeeds
    actions = await rule.evaluate(
      { evalMental: async () => 'T' as const },
      { inbox: inbox as any, beliefs: [], now: 100 }
    );
    expect(actions.length).toBe(1);
  });

  it('evaluates nested AND/OR/NOT mental conditions', async () => {
    const pc = new ProgramCompiler('assistant');
    const spec = pc.compile(`
      (commit 
        (?who INFORM ?text)
        (AND (B "online") (NOT (B "busy")))
        (assistant (DO now respond :to ?who)))
    `);
    const rule = new DslCommitRule(spec.rules[0]);
    const inbox: Message[] = [
      {
        id: 1,
        type: 'INFORM',
        src: 'user',
        dst: 'assistant',
        sentAt: 1,
        conversationId: 'c',
        content: { kind: 'INFORM', factText: 'hello' },
      },
    ];
    
    let evalCount = 0;
    const actions = await rule.evaluate(
      { 
        evalMental: async (cond: any) => {
          evalCount++;
          // Return T for AND, which recursively evaluates children
          return 'T' as const;
        }
      },
      { inbox: inbox as any, beliefs: [], now: 100 }
    );
    expect(actions.length).toBe(1);
  });
});

describe('dsl action substitution', () => {
  it('substitutes variables in DO action args', async () => {
    const pc = new ProgramCompiler('assistant');
    const spec = pc.compile(`
      (commit (?who INFORM ?text) TRUE (assistant (DO now echo :to ?who :text ?text)))
    `);
    const rule = new DslCommitRule(spec.rules[0]);
    const inbox: Message[] = [
      {
        id: 1,
        type: 'INFORM',
        src: 'alice',
        dst: 'assistant',
        sentAt: 1,
        conversationId: 'c',
        content: { kind: 'INFORM', factText: 'test message' },
      },
    ];
    const actions = await rule.evaluate(
      { evalMental: async () => 'T' as const },
      { inbox: inbox as any, beliefs: [], now: 100 }
    );
    expect(actions[0].kind).toBe('DO');
    const doAction: any = actions[0];
    expect(doAction.args.to).toBe('alice');
    expect(doAction.args.text).toBe('test message');
  });

  it('substitutes variables in nested INFORM actions', async () => {
    const pc = new ProgramCompiler('assistant');
    const spec = pc.compile(`
      (commit (?who INFORM ?text) TRUE (assistant (INFORM now ?who ?text)))
    `);
    const rule = new DslCommitRule(spec.rules[0]);
    const inbox: Message[] = [
      {
        id: 1,
        type: 'INFORM',
        src: 'bob',
        dst: 'assistant',
        sentAt: 1,
        conversationId: 'c',
        content: { kind: 'INFORM', factText: 'reply to me' },
      },
    ];
    const actions = await rule.evaluate(
      { evalMental: async () => 'T' as const },
      { inbox: inbox as any, beliefs: [], now: 100 }
    );
    expect(actions[0].kind).toBe('INFORM');
    const informAction: any = actions[0];
    expect(informAction.to).toBe('bob');
    expect(informAction.factText).toBe('reply to me');
  });
});

describe('dsl time and agent resolution', () => {
  it('resolves "now" keyword to current time', async () => {
    const pc = new ProgramCompiler('assistant');
    const spec = pc.compile(`
      (commit (?who INFORM ?text) TRUE (assistant (DO now respond :to ?who)))
    `);
    const rule = new DslCommitRule(spec.rules[0]);
    const inbox: Message[] = [
      {
        id: 1,
        type: 'INFORM',
        src: 'user',
        dst: 'assistant',
        sentAt: 1,
        conversationId: 'c',
        content: { kind: 'INFORM', factText: 'hello' },
      },
    ];
    const actions = await rule.evaluate(
      { evalMental: async () => 'T' as const },
      { inbox: inbox as any, beliefs: [], now: 12345 }
    );
    const doAction: any = actions[0];
    expect(doAction.t).toBe(12345);
  });

  it('resolves numeric times', async () => {
    const pc = new ProgramCompiler('assistant');
    const spec = pc.compile(`
      (commit (?who INFORM ?text) TRUE (assistant (DO 999 respond :to ?who)))
    `);
    const rule = new DslCommitRule(spec.rules[0]);
    const inbox: Message[] = [
      {
        id: 1,
        type: 'INFORM',
        src: 'user',
        dst: 'assistant',
        sentAt: 1,
        conversationId: 'c',
        content: { kind: 'INFORM', factText: 'hello' },
      },
    ];
    const actions = await rule.evaluate(
      { evalMental: async () => 'T' as const },
      { inbox: inbox as any, beliefs: [], now: 100 }
    );
    const doAction: any = actions[0];
    expect(doAction.t).toBe(999);
  });
});

describe('dsl advanced action types', () => {
  it('compiles IF actions', async () => {
    const pc = new ProgramCompiler('assistant');
    const spec = pc.compile(`
      (commit 
        (?who INFORM ?text) 
        TRUE 
        (assistant (IF (B "authorized") (DO now respond :to ?who))))
    `);
    const rule = new DslCommitRule(spec.rules[0]);
    const inbox: Message[] = [
      {
        id: 1,
        type: 'INFORM',
        src: 'user',
        dst: 'assistant',
        sentAt: 1,
        conversationId: 'c',
        content: { kind: 'INFORM', factText: 'hello' },
      },
    ];
    const actions = await rule.evaluate(
      { evalMental: async () => 'T' as const },
      { inbox: inbox as any, beliefs: [], now: 100 }
    );
    expect(actions[0].kind).toBe('IF');
    const ifAction: any = actions[0];
    expect(ifAction.cond.kind).toBe('B');
    expect(ifAction.action.kind).toBe('DO');
  });

  it('compiles REFRAIN actions', async () => {
    const pc = new ProgramCompiler('assistant');
    const spec = pc.compile(`
      (commit 
        (?who UNREQUEST ?act) 
        TRUE 
        (assistant (REFRAIN (DO now respond :to ?who))))
    `);
    const rule = new DslCommitRule(spec.rules[0]);
    expect(spec.rules[0].effects[0].action.kind).toBe('REFRAIN');
  });

  it('compiles nested REQUEST/UNREQUEST actions', async () => {
    const pc = new ProgramCompiler('assistant');
    const spec = pc.compile(`
      (commit 
        (?who INFORM ?text) 
        TRUE 
        (assistant (REQUEST now ?who (DO now help :topic ?text))))
    `);
    const rule = new DslCommitRule(spec.rules[0]);
    expect(spec.rules[0].effects[0].action.kind).toBe('REQUEST');
    const reqAction: any = spec.rules[0].effects[0].action;
    expect(reqAction.action.kind).toBe('DO');
  });
});

describe('dsl error handling', () => {
  it('throws on unterminated string', () => {
    const src = `"hello world`;
    expect(() => parseSExpr(src)).toThrow('unterminated string');
  });

  it('throws on missing closing paren', () => {
    const src = `(timegrain := 500`;
    expect(() => parseSExpr(src)).toThrow('missing )');
  });

  it('throws on unexpected EOF', () => {
    const src = `(`;
    expect(() => parseSExpr(src)).toThrow();
  });
});

