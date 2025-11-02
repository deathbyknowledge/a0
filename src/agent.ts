import type {
  Action,
  Belief,
  Commitment,
  MentalCondition,
  Message,
  Truth,
  UnrequestContent,
} from "./types";
import { actionHash } from "./utils";
import type { BeliefStore, CommitmentLedger } from "./stores";

export interface RuleContext {
  inbox: Message[];
  beliefs: Belief[];
  now: number;
}

export abstract class CommitRule {
  abstract evaluate(agent: Agent, ctx: RuleContext): Promise<Action[]>;
}

export class Agent {
  public lastTickAt = 0;
  private currentConversationId: string | undefined;
  constructor(
    public readonly id: string,
    public readonly bus: any,
    public readonly beliefs: BeliefStore,
    public readonly commitments: CommitmentLedger,
    public readonly caps: any,
    public rules: CommitRule[] = []
  ) {}

  async assimilateInbox(inbox: Message[]): Promise<void> {
    if (inbox.length > 0) {
      // Track the most recent conversation id seen in this tick.
      this.currentConversationId = inbox[inbox.length - 1]!.conversationId;
    }
    for (const m of inbox) {
      if (m.type === "INFORM") await this.beliefs.addGullibleFromInform(m);
      if (m.type === "UNREQUEST") {
        const hash = actionHash((m.content as UnrequestContent).action);
        this.commitments.cancelByHash(hash);
      }
    }
  }

  async applyRules(inbox: Message[], now: number): Promise<void> {
    const ctx: RuleContext = { inbox, beliefs: this.beliefs.allCurrent(), now };
    for (const rule of this.rules) {
      const actions = await rule.evaluate(this, ctx);
      for (const a of actions) {
        const dueAt = typeof (a as any).t === "number" ? (a as any).t : now;
        const c: Commitment = {
          id: crypto.randomUUID(),
          toAgentId: this.id,
          payload: a,
          actionHash: actionHash(a),
          dueAt,
          status: "pending",
          createdAt: now,
          updatedAt: now,
        };
        if (a.kind === "DO") {
          const cap = this.caps.get(a.name);
          if (!cap) continue;
          if (cap.precond) {
            const v = await this.evalMental(cap.precond);
            if (v !== "T") continue;
          }
        }
        this.commitments.add(c);
      }
    }
  }

  async executeDue(now: number): Promise<void> {
    const due = this.commitments.due(now);
    for (const c of due) {
      let ok = true;
      try {
        await this.execAction(c.payload, now);
      } catch {
        ok = false;
      }
      // persist (SQL or memory)
      this.commitments.updateStatus(c.id, ok ? "executed" : "failed", now);
    }
  }

  async evalMental(m: MentalCondition): Promise<Truth> {
    switch (m.kind) {
      case "TRUE":
        return "T";
      case "B":
        return await this.beliefs.B(m.queryText, m.aboutTime);
      case "CMT": {
        const hash = actionHash(m.action);
        const exists = this.commitments.byHash(hash).length > 0;
        return exists ? "T" : "F";
      }
      case "AND": {
        let acc: Truth = "T";
        for (const c of m.children) {
          const v = await this.evalMental(c);
          if (v === "F") return "F";
          if (v === "U") acc = "U";
        }
        return acc;
      }
      case "OR": {
        let acc: Truth = "F";
        for (const c of m.children) {
          const v = await this.evalMental(c);
          if (v === "T") return "T";
          if (v === "U") acc = "U";
        }
        return acc;
      }
      case "NOT": {
        const v = await this.evalMental(m.child);
        return v === "T" ? "F" : v === "F" ? "T" : "U";
      }
    }
  }

  private async execAction(a: Action, now: number): Promise<void> {
    const conversationId = this.currentConversationId ?? "default";
    switch (a.kind) {
      case "INFORM":
        this.bus.send({
          type: "INFORM",
          src: this.id,
          dst: a.to,
          aboutTime: a.t,
          conversationId,
          content: { kind: "INFORM", factText: a.factText, factAboutTime: a.t },
        });
        return;
      case "REQUEST":
        this.bus.send({
          type: "REQUEST",
          src: this.id,
          dst: a.to,
          aboutTime: a.t,
          conversationId,
          content: { kind: "REQUEST", action: a.action },
        });
        return;
      case "UNREQUEST":
        this.bus.send({
          type: "UNREQUEST",
          src: this.id,
          dst: a.to,
          aboutTime: a.t,
          conversationId,
          content: { kind: "UNREQUEST", action: a.action },
        });
        return;
      case "DO": {
        const cap = this.caps.get(a.name);
        if (!cap) throw new Error(`unknown capability: ${a.name}`);
        if (cap.precond) {
          const v = await this.evalMental(cap.precond);
          try {
            (this.bus?.sql as SqlStorage)?.exec?.(
              `INSERT INTO capability_checks (id, agentId, capabilityName, timestamp, result)
               VALUES (?, ?, ?, ?, ?)`,
              crypto.randomUUID(),
              this.id,
              a.name,
              now,
              v
            );
          } catch {}
          if (v !== "T") return; // skip silently; in AGENT-0, IF/precond gate execution
        }
        await cap.exec(this, a.args);
        return;
      }
      case "IF": {
        const v = await this.evalMental(a.cond);
        if (v === "T") await this.execAction(a.action, now);
        return; // 'U' or 'F' → no-op
      }
      case "REFRAIN":
        return; // inert at execution
    }
  }
}
