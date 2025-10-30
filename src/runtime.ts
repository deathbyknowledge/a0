import { CapabilityRegistry } from ".";
import { BeliefStore, CommitmentLedger } from "./stores";
import { UnimplementedOracle } from "./logic";
import type {
  Action,
  Belief,
  Commitment,
  DoAction,
  InformAction,
  InformContent,
  Message,
  UnrequestContent,
  MentalCondition,
  Truth
} from "./types";
import { actionHash, nowSec } from "./utils";
import { Agent as Host } from "agents";

/* =========================
 * Bus (in-DO)
 * ========================= */

class Bus {
  private seq = 0;
  private inboxes = new Map<string, Message[]>();
  constructor(
    private sql: SqlStorage,
    private messages: Message[]
  ) {
    this.sql.exec(`
    -- Messages (speech acts)
CREATE TABLE IF NOT EXISTS messages (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  conversation TEXT NOT NULL,
  type         TEXT NOT NULL CHECK (type IN ('INFORM','REQUEST','UNREQUEST')),
  src          TEXT NOT NULL,
  dst          TEXT NOT NULL,
  aboutTime    INTEGER,
  sentAt       INTEGER NOT NULL,
  contentJson  TEXT NOT NULL,
  acked        INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_messages_dst_unacked ON messages(dst, acked, id);

-- Beliefs (projection from INFORMs)
CREATE TABLE IF NOT EXISTS beliefs (
  id           TEXT PRIMARY KEY,
  text         TEXT NOT NULL,
  aboutTime    INTEGER,
  assertedAt   INTEGER NOT NULL,
  polarity     TEXT,
  confidence   REAL,
  current      INTEGER NOT NULL,
  source       TEXT
);
CREATE INDEX IF NOT EXISTS idx_beliefs_current ON beliefs(current);

-- Commitments (scheduler)
CREATE TABLE IF NOT EXISTS commitments (
  id           TEXT PRIMARY KEY,
  toAgentId    TEXT NOT NULL,
  payloadJson  TEXT NOT NULL,
  actionHash   TEXT NOT NULL,
  dueAt        INTEGER NOT NULL,
  status       TEXT NOT NULL CHECK (status IN ('pending','executed','canceled','failed')),
  createdAt    INTEGER NOT NULL,
  updatedAt    INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_commitments_due ON commitments(status, dueAt);
CREATE INDEX IF NOT EXISTS idx_commitments_hash ON commitments(actionHash, status);
`);
  }

  registerAgent(agentId: string) {
    // if (!this.inboxes.has(agentId)) this.inboxes.set(agentId, []);
  }

  send(msg: Omit<Message, "id" | "sentAt">): Message {
    const sentAt = nowSec();
    const contentJson = JSON.stringify(msg.content);
    // Insert and fetch rowid
    const result = this.sql.exec(
      `
      INSERT INTO messages (conversation, type, src, dst, aboutTime, sentAt, contentJson, acked)
      VALUES (?, ?, ?, ?, ?, ?, ?, 0) RETURNING id;
    `,
      [
        msg.conversationId,
        msg.type,
        msg.src,
        msg.dst,
        msg.aboutTime ?? null,
        sentAt,
        contentJson,
      ]
    );

    const id = Number(result.one().id); // DO SQL gives you lastRowId
    return { ...msg, id, sentAt };
  }

  drainInbox(agentId: string, limit = 256): Message[] {
    // Atomically select + ack
    const rows = this.sql
      .exec(
        `
    WITH picked AS (
      SELECT id FROM messages
      WHERE dst = ? AND acked = 0
      ORDER BY id ASC
      LIMIT ?
    )
    UPDATE messages
    SET acked = 1
    WHERE id IN (SELECT id FROM picked)
    RETURNING *
  `,
        [agentId, limit]
      )
      .toArray() as any[];

    return rows.map((r) => ({
      id: r.id,
      type: r.type,
      src: r.src,
      dst: r.dst,
      aboutTime: r.aboutTime ?? undefined,
      sentAt: r.sentAt,
      conversationId: r.conversation,
      content: JSON.parse(r.contentJson),
    }));
  }

  listByConversation(conversation: string): Message[] {
    const rows = this.sql
      .exec(`SELECT * FROM messages WHERE conversation = ? ORDER BY id ASC`, [
        conversation,
      ])
      .toArray() as any[];
    return rows.map((r) => ({
      id: r.id,
      type: r.type,
      src: r.src,
      dst: r.dst,
      aboutTime: r.aboutTime ?? undefined,
      sentAt: r.sentAt,
      conversationId: r.conversation,
      content: JSON.parse(r.contentJson),
    }));
  }
}

