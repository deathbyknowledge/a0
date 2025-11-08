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
import type { DslEngine} from "./engine";
import type { BeliefStore, CommitmentLedger } from "./stores";
import { parseSExpr, evaluateTimeExpr, parseMentalCondition } from "./dsl";
import promptTemplate from "./prompts";
import type { ScopedCapabilityRegistry } from "./runtime-shared";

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
    this.name = 'PreconditionFailedError';
  }
}

export class Agent {
  public lastTickAt = 0;
  public program?: { engine: DslEngine }; // DslEngine; set by runtime
  public currentConversationId?: string; // Temporarily set during execution for legacy capabilities
  public llmSamplingEnabled = false; // Set by runtime from profile
  constructor(
    public readonly id: string,
    public readonly bus: any,
    public readonly beliefs: BeliefStore,
    public readonly commitments: CommitmentLedger,
    public readonly caps: ScopedCapabilityRegistry
  ) {}

  /**
   * Build prompt from template with current agent state
   */
  buildPrompt(opts: {
    now: number;
    timegrainSec: number;
    inbox: Message[];
    agentsDirectory: Map<string, string[]>;
  }): string {
    const { now, timegrainSec, inbox, agentsDirectory } = opts;
    
    // Format beliefs
    const beliefs = this.beliefs.allCurrent();
    const beliefsTxt = beliefs.length > 0
      ? beliefs.map(b => `- ${b.text}${b.aboutTime ? ` @t=${b.aboutTime}` : ""}`).join("\n")
      : "(none)";
    
    // Format commitments
    const commitments = this.commitments.pending();
    const commitmentsTxt = commitments.length > 0
      ? commitments.map(c => {
          const action = JSON.stringify(c.payload);
          return `- due=${c.dueAt} :: ${action}`;
        }).join("\n")
      : "(none)";
    
    // Format capabilities (private actions)
    const caps = this.caps.allowed();
    const capsTxt = caps.length > 0
      ? caps.map(name => {
          const cap = this.caps.get(name);
          const precond = cap?.precond ? ` IF ${JSON.stringify(cap.precond)}` : "";
          return `- (DO t ${name}(...))${precond}`;
        }).join("\n")
      : "(none)";
    
    // Format agents directory
    const agentsDirTxt = [...agentsDirectory.entries()]
      .filter(([id]) => id !== this.id) // exclude self
      .map(([id, caps]) => `- ${id}: ${caps.join(", ") || "(no capabilities)"}`)
      .join("\n") || "(no other agents)";
    
    // Format incoming messages
    const inboxTxt = inbox.length > 0
      ? inbox.map(m => {
          const content = m.type === "INFORM" 
            ? (m.content as any).factText 
            : JSON.stringify(m.content);
          return `- (${m.src} ${m.type} ${content})`;
        }).join("\n")
      : "(none)";
    
    // Replace placeholders
    return promptTemplate
      .replace(/\{\{AGENT_NAME\}\}/g, this.id)
      .replace(/\{\{NOW_ISO\}\}/g, String(now))
      .replace(/\{\{TIMEGRAIN_SECONDS\}\}/g, String(timegrainSec))
      .replace(/\{\{BELIEFS_BLOCK\}\}/g, beliefsTxt)
      .replace(/\{\{COMMITMENTS_BLOCK\}\}/g, commitmentsTxt)
      .replace(/\{\{CAPABILITIES_BLOCK\}\}/g, capsTxt)
      .replace(/\{\{AGENTS_DIRECTORY_BLOCK\}\}/g, agentsDirTxt)
      .replace(/\{\{INCOMING_MESSAGES_BLOCK\}\}/g, inboxTxt)
      .replace(/\{\{PRIVATE_ACTION\}\}/g, caps.length > 0 ? caps[0] : "noop");
  }

