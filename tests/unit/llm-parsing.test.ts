import { describe, it, expect } from 'vitest';
import { Agent } from '../../src/agent';
import type { Action } from '../../src/types';

const stubBus: any = {
  send() {},
  drainInbox() { return []; },
};

class StubBeliefs {
  allCurrent() { return []; }
  async B() { return 'U' as const; }
  async addGullibleFromInform() { return {} as any; }
}

class StubCommits {
  byKey() { return []; }
  byCancelKey() { return []; }
  add() {}
  due() { return []; }
  updateStatus() {}
  cancelByKey() { return 0; }
  cancelByCancelKey() { return 0; }
}

const stubCaps: any = {
  get: () => undefined,
  allowed: () => [],
};

function createAgent() {
  return new Agent('test-agent', stubBus, new StubBeliefs() as any, new StubCommits() as any, stubCaps);
}

describe('Agent.parseAgent0Text - Basic Actions', () => {
  const now = 1000;

  it('parses single INFORM action', () => {
    const agent = createAgent();
    const text = '(INFORM now user "hello world")';
    const actions = agent.parseAgent0Text(text, now);

    expect(actions.length).toBe(1);
    expect(actions[0].kind).toBe('INFORM');
    expect((actions[0] as any).to).toBe('user');
    expect((actions[0] as any).factText).toBe('hello world');
    expect((actions[0] as any).t).toBe(now);
  });

  it('parses INFORM with multi-word fact text', () => {
    const agent = createAgent();
    const text = '(INFORM now user the sky is blue today)';
    const actions = agent.parseAgent0Text(text, now);

    expect(actions.length).toBe(1);
    expect((actions[0] as any).factText).toBe('the sky is blue today');
  });

  it('parses REQUEST with nested DO action', () => {
    const agent = createAgent();
    const text = '(REQUEST now assistant (DO now fetch :url "http://example.com"))';
    const actions = agent.parseAgent0Text(text, now);

    expect(actions.length).toBe(1);
    expect(actions[0].kind).toBe('REQUEST');
    expect((actions[0] as any).to).toBe('assistant');
    expect((actions[0] as any).action.kind).toBe('DO');
    expect((actions[0] as any).action.name).toBe('fetch');
    expect((actions[0] as any).action.args.url).toBe('http://example.com');
  });

  it('parses UNREQUEST with nested action', () => {
    const agent = createAgent();
    const text = '(UNREQUEST now worker (DO now dangerous-task))';
    const actions = agent.parseAgent0Text(text, now);

    expect(actions.length).toBe(1);
    expect(actions[0].kind).toBe('UNREQUEST');
    expect((actions[0] as any).to).toBe('worker');
    expect((actions[0] as any).action.kind).toBe('DO');
    expect((actions[0] as any).action.name).toBe('dangerous-task');
  });

  it('parses DO action with key-value args', () => {
    const agent = createAgent();
    const text = '(DO now respond :to user :message "Hello there")';
    const actions = agent.parseAgent0Text(text, now);

    expect(actions.length).toBe(1);
    expect(actions[0].kind).toBe('DO');
    expect((actions[0] as any).name).toBe('respond');
    expect((actions[0] as any).args.to).toBe('user');
    expect((actions[0] as any).args.message).toBe('Hello there');
  });

  it('parses REFRAIN action', () => {
    const agent = createAgent();
    const text = '(REFRAIN (DO now dangerous-operation))';
    const actions = agent.parseAgent0Text(text, now);

    expect(actions.length).toBe(1);
    expect(actions[0].kind).toBe('REFRAIN');
    expect((actions[0] as any).action.kind).toBe('DO');
    expect((actions[0] as any).action.name).toBe('dangerous-operation');
  });
});