export class RuntimeDO extends Host {
  private bus!: Bus;
  private messages: Message[] = [];
  private beliefs!: BeliefStore;
  private commits!: CommitmentLedger;
  private caps!: CapabilityRegistry;
  private assistant!: Agent;
  private timegrainMs = 500;
  private initialized = false;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
  }

  async fetch(req: Request) {
    const url = new URL(req.url);
    if (!this.initialized)
      await this.init(url.searchParams.get("conversation") ?? undefined);

    if (req.method === "POST" && url.pathname.endsWith("/enqueue")) {
      const { conversationId, userId, text } = await req.json<any>();
      const __conv = conversationId ?? "default";
      // Convert the user message into an INFORM from `userId` to `assistant`
      this.bus.send({
        type: "INFORM",
        src: userId ?? "user",
        dst: "assistant",
        conversationId: __conv,
        content: { kind: "INFORM", factText: text },
      });
      // Tick once (update → execute)
      await this.tick();
      return Response.json({ ok: true });
    }

    if (req.method === "GET" && url.pathname.endsWith("/messages")) {
      const convo = url.searchParams.get("conversation") ?? "default";
      const out = this.messages
        .filter((m) => m.conversationId === convo)
        .sort((a, b) => a.id - b.id);
      return Response.json({ messages: out });
    }

    return new Response("DO not found", { status: 404 });
  }

  private async init(initialConversation?: string) {
    await this.ctx.blockConcurrencyWhile(async () => {
      if (this.initialized) return;
      const __conv = initialConversation ?? "default";

      // Load persisted messages if you want; we keep in-memory for tiny demo.
      // this.messages = (await this.state.storage.get<Message[]>('messages')) ?? [];

      this.bus = new Bus(this.ctx.storage.sql, this.messages);
      this.beliefs = new BeliefStore(new UnimplementedOracle());
      this.commits = new CommitmentLedger();
      this.caps = new CapabilityRegistry();

      // Register agents with the bus
      this.bus.registerAgent("assistant");

      // Capabilities
      this.caps.register({
        name: "respond",
        exec: async (agent, args) => {
          // If you’ve got an LLM endpoint, call it here. Otherwise, echo.
          const to = args?.to ?? "user";
          const userText = String(args?.text ?? "");
          const reply = await this.callLLMOrEcho(userText);
          const act: InformAction = {
            kind: "INFORM",
            to,
            factText: reply,
            t: nowSec(),
          };
          // Side effect: send the INFORM right here to keep the demo trivial
          await (agent as any).execAction?.(act, nowSec()); // uses agent.bus
        },
      });

      // Agent program (rules)
      this.assistant = new Agent(
        "assistant",
        this.bus,
        this.beliefs,
        this.commits,
        this.caps,
        [new SimpleInformRule()] // TODO: replace with DSL rule and a default program
      );

      this.initialized = true;
    });
  }

  private async tick() {
    const now = nowSec();
    const inbox = this.bus.drainInbox("assistant", 512);

    // Phase 1: update
    await this.assistant.assimilateInbox(inbox);
    await this.assistant.applyRules(inbox, now);

    // Phase 2: execute due
    await this.assistant.executeDue(now);

    // Persist if you want:
    // await this.state.storage.put('messages', this.messages);
  }

  private async callLLMOrEcho(text: string): Promise<string> {
    return "a";
    // if (this.env.LLM_URL && this.env.LLM_KEY) {
    //   // Replace with your LLM call; keep it short and safe.
    //   // throw new Error('unimplemented'); // uncomment to enforce wiring your LLM
    //   try {
    //     const r = await fetch(this.env.LLM_URL, {
    //       method: "POST",
    //       headers: {
    //         "content-type": "application/json",
    //         authorization: `Bearer ${this.env.LLM_KEY}`
    //       },
    //       body: JSON.stringify({ messages: [{ role: "user", content: text }] })
    //     });
    //     if (!r.ok) throw new Error(`LLM ${r.status}`);
    //     const data = await r.json<any>();
    //     // Map your provider’s format:
    //     return (
    //       String(data.choices?.[0]?.message?.content ?? "").trim() ||
    //       `(no content)`
    //     );
    //   } catch (e: any) {
    //     return `LLM error: ${e?.message ?? e}`;
    //   }
    // }
    // return `you said: ${text}`;
  }
}

