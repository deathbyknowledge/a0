import { describe, it, expect } from 'vitest';
import { parseAction, parseAgent0Text, evaluateTimeExpr } from '../../src/dsl';
import type { Action } from '../../src/types';

describe('parseAction - Basic Actions', () => {
  const now = 1000;
  const agentId = 'test-agent';

  it('parses single INFORM action', () => {
    const sexpr = ['INFORM', 'now', 'user', 'hello', 'world'];
    const action = parseAction(sexpr, now, agentId);

    expect(action).toBeDefined();
    expect(action?.kind).toBe('INFORM');
    expect((action as any).to).toBe('user');
    expect((action as any).factText).toBe('hello world');
    expect((action as any).t).toBe(now);
  });

  it('parses REQUEST with nested DO action', () => {
    const sexpr = ['REQUEST', 'now', 'assistant', ['DO', 'now', 'fetch', ':url', 'http://example.com']];
    const action = parseAction(sexpr, now, agentId);

    expect(action).toBeDefined();
    expect(action?.kind).toBe('REQUEST');
    expect((action as any).to).toBe('assistant');
    expect((action as any).action.kind).toBe('DO');
    expect((action as any).action.name).toBe('fetch');
    expect((action as any).action.args.url).toBe('http://example.com');
  });

  it('parses UNREQUEST with nested action', () => {
    const sexpr = ['UNREQUEST', 'now', 'worker', ['DO', 'now', 'dangerous-task']];
    const action = parseAction(sexpr, now, agentId);

    expect(action).toBeDefined();
    expect(action?.kind).toBe('UNREQUEST');
    expect((action as any).to).toBe('worker');
    expect((action as any).action.kind).toBe('DO');
    expect((action as any).action.name).toBe('dangerous-task');
  });

  it('parses DO action with key-value args', () => {
    const sexpr = ['DO', 'now', 'respond', ':to', 'user', ':message', 'Hello there'];
    const action = parseAction(sexpr, now, agentId);

    expect(action).toBeDefined();
    expect(action?.kind).toBe('DO');
    expect((action as any).name).toBe('respond');
    expect((action as any).args.to).toBe('user');
    expect((action as any).args.message).toBe('Hello there');
  });

  it('parses REFRAIN action', () => {
    const sexpr = ['REFRAIN', ['DO', 'now', 'dangerous-operation']];
    const action = parseAction(sexpr, now, agentId);

    expect(action).toBeDefined();
    expect(action?.kind).toBe('REFRAIN');
    expect((action as any).action.kind).toBe('DO');
    expect((action as any).action.name).toBe('dangerous-operation');
  });
});

describe('parseAction - Time Expressions', () => {
  const now = 1000;
  const agentId = 'test-agent';

  it('parses "now" as current time', () => {
    const sexpr = ['INFORM', 'now', 'user', 'test'];
    const action = parseAction(sexpr, now, agentId);

    expect((action as any).t).toBe(now);
  });

  it('parses time arithmetic (+ now 5)', () => {
    const sexpr = ['DO', ['+', 'now', 5], 'fetch'];
    const action = parseAction(sexpr, now, agentId);

    expect(action?.kind).toBe('DO');
    expect((action as any).t).toBe(now + 5);
  });

  it('parses time arithmetic (- now 3)', () => {
    const sexpr = ['INFORM', ['-', 'now', 3], 'user', 'test'];
    const action = parseAction(sexpr, now, agentId);

    expect((action as any).t).toBe(now - 3);
  });

  it('parses literal epoch time', () => {
    const sexpr = ['DO', 1730724005, 'action'];
    const action = parseAction(sexpr, now, agentId);

    expect((action as any).t).toBe(1730724005);
  });

  it('parses time arithmetic with literal (+ 1730724000 100)', () => {
    const sexpr = ['INFORM', ['+', 1730724000, 100], 'user', 'test'];
    const action = parseAction(sexpr, now, agentId);

    expect((action as any).t).toBe(1730724100);
  });
});