describe('Agent.parseAgent0Text - Time Expressions', () => {
  const now = 1000;

  it('parses "now" as current time', () => {
    const agent = createAgent();
    const text = '(INFORM now user test)';
    const actions = agent.parseAgent0Text(text, now);

    expect((actions[0] as any).t).toBe(now);
  });

  it('parses time arithmetic (+ now 5)', () => {
    const agent = createAgent();
    const text = '(DO (+ now 5) fetch)';
    const actions = agent.parseAgent0Text(text, now);

    expect(actions[0].kind).toBe('DO');
    expect((actions[0] as any).t).toBe(now + 5);
  });

  it('parses time arithmetic (- now 3)', () => {
    const agent = createAgent();
    const text = '(INFORM (- now 3) user test)';
    const actions = agent.parseAgent0Text(text, now);

    expect((actions[0] as any).t).toBe(now - 3);
  });

  it('parses literal epoch time', () => {
    const agent = createAgent();
    const text = '(DO 1730724005 action)';
    const actions = agent.parseAgent0Text(text, now);

    expect((actions[0] as any).t).toBe(1730724005);
  });

  it('parses time arithmetic with literal (+ 1730724000 100)', () => {
    const agent = createAgent();
    const text = '(INFORM (+ 1730724000 100) user test)';
    const actions = agent.parseAgent0Text(text, now);

    expect((actions[0] as any).t).toBe(1730724100);
  });
});

describe('Agent.parseAgent0Text - IF Conditions', () => {
  const now = 1000;

  it('parses IF with TRUE condition', () => {
    const agent = createAgent();
    const text = '(IF TRUE (DO now action))';
    const actions = agent.parseAgent0Text(text, now);

    expect(actions.length).toBe(1);
    expect(actions[0].kind).toBe('IF');
    expect((actions[0] as any).cond.kind).toBe('TRUE');
    expect((actions[0] as any).action.kind).toBe('DO');
  });

  it('parses IF with B (belief) condition', () => {
    const agent = createAgent();
    const text = '(IF (B "user is authenticated") (DO now proceed))';
    const actions = agent.parseAgent0Text(text, now);

    expect(actions[0].kind).toBe('IF');
    const cond = (actions[0] as any).cond;
    expect(cond.kind).toBe('B');
    expect(cond.queryText).toBe('user is authenticated');
  });

  it('parses IF with CMT (commitment) condition', () => {
    const agent = createAgent();
    const text = '(IF (CMT assistant (DO now task)) (INFORM now user "task scheduled"))';
    const actions = agent.parseAgent0Text(text, now);

    expect(actions[0].kind).toBe('IF');
    const cond = (actions[0] as any).cond;
    expect(cond.kind).toBe('CMT');
    expect(cond.action.kind).toBe('DO');
    expect(cond.action.name).toBe('task');
  });

  it('parses IF with AND condition', () => {
    const agent = createAgent();
    const text = '(IF (AND (B "ready") (B "authorized")) (DO now execute))';
    const actions = agent.parseAgent0Text(text, now);

    const cond = (actions[0] as any).cond;
    expect(cond.kind).toBe('AND');
    expect(cond.children.length).toBe(2);
    expect(cond.children[0].kind).toBe('B');
    expect(cond.children[0].queryText).toBe('ready');
    expect(cond.children[1].kind).toBe('B');
    expect(cond.children[1].queryText).toBe('authorized');
  });

  it('parses IF with OR condition', () => {
    const agent = createAgent();
    const text = '(IF (OR (B "admin") (B "superuser")) (DO now privileged-action))';
    const actions = agent.parseAgent0Text(text, now);

    const cond = (actions[0] as any).cond;
    expect(cond.kind).toBe('OR');
    expect(cond.children.length).toBe(2);
  });

  it('parses IF with NOT condition', () => {
    const agent = createAgent();
    const text = '(IF (NOT (B "blocked")) (DO now proceed))';
    const actions = agent.parseAgent0Text(text, now);

    const cond = (actions[0] as any).cond;
    expect(cond.kind).toBe('NOT');
    expect(cond.child.kind).toBe('B');
    expect(cond.child.queryText).toBe('blocked');
  });

  it('parses IF with nested AND/OR conditions', () => {
    const agent = createAgent();
    const text = '(IF (AND (B "ready") (OR (B "admin") (B "owner"))) (DO now execute))';
    const actions = agent.parseAgent0Text(text, now);

    const cond = (actions[0] as any).cond;
    expect(cond.kind).toBe('AND');
    expect(cond.children[0].kind).toBe('B');
    expect(cond.children[1].kind).toBe('OR');
    expect(cond.children[1].children.length).toBe(2);
  });
});

