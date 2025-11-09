import type {
  Action,
  Belief,
  Commitment,
  MentalCondition,
  Message,
  Truth,
  UnrequestContent,
} from "./types";
import { actionKey, actionCancelKey } from "./utils";
import type { DslEngine } from "./engine";
import { createLogger } from "./logger";
import type { BeliefStore, CommitmentLedger } from "./stores";
import type { ScopedCapabilityRegistry, TickContext } from "./capabilities";

/**
 * Error thrown when a capability precondition is not met at execution time.
 * This allows executeDue to distinguish between precondition failures and other errors.
 */
export class PreconditionFailedError extends Error {
  constructor(
    public readonly capabilityName: string,
    public readonly result: Truth
  ) {
    super(`Precondition failed for capability '${capabilityName}': ${result}`);
    this.name = "PreconditionFailedError";
  }
}

export class Agent {
  public program?: { engine: DslEngine }; // DslEngine; set by runtime
  public currentConversationId?: string; // Temporarily set during execution for legacy capabilities
  private logger = createLogger("Agent");
  
  constructor(
    public readonly id: string,
    public readonly bus: any,
    public readonly beliefs: BeliefStore,
    public readonly commitments: CommitmentLedger,
    public readonly caps: ScopedCapabilityRegistry
  ) {
    this.logger = createLogger(`Agent:${id}`);
  }

  async assimilateInbox(inbox: Message[]): Promise<void> {
    for (const m of inbox) {
      if (m.type === "INFORM") await this.beliefs.addGullibleFromInform(m);
      if (m.type === "UNREQUEST") {
        const cancelKey = actionCancelKey(
          (m.content as UnrequestContent).action
        );
        this.commitments.cancelByCancelKey(cancelKey);
      }
    }
  }

  async applyProgram(inbox: Message[], now: number): Promise<void> {
    if (!this.program) return;

    const intents = await this.program.engine.evaluate(this, inbox, now);

    for (const it of intents) {
      const c: Commitment = {
        id: crypto.randomUUID(),
        toAgentId: this.id,
        payload: it.action,
        actionKey: actionKey(it.action),
        actionCancelKey: actionCancelKey(it.action),
        dueAt: it.dueAt,
        status: "pending",
        createdAt: now,
        updatedAt: now,
        causeMsgId:
          it.causes.msgIds.length > 0
            ? it.causes.msgIds[it.causes.msgIds.length - 1]
            : undefined,
        conversationId: it.conversationId,
      };

      // Same capability precond check as today (keep both at commit-time and execute-time)
      if (it.action.kind === "DO") {
        const cap = this.caps.get(it.action.name);
        if (!cap) continue;
        if (cap.precond) {
          const v = await this.evalMental(cap.precond);
          if (v !== "T") continue;
        }
      }

      this.commitments.add(c);
    }
  }

  async executeDue(now: number, context?: TickContext): Promise<void> {
    const due = this.commitments.due(now);
    for (const c of due) {
      let ok = true;
      try {
        await this.execAction(c, now, context);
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
        // Use cancel-key so equality ignores :t, preventing duplicate schedules
        const hash = actionCancelKey(m.action);
        const exists = this.commitments.byCancelKey(hash).length > 0;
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

  async execAction(
    c: Commitment,
    now: number,
    context?: TickContext
  ): Promise<void> {
    const a = c.payload;
    // Get conversation from the commitment, fallback to default
    const conversationId = c.conversationId ?? "default";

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
        this.logger.capability(
          `Agent ${this.id} executing capability ${a.name}`,
          {
            capability: a.name,
            args: a.args,
            commitmentId: c.id,
            conversationId,
          }
        );
        if (cap.precond) {
          const v = await this.evalMental(cap.precond);
          if (v !== "T") {
            // Throw error instead of silent return - marks commitment as failed
            throw new PreconditionFailedError(a.name, v);
          }
        }
        // Temporarily set conversationId for legacy capabilities
        this.currentConversationId = conversationId;
        try {
          this.logger.internal(`Calling capability exec for ${a.name}`);
          await cap.exec(this, a.args, context);
          this.logger.internal(`Capability exec completed for ${a.name}`);
        } finally {
          this.currentConversationId = undefined;
        }
        return;
      }
      case "IF": {
        const v = await this.evalMental(a.cond);
        if (v === "T") {
          const inner: Commitment = {
            ...c,
            payload: a.action,
            actionKey: actionKey(a.action),
            actionCancelKey: actionCancelKey(a.action),
          };
          await this.execAction(inner, now, context);
        }
        return; // 'U' or 'F' → no-op
      }
      case "REFRAIN":
        return; // inert at execution
    }
  }
}