describe('parseAction - IF Conditions', () => {
  const now = 1000;
  const agentId = 'test-agent';

  it('parses IF with TRUE condition', () => {
    const sexpr = ['IF', 'TRUE', ['DO', 'now', 'action']];
    const action = parseAction(sexpr, now, agentId);

    expect(action).toBeDefined();
    expect(action?.kind).toBe('IF');
    expect((action as any).cond.kind).toBe('TRUE');
    expect((action as any).action.kind).toBe('DO');
  });

  it('parses IF with B (belief) condition', () => {
    const sexpr = ['IF', ['B', 'user is authenticated'], ['DO', 'now', 'proceed']];
    const action = parseAction(sexpr, now, agentId);

    expect(action?.kind).toBe('IF');
    const cond = (action as any).cond;
    expect(cond.kind).toBe('B');
    expect(cond.queryText).toBe('user is authenticated');
  });

  it('parses IF with CMT (commitment) condition', () => {
    const sexpr = ['IF', ['CMT', 'assistant', ['DO', 'now', 'task']], ['INFORM', 'now', 'user', 'task scheduled']];
    const action = parseAction(sexpr, now, agentId);

    expect(action?.kind).toBe('IF');
    const cond = (action as any).cond;
    expect(cond.kind).toBe('CMT');
    expect(cond.action.kind).toBe('DO');
    expect(cond.action.name).toBe('task');
  });

  it('parses IF with AND condition', () => {
    const sexpr = ['IF', ['AND', ['B', 'ready'], ['B', 'authorized']], ['DO', 'now', 'execute']];
    const action = parseAction(sexpr, now, agentId);

    const cond = (action as any).cond;
    expect(cond.kind).toBe('AND');
    expect(cond.children.length).toBe(2);
    expect(cond.children[0].kind).toBe('B');
    expect(cond.children[0].queryText).toBe('ready');
    expect(cond.children[1].kind).toBe('B');
    expect(cond.children[1].queryText).toBe('authorized');
  });

  it('parses IF with OR condition', () => {
    const sexpr = ['IF', ['OR', ['B', 'admin'], ['B', 'superuser']], ['DO', 'now', 'privileged-action']];
    const action = parseAction(sexpr, now, agentId);

    const cond = (action as any).cond;
    expect(cond.kind).toBe('OR');
    expect(cond.children.length).toBe(2);
  });

  it('parses IF with NOT condition', () => {
    const sexpr = ['IF', ['NOT', ['B', 'blocked']], ['DO', 'now', 'proceed']];
    const action = parseAction(sexpr, now, agentId);

    const cond = (action as any).cond;
    expect(cond.kind).toBe('NOT');
    expect(cond.child.kind).toBe('B');
    expect(cond.child.queryText).toBe('blocked');
  });

  it('parses IF with nested AND/OR conditions', () => {
    const sexpr = ['IF', ['AND', ['B', 'ready'], ['OR', ['B', 'admin'], ['B', 'owner']]], ['DO', 'now', 'execute']];
    const action = parseAction(sexpr, now, agentId);

    const cond = (action as any).cond;
    expect(cond.kind).toBe('AND');
    expect(cond.children[0].kind).toBe('B');
    expect(cond.children[1].kind).toBe('OR');
    expect(cond.children[1].children.length).toBe(2);
  });
});

describe('parseAgent0Text - Multi-line Sequences', () => {
  const now = 1000;
  const agentId = 'test-agent';

  it('parses multiple actions on separate lines', () => {
    const text = `
(INFORM now user "processing")
(DO now task)
(INFORM now user "done")
(DO now noop)
    `.trim();
    const actions = parseAgent0Text(text, now, agentId);

    expect(actions.length).toBe(3); // Should stop at noop
    expect(actions[0].kind).toBe('INFORM');
    expect(actions[1].kind).toBe('DO');
    expect(actions[2].kind).toBe('INFORM');
  });

  it('stops parsing at (DO now noop)', () => {
    const text = `
(INFORM now user "before")
(DO now noop)
(INFORM now user "after")
    `.trim();
    const actions = parseAgent0Text(text, now, agentId);

    // Should only parse actions before noop
    expect(actions.length).toBe(1);
    expect(actions[0].kind).toBe('INFORM');
    expect((actions[0] as any).factText).toBe('before');
  });

  it('parses complex multi-line sequence', () => {
    const text = `
(IF (B "ready") (DO now start-task))
(REQUEST now worker (DO (+ now 5) process :data "input"))
(INFORM now monitor "task started")
(DO now noop)
    `.trim();
    const actions = parseAgent0Text(text, now, agentId);

    expect(actions.length).toBe(3);
    expect(actions[0].kind).toBe('IF');
    expect(actions[1].kind).toBe('REQUEST');
    expect(actions[2].kind).toBe('INFORM');
  });

  it('skips comment lines', () => {
    const text = `
; This is a comment
(INFORM now user "test")
; Another comment
(DO now action)
(DO now noop)
    `.trim();
    const actions = parseAgent0Text(text, now, agentId);

    expect(actions.length).toBe(2);
    expect(actions[0].kind).toBe('INFORM');
    expect(actions[1].kind).toBe('DO');
  });

  it('skips empty lines', () => {
    const text = `
(INFORM now user "first")

(INFORM now user "second")


(DO now noop)
    `.trim();
    const actions = parseAgent0Text(text, now, agentId);

    expect(actions.length).toBe(2);
  });
});

describe('parseAgent0Text - Error Handling', () => {
  const now = 1000;
  const agentId = 'test-agent';

  it('skips malformed lines and continues parsing', () => {
    const text = `
(INFORM now user "valid")
(INVALID SYNTAX HERE
(DO now action)
(DO now noop)
    `.trim();
    const actions = parseAgent0Text(text, now, agentId);

    // Should parse valid lines, skip malformed
    expect(actions.length).toBeGreaterThanOrEqual(1);
    expect(actions[0].kind).toBe('INFORM');
  });

  it('handles empty input', () => {
    const text = '';
    const actions = parseAgent0Text(text, now, agentId);

    expect(actions.length).toBe(0);
  });

  it('handles only comments', () => {
    const text = `
; Comment 1
; Comment 2
; Comment 3
    `.trim();
    const actions = parseAgent0Text(text, now, agentId);

    expect(actions.length).toBe(0);
  });
});

