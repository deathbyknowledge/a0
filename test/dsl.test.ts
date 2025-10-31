import { describe, it, expect } from 'vitest';
import { parseSExpr, ProgramCompiler, DslCommitRule } from '../src/dsl';
import type { Message } from '../src/types';

describe('dsl', () => {
  it('parses basic s-expressions', () => {
    const src = `(timegrain := 500)\n(capabilities := (do echo true))`;
    const sexprs = parseSExpr(src);
    expect(sexprs.length).toBe(2);
  });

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
    console.log(JSON.stringify(spec, null, 2));
    expect(spec.timegrainMs).toBe(250);
    expect(spec.capabilityDefs[0].name).toBe('respond');
    expect(spec.rules.length).toBe(1);
  });

  it('DslCommitRule matches inbox and substitutes', async () => {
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
});

