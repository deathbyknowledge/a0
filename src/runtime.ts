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
} from "./types";
import { actionHash, nowSec } from "./utils";
import { Agent, CommitRule, type RuleContext } from "./agent";
import { DurableObject } from "cloudflare:workers";
import { ProgramCompiler, DslCommitRule, type CompiledProgram } from "./dsl";


/* =========================
 * Bus (in-DO)
 * ========================= */

class Bus {
  private seq = 0;
  private inboxes = new Map<string, Message[]>();
  constructor(private sql: SqlStorage) {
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
      ...[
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
        ...[agentId, limit]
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

export class RuntimeDO extends DurableObject {
  private bus: Bus;
  private messages: Message[] = [];
  private beliefs: BeliefStore;
  private commits: CommitmentLedger;
  private caps: CapabilityRegistry;
  private assistant!: Agent;
  private timegrainMs = 500;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    this.bus = new Bus(ctx.storage.sql);
    this.beliefs = new BeliefStore(new UnimplementedOracle(), ctx.storage.sql);
    this.commits = new CommitmentLedger(ctx.storage.sql);
    this.caps = new CapabilityRegistry();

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
  }

  async fetch(req: Request) {
    const url = new URL(req.url);

    if (req.method === "POST" && url.pathname.endsWith("/program")) {
      const src = await req.text();
      const pc = new ProgramCompiler("assistant");
      const spec = pc.compile(src);
      await this.installProgram(spec);
      return Response.json({ ok: true });
    }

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
      const out = this.bus.listByConversation(convo);
      return Response.json({ messages: out });
    }

    return new Response("DO not found", { status: 404 });
  }

  private async scheduleNextAlarm() {
    // TODO: we want more than just schedules on the next commitment due
    const next = this.commits.nextDueAt();
    if (!next) return;

    // Durable Objects use ms epoch for alarms; your times are in seconds.
    console.log("scheduling alarm for", next);
    await this.ctx.storage.setAlarm(next * 1000);
  }

  private async installProgram(spec: CompiledProgram) {
    this.timegrainMs = spec.timegrainMs ?? this.timegrainMs;
  
    // caps
    for (const def of spec.capabilityDefs) {
      // add capability to agent here
    }
  
    // rules
    this.assistant.rules = spec.rules.map(r => new DslCommitRule(r));
  }

  async alarm() {
    // Run one tick to execute due commitments and possibly schedule new ones
    await this.tick();
    await this.scheduleNextAlarm();
  }

  private async tick() {
    const now = nowSec();
    const inbox = this.bus.drainInbox("assistant", 512);

    // Phase 1: update
    await this.assistant.assimilateInbox(inbox);
    await this.assistant.applyRules(inbox, now);

    // Phase 2: execute due
    await this.assistant.executeDue(now);

    await this.scheduleNextAlarm();
  }

  private async callLLMOrEcho(text: string): Promise<string> {
    return "a";
  }
}

/* =========================
 * Rules
 * ========================= */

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

// Conversation binding handled per-tick on Agent (tracks last inbox conversation id).