describe('parseAgent0Text - Realistic LLM Outputs', () => {
  const now = 1000;
  const agentId = 'assistant';

  it('parses typical LLM assistant response', () => {
    const text = `
(IF (B "user greeted") (INFORM now user "Hello! How can I help you?"))
(DO now noop)
    `.trim();
    const actions = parseAgent0Text(text, now, agentId);

    expect(actions.length).toBe(1);
    expect(actions[0].kind).toBe('IF');
  });

  it('parses multi-step workflow from LLM', () => {
    const text = `
(IF (B "task pending") (DO now fetch-data))
(IF (CMT myself (DO now fetch-data)) (DO (+ now 2) process-data))
(IF (CMT myself (DO now process-data)) (INFORM (+ now 3) user "task complete"))
(DO now noop)
    `.trim();
    const actions = parseAgent0Text(text, now, agentId);

    expect(actions.length).toBe(3);
    expect(actions[0].kind).toBe('IF');
    expect(actions[1].kind).toBe('IF');
    expect(actions[2].kind).toBe('IF');
  });

  it('parses coordination between agents', () => {
    const text = `
(REQUEST now coordinator (DO now assign-task :id "task-123"))
(IF (B "task assigned") (DO now execute-task))
(INFORM now monitor "coordination initiated")
(DO now noop)
    `.trim();
    const actions = parseAgent0Text(text, now, agentId);

    expect(actions.length).toBe(3);
    expect(actions[0].kind).toBe('REQUEST');
    expect(actions[1].kind).toBe('IF');
    expect(actions[2].kind).toBe('INFORM');
  });

  it('parses nested REQUEST with IF', () => {
    const text = `
(REQUEST now helper (IF (B "available") (DO now assist :task "help-needed")))
(DO now noop)
    `.trim();
    const actions = parseAgent0Text(text, now, agentId);

    expect(actions.length).toBe(1);
    expect(actions[0].kind).toBe('REQUEST');
    expect((actions[0] as any).action.kind).toBe('IF');
    expect((actions[0] as any).action.action.kind).toBe('DO');
  });
});

describe('parseAgent0Text - Edge Cases', () => {
  const now = 1000;
  const agentId = 'test-agent';

  it('handles quoted strings with spaces', () => {
    const text = '(INFORM now user "This is a message with multiple words")';
    const actions = parseAgent0Text(text, now, agentId);

    expect((actions[0] as any).factText).toBe('This is a message with multiple words');
  });

  it('handles args with numeric values', () => {
    const text = '(DO now calculate :x 42 :y 100)';
    const actions = parseAgent0Text(text, now, agentId);

    expect((actions[0] as any).args.x).toBe(42);
    expect((actions[0] as any).args.y).toBe(100);
  });

  it('handles deeply nested actions', () => {
    const text = '(REQUEST now agent1 (REQUEST now agent2 (DO now deeply-nested)))';
    const actions = parseAgent0Text(text, now, agentId);

    expect(actions[0].kind).toBe('REQUEST');
    expect((actions[0] as any).action.kind).toBe('REQUEST');
    expect((actions[0] as any).action.action.kind).toBe('DO');
    expect((actions[0] as any).action.action.name).toBe('deeply-nested');
  });

  it('handles IF wrapping REFRAIN', () => {
    const text = '(IF (B "unsafe") (REFRAIN (DO now dangerous-op)))';
    const actions = parseAgent0Text(text, now, agentId);

    expect(actions[0].kind).toBe('IF');
    expect((actions[0] as any).action.kind).toBe('REFRAIN');
    expect((actions[0] as any).action.action.kind).toBe('DO');
  });

  it('handles multiple IF actions in sequence', () => {
    const text = `
(IF (B "condition1") (DO now action1))
(IF (B "condition2") (DO now action2))
(IF (B "condition3") (DO now action3))
(DO now noop)
    `.trim();
    const actions = parseAgent0Text(text, now, agentId);

    expect(actions.length).toBe(3);
    expect(actions.every((a: Action) => a.kind === 'IF')).toBe(true);
  });
});

describe('evaluateTimeExpr', () => {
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

  it('evaluates (+ literal literal)', () => {
    const now = 1000;
    const expr = ['+', 1730724000, 100];
    expect(evaluateTimeExpr(expr, now)).toBe(1730724100);
  });

  it('evaluates (- literal literal)', () => {
    const now = 1000;
    const expr = ['-', 1730724000, 50];
    expect(evaluateTimeExpr(expr, now)).toBe(1730723950);
  });

  it('returns now for "now" string', () => {
    const now = 1730724000;
    expect(evaluateTimeExpr('now', now)).toBe(now);
  });

  it('returns literal number', () => {
    const now = 1000;
    expect(evaluateTimeExpr(1730724000, now)).toBe(1730724000);
  });

  it('returns now for undefined', () => {
    const now = 1730724000;
    expect(evaluateTimeExpr(undefined, now)).toBe(now);
  });
});