describe('Agent.parseAgent0Text - Multi-line Sequences', () => {
  const now = 1000;

  it('parses multiple actions on separate lines', () => {
    const agent = createAgent();
    const text = `
(INFORM now user "processing")
(DO now task)
(INFORM now user "done")
(DO now noop)
    `.trim();
    const actions = agent.parseAgent0Text(text, now);

    expect(actions.length).toBe(3); // Should stop at noop
    expect(actions[0].kind).toBe('INFORM');
    expect(actions[1].kind).toBe('DO');
    expect(actions[2].kind).toBe('INFORM');
  });

  it('stops parsing at (DO now noop)', () => {
    const agent = createAgent();
    const text = `
(INFORM now user "before")
(DO now noop)
(INFORM now user "after")
    `.trim();
    const actions = agent.parseAgent0Text(text, now);

    // Should only parse actions before noop
    expect(actions.length).toBe(1);
    expect(actions[0].kind).toBe('INFORM');
    expect((actions[0] as any).factText).toBe('before');
  });

  it('parses complex multi-line sequence', () => {
    const agent = createAgent();
    const text = `
(IF (B "ready") (DO now start-task))
(REQUEST now worker (DO (+ now 5) process :data "input"))
(INFORM now monitor "task started")
(DO now noop)
    `.trim();
    const actions = agent.parseAgent0Text(text, now);

    expect(actions.length).toBe(3);
    expect(actions[0].kind).toBe('IF');
    expect(actions[1].kind).toBe('REQUEST');
    expect(actions[2].kind).toBe('INFORM');
  });

  it('skips comment lines', () => {
    const agent = createAgent();
    const text = `
; This is a comment
(INFORM now user "test")
; Another comment
(DO now action)
(DO now noop)
    `.trim();
    const actions = agent.parseAgent0Text(text, now);

    expect(actions.length).toBe(2);
    expect(actions[0].kind).toBe('INFORM');
    expect(actions[1].kind).toBe('DO');
  });

  it('skips empty lines', () => {
    const agent = createAgent();
    const text = `
(INFORM now user "first")

(INFORM now user "second")


(DO now noop)
    `.trim();
    const actions = agent.parseAgent0Text(text, now);

    expect(actions.length).toBe(2);
  });
});

describe('Agent.parseAgent0Text - Error Handling', () => {
  const now = 1000;

  it('skips malformed lines and continues parsing', () => {
    const agent = createAgent();
    const text = `
(INFORM now user "valid")
(INVALID SYNTAX HERE
(DO now action)
(DO now noop)
    `.trim();
    const actions = agent.parseAgent0Text(text, now);

    // Should parse valid lines, skip malformed
    expect(actions.length).toBeGreaterThanOrEqual(1);
    expect(actions[0].kind).toBe('INFORM');
  });

  it('handles empty input', () => {
    const agent = createAgent();
    const text = '';
    const actions = agent.parseAgent0Text(text, now);

    expect(actions.length).toBe(0);
  });

  it('handles only comments', () => {
    const agent = createAgent();
    const text = `
; Comment 1
; Comment 2
; Comment 3
    `.trim();
    const actions = agent.parseAgent0Text(text, now);

    expect(actions.length).toBe(0);
  });

  it('handles incomplete S-expressions gracefully', () => {
    const agent = createAgent();
    const text = `
(INFORM now user "valid")
(DO now
(INFORM now user "also valid")
(DO now noop)
    `.trim();
    const actions = agent.parseAgent0Text(text, now);

    // Should parse what it can
    expect(actions.length).toBeGreaterThanOrEqual(1);
  });
});