  /**
   * Parse Agent-0 text output from LLM into typed Actions
   */
  parseAgent0Text(text: string, now: number): Action[] {
    const actions: Action[] = [];
    const lines = text.split("\n").map(l => l.trim()).filter(l => l && !l.startsWith(";"));
    
    for (const line of lines) {
      try {
        const sexprs = parseSExpr(line);
        if (sexprs.length === 0) continue;
        
        for (const sexpr of sexprs) {
          if (!Array.isArray(sexpr)) continue;
          
          const action = this.parseActionSExpr(sexpr, now);
          if (action) {
            // Check for termination
            if (action.kind === "DO" && action.name === "noop") {
              return actions; // Stop parsing at (DO now noop)
            }
            actions.push(action);
          }
        }
      } catch (err) {
        // Log and skip malformed lines
        console.warn(`Failed to parse line: ${line}`, err);
      }
    }
    
    return actions;
  }

  /**
   * Parse a single S-expression into an Action
   */
  private parseActionSExpr(sexpr: any, now: number): Action | null {
    if (!Array.isArray(sexpr)) return null;
    
    const kind = String(sexpr[0]).toUpperCase();
    
    try {
      switch (kind) {
        case "INFORM": {
          const [, t, to, ...textParts] = sexpr;
          return {
            kind: "INFORM",
            to: String(to),
            factText: textParts.map(x => this.flattenSExprText(x)).join(" "),
            t: this.resolveTimeExpr(t, now)
          };
        }
        case "REQUEST": {
          const [, t, to, innerAction] = sexpr;
          const inner = this.parseActionSExpr(innerAction, now);
          if (!inner) return null;
          return {
            kind: "REQUEST",
            to: String(to),
            action: inner,
            t: this.resolveTimeExpr(t, now)
          };
        }
        case "UNREQUEST": {
          const [, t, to, innerAction] = sexpr;
          const inner = this.parseActionSExpr(innerAction, now);
          if (!inner) return null;
          return {
            kind: "UNREQUEST",
            to: String(to),
            action: inner,
            t: this.resolveTimeExpr(t, now)
          };
        }
        case "DO": {
          const [, t, name, ...kvPairs] = sexpr;
          const args = this.parseKvArgs(kvPairs);
          return {
            kind: "DO",
            name: String(name),
            args,
            t: this.resolveTimeExpr(t, now)
          };
        }
        case "IF": {
          const [, cond, innerAction] = sexpr;
          const inner = this.parseActionSExpr(innerAction, now);
          if (!inner) return null;
          // Parse mental condition using shared parser
          const parsedCond = parseMentalCondition(
            cond,
            (a) => this.resolveAgentId(a),
            (s) => this.flattenSExprText(s),
            (s) => this.parseActionSExpr(s, now) as Action
          );
          return {
            kind: "IF",
            cond: parsedCond,
            action: inner
          };
        }
        case "REFRAIN": {
          const [, innerAction] = sexpr;
          const inner = this.parseActionSExpr(innerAction, now);
          if (!inner) return null;
          return {
            kind: "REFRAIN",
            action: inner
          };
        }
        default:
          return null;
      }
    } catch (err) {
      console.warn(`Failed to parse action S-expr:`, sexpr, err);
      return null;
    }
  }

  /**
   * Resolve time expression (supports arithmetic)
   */
  private resolveTimeExpr(t: any, now: number): number | undefined {
    if (t === undefined || t === null) return now;
    if (typeof t === "number") return t;
    if (Array.isArray(t)) {
      return evaluateTimeExpr(t, now);
    }
    const s = String(t);
    if (s === "now") return now;
    if (/^\d+$/.test(s)) return Number(s);
    return now;
  }

  /**
   * Parse key-value arguments (:key val :key2 val2 ...)
   */
  private parseKvArgs(items: any[]): any {
    const args: any = {};
    for (let i = 0; i < items.length; i += 2) {
      const k = String(items[i]);
      if (!k.startsWith(":")) continue;
      const v = items[i + 1];
      args[k.slice(1)] = Array.isArray(v) 
        ? v.map(String).join(" ")
        : typeof v === "number" ? v : String(v);
    }
    return args;
  }

