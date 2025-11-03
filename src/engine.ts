// src/dsl_engine.ts (new)
import { DslCommitRule, type DslCommitRuleSpec } from "./dsl";
import type { Agent } from "./agent";
import type { Message, Action } from "./types";

export type CommitIntent = {
  action: Action;
  dueAt: number;
  causes: { msgIds: number[]; beliefIds?: string[] };
  conversationId: string;
};

export class DslEngine {
  private rules: DslCommitRule[];
  constructor(specs: DslCommitRuleSpec[]) {
    this.rules = specs.map((s) => new DslCommitRule(s));
  }
  async evaluate(agent: Agent, inbox: Message[], now: number): Promise<CommitIntent[]> {
    const intents: CommitIntent[] = [];
    for (const [i, rule] of this.rules.entries()) {
      const { actions, msgIdsPerAction } = await rule.evaluateWithCauses(agent, {
        inbox: inbox as any,
        beliefs: agent.beliefs.allCurrent(),
        now,
      });
      for (let k = 0; k < actions.length; k++) {
        const a = actions[k]!;
        const msgIds = msgIdsPerAction[k] ?? [];
        const conv = pickConversation(inbox, msgIds) ?? "default";
        intents.push({
          action: a,
          dueAt: typeof (a as any).t === "number" ? (a as any).t : now,
          causes: { msgIds },
          conversationId: conv,
        });
      }
    }
    return intents;
  }
}

function pickConversation(inbox: Message[], ids: number[]): string | undefined {
  // If multiple messages contributed, prefer the last one by id
  const m = ids
    .map((id) => inbox.find((x) => x.id === id))
    .filter(Boolean)
    .sort((a, b) => (a!.id - b!.id))[ids.length - 1];
  return m?.conversationId;
}