describe('Agent.parseAgent0Text - Realistic LLM Outputs', () => {
  const now = 1000;

  it('parses typical LLM assistant response', () => {
    const agent = createAgent();
    const text = `
(IF (B "user greeted") (INFORM now user "Hello! How can I help you?"))
(DO now noop)
    `.trim();
    const actions = agent.parseAgent0Text(text, now);

    expect(actions.length).toBe(1);
    expect(actions[0].kind).toBe('IF');
  });

  it('parses multi-step workflow from LLM', () => {
    const agent = createAgent();
    const text = `
(IF (B "task pending") (DO now fetch-data))
(IF (CMT myself (DO now fetch-data)) (DO (+ now 2) process-data))
(IF (CMT myself (DO now process-data)) (INFORM (+ now 3) user "task complete"))
(DO now noop)
    `.trim();
    const actions = agent.parseAgent0Text(text, now);

    expect(actions.length).toBe(3);
    expect(actions[0].kind).toBe('IF');
    expect(actions[1].kind).toBe('IF');
    expect(actions[2].kind).toBe('IF');
  });

  it('parses coordination between agents', () => {
    const agent = createAgent();
    const text = `
(REQUEST now coordinator (DO now assign-task :id "task-123"))
(IF (B "task assigned") (DO now execute-task))
(INFORM now monitor "coordination initiated")
(DO now noop)
    `.trim();
    const actions = agent.parseAgent0Text(text, now);

    expect(actions.length).toBe(3);
    expect(actions[0].kind).toBe('REQUEST');
    expect(actions[1].kind).toBe('IF');
    expect(actions[2].kind).toBe('INFORM');
  });

  it('parses nested REQUEST with IF', () => {
    const agent = createAgent();
    const text = `
(REQUEST now helper (IF (B "available") (DO now assist :task "help-needed")))
(DO now noop)
    `.trim();
    const actions = agent.parseAgent0Text(text, now);

    expect(actions.length).toBe(1);
    expect(actions[0].kind).toBe('REQUEST');
    expect((actions[0] as any).action.kind).toBe('IF');
    expect((actions[0] as any).action.action.kind).toBe('DO');
  });
});

describe('Agent.parseAgent0Text - Edge Cases', () => {
  const now = 1000;

  it('handles quoted strings with spaces', () => {
    const agent = createAgent();
    const text = '(INFORM now user "This is a message with multiple words")';
    const actions = agent.parseAgent0Text(text, now);

    expect((actions[0] as any).factText).toBe('This is a message with multiple words');
  });

  it('handles args with numeric values', () => {
    const agent = createAgent();
    const text = '(DO now calculate :x 42 :y 100)';
    const actions = agent.parseAgent0Text(text, now);

    expect((actions[0] as any).args.x).toBe(42);
    expect((actions[0] as any).args.y).toBe(100);
  });

  it('handles deeply nested actions', () => {
    const agent = createAgent();
    const text = '(REQUEST now agent1 (REQUEST now agent2 (DO now deeply-nested)))';
    const actions = agent.parseAgent0Text(text, now);

    expect(actions[0].kind).toBe('REQUEST');
    expect((actions[0] as any).action.kind).toBe('REQUEST');
    expect((actions[0] as any).action.action.kind).toBe('DO');
    expect((actions[0] as any).action.action.name).toBe('deeply-nested');
  });

  it('handles IF wrapping REFRAIN', () => {
    const agent = createAgent();
    const text = '(IF (B "unsafe") (REFRAIN (DO now dangerous-op)))';
    const actions = agent.parseAgent0Text(text, now);

    expect(actions[0].kind).toBe('IF');
    expect((actions[0] as any).action.kind).toBe('REFRAIN');
    expect((actions[0] as any).action.action.kind).toBe('DO');
  });

  it('handles multiple IF actions in sequence', () => {
    const agent = createAgent();
    const text = `
(IF (B "condition1") (DO now action1))
(IF (B "condition2") (DO now action2))
(IF (B "condition3") (DO now action3))
(DO now noop)
    `.trim();
    const actions = agent.parseAgent0Text(text, now);

    expect(actions.length).toBe(3);
    expect(actions.every(a => a.kind === 'IF')).toBe(true);
  });
});