  /**
   * Resolve agent identifier (e.g., "me" or "myself" → agent ID)
   */
  private resolveAgentId(a: any): string {
    const s = String(a);
    if (s === "me" || s === "myself") return this.id;
    return s;
  }

  /**
   * Flatten S-expression into plain text
   */
  private flattenSExprText(s: any): string {
    if (Array.isArray(s)) {
      return s.map((x) => this.flattenSExprText(x)).join(" ");
    }
    return String(s);
  }

  /**
   * Sample LLM to generate actions based on current mental state
   */
  async sampleLLM(opts: {
    now: number;
    timegrainSec: number;
    inbox: Message[];
    agentsDirectory: Map<string, string[]>;
    conversationId?: string;
    llmCaller: (prompt: string) => Promise<string>;
  }): Promise<void> {
    if (!this.llmSamplingEnabled) return;
    
    const { now, timegrainSec, inbox, agentsDirectory, conversationId, llmCaller } = opts;
    
    // Build prompt
    const prompt = this.buildPrompt({ now, timegrainSec, inbox, agentsDirectory });
    console.log(prompt);
    
    // Call LLM
    let rawOutput: string;
    try {
      rawOutput = await llmCaller(prompt);
      console.log(rawOutput);
    } catch (err) {
      console.warn(`LLM sampling failed for ${this.id}:`, err);
      return;
    }
    
    // Parse output
    const actions = this.parseAgent0Text(rawOutput, now);
    
    // Convert to commitments
    for (const action of actions) {
      // Validate capability preconditions for DO actions
      if (action.kind === "DO") {
        const cap = this.caps.get(action.name);
        if (!cap) {
          console.warn(`Agent ${this.id} tried to commit unknown capability: ${action.name}`);
          continue;
        }
        if (cap.precond) {
          const v = await this.evalMental(cap.precond);
          if (v !== "T") {
            console.warn(`Agent ${this.id} capability ${action.name} precondition failed: ${v}`);
            continue;
          }
        }
      }
      
      // Create commitment
      const dueAt = typeof (action as any).t === "number" ? (action as any).t : now;
      const commitment: Commitment = {
        id: crypto.randomUUID(),
        toAgentId: this.id,
        payload: action,
        actionKey: actionKey(action),
        actionCancelKey: actionCancelKey(action),
        dueAt,
        status: "pending",
        createdAt: now,
        updatedAt: now,
        conversationId: conversationId ?? "default"
      };
      
      this.commitments.add(commitment);
    }
  }

  async assimilateInbox(inbox: Message[]): Promise<void> {
    for (const m of inbox) {
      if (m.type === "INFORM") await this.beliefs.addGullibleFromInform(m);
      if (m.type === "UNREQUEST") {
        const cancelKey = actionCancelKey((m.content as UnrequestContent).action);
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

  async executeDue(now: number): Promise<void> {
    const due = this.commitments.due(now);
    for (const c of due) {
      let ok = true;
      try {
        await this.execAction(c, now);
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

  async execAction(c: Commitment, now: number): Promise<void> {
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
        console.log(`[Agent.execAction] Agent ${this.id} executing capability:`, {
          capability: a.name,
          args: a.args,
          commitmentId: c.id,
          conversationId
        });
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
          if (v !== "T") {
            // Throw error instead of silent return - marks commitment as failed
            throw new PreconditionFailedError(a.name, v);
          }
        }
        // Temporarily set conversationId for legacy capabilities
        this.currentConversationId = conversationId;
        try {
          console.log(`[Agent.execAction] Calling capability exec for ${a.name}`);
          await cap.exec(this, a.args);
          console.log(`[Agent.execAction] Capability exec completed for ${a.name}`);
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
          }
          await this.execAction(inner, now);
        }
        return; // 'U' or 'F' → no-op
      }
      case "REFRAIN":
        return; // inert at execution
    }
  }
}