/* =========================
 * Rules
 * ========================= */

export interface RuleContext {
  inbox: Message[];
  beliefs: Belief[];
  now: number;
}

abstract class CommitRule {
  abstract evaluate(agent: Agent, ctx: RuleContext): Promise<Action[]>;
}

// Program rule: whenever the assistant receives an INFORM from anyone,
// call DO("respond") and INFORM the user with the reply.
// (This is your “program”. Expand by adding more rules.)
class SimpleInformRule extends CommitRule {
  async evaluate(agent: Agent, ctx: RuleContext): Promise<Action[]> {
    const actions: Action[] = [];
    for (const m of ctx.inbox) {
      if (m.type !== "INFORM") continue;
      const doAct: DoAction = {
        kind: "DO",
        name: "respond",
        args: { to: m.src, text: (m.content as InformContent).factText },
        t: nowSec(),
      };
      // We’ll let the capability itself send the INFORM (keeps example short).
      actions.push(doAct);
    }
    return actions;
  }
}

// Dirty global for demo: the DO binds a single conversation per instance.
let __conv = "default";
function currentConversation() {
  return __conv;
}

/* =========================
 * Agent
 * ========================= */

export class Agent {
  public lastTickAt = 0;
  constructor(
    public readonly id: string,
    public readonly bus: Bus,
    public readonly beliefs: BeliefStore,
    public readonly commitments: CommitmentLedger,
    public readonly caps: CapabilityRegistry,
    public rules: CommitRule[] = []
  ) {}

  async assimilateInbox(inbox: Message[]): Promise<void> {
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
          toAgentId: targetAgentFor(a, this.id),
          payload: a,
          actionHash: actionHash(a),
          dueAt,
          status: "pending",
          createdAt: now,
          updatedAt: now,
        };
        // Minimal capability precheck on add
        if (a.kind === "DO") {
          const cap = this.caps.get(a.name);
          if (!cap) continue;
          // TODO: If cap.precond exists, evaluate with beliefs (unimplemented here).
        }
        this.commitments.add(c);
      }
    }
  }

  async executeDue(now: number): Promise<void> {
    const due = this.commitments.due(now);
    for (const c of due) {
      try {
        await this.execAction(c.payload, now);
        c.status = "executed";
      } catch {
        c.status = "failed";
      }
      c.updatedAt = now;
    }
  }

  private async execAction(a: Action, now: number): Promise<void> {
    switch (a.kind) {
      case "INFORM":
        this.bus.send({
          type: "INFORM",
          src: this.id,
          dst: a.to,
          aboutTime: a.t,
          conversationId: currentConversation(), // minimal: bind per-DO
          content: { kind: "INFORM", factText: a.factText, factAboutTime: a.t },
        });
        return;
      case "REQUEST":
        this.bus.send({
          type: "REQUEST",
          src: this.id,
          dst: a.to,
          aboutTime: a.t,
          conversationId: currentConversation(),
          content: { kind: "REQUEST", action: a.action },
        });
        return;
      case "UNREQUEST":
        this.bus.send({
          type: "UNREQUEST",
          src: this.id,
          dst: a.to,
          aboutTime: a.t,
          conversationId: currentConversation(),
          content: { kind: "UNREQUEST", action: a.action },
        });
        return;
      case "DO": {
        const cap = this.caps.get(a.name);
        if (!cap) throw new Error(`unknown capability: ${a.name}`);
        // TODO: re-check cap.precond here.
        await cap.exec(this, a.args);
        return;
      }
      case "IF": {
        // TODO: Mental conditions eval is unimplemented in this tiny demo.
        throw new Error("IF action not supported in demo");
      }
      case "REFRAIN":
        return; // inert at execution
    }
  }

  async evalMental(m: MentalCondition): Promise<Truth> {
    switch (m.kind) {
      case "TRUE":
        return "T";
      case "B": {
        // naive: substring over current beliefs
        const q = m.queryText.toLowerCase();
        const hit = this.beliefs
          .allCurrent()
          .some((b) => b.text.toLowerCase().includes(q));
        return hit ? "T" : "U"; // leave 'F' for explicit negation later
      }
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
}

function targetAgentFor(a: Action, self: string): string {
  switch (a.kind) {
    case "INFORM":
      return a.to;
    case "REQUEST":
      return a.to;
    case "UNREQUEST":
      return a.to;
    default:
      return self;
  }
}
