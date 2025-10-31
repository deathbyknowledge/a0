import { CapabilityRegistry } from ".";
import { BeliefStore, CommitmentLedger } from "./stores";
import { UnimplementedOracle } from "./logic";
import type {
  Action,
  DoAction,
  InformAction,
  InformContent,
  Message,
  MentalCondition,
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
  agentId      TEXT NOT NULL,
  text         TEXT NOT NULL,
  aboutTime    INTEGER,
  assertedAt   INTEGER NOT NULL,
  polarity     TEXT,
  confidence   REAL,
  current      INTEGER NOT NULL,
  source       TEXT
);
CREATE INDEX IF NOT EXISTS idx_beliefs_agent_current ON beliefs(agentId, current);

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

interface AgentProfile {
  timegrainMs: number;
  allowedCaps: Set<string>;
  capPreconds: Map<string, MentalCondition | undefined>;
  programSource: string | null;
}

class ScopedCapabilityRegistry {
  constructor(
    private global: CapabilityRegistry,
    private profile: AgentProfile
  ) {}

  get(name: string) {
    if (!this.profile.allowedCaps.has(name)) return undefined;
    const cap = this.global.get(name);
    if (!cap) return undefined;
    const precond = this.profile.capPreconds.get(name);
    if (precond !== undefined) {
      return { ...cap, precond };
    }
    return cap;
  }

  allow(name: string) {
    this.profile.allowedCaps.add(name);
  }

  setPrecond(name: string, cond?: MentalCondition) {
    if (cond) this.profile.capPreconds.set(name, cond);
    else this.profile.capPreconds.delete(name);
  }

  allowed(): string[] {
    return [...this.profile.allowedCaps];
  }
}

interface AgentContext {
  agent: Agent;
  beliefs: BeliefStore;
  commitments: CommitmentLedger;
  caps: ScopedCapabilityRegistry;
  profile: AgentProfile;
}

export class RuntimeDO extends DurableObject {
  private bus: Bus;
  private sql: SqlStorage;
  private oracle = new UnimplementedOracle();
  private agents = new Map<string, AgentContext>();
  private globalCaps: CapabilityRegistry;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    this.sql = ctx.storage.sql;
    this.bus = new Bus(this.sql);
    this.globalCaps = this.createGlobalCapabilityRegistry();
    this.ensureAgentSchema();
    this.loadPersistedAgents();
    if (!this.agents.has("assistant")) {
      this.ensureAgent("assistant", { rules: [new SimpleInformRule()] });
    }
  }

  private createGlobalCapabilityRegistry(): CapabilityRegistry {
    const registry = new CapabilityRegistry();
    registry.register({
      name: "respond",
      exec: async (agent, args) => {
        const to = args?.to ?? "user";
        const userText = String(args?.text ?? "");
        const reply = await this.callLLMOrEcho(userText);
        const act: InformAction = {
          kind: "INFORM",
          to,
          factText: reply,
          t: nowSec(),
        };
        await (agent as any).execAction?.(act, nowSec());
      },
    });
    registry.register({
      name: "echo",
      exec: async (agent, args) => {
        const to = args?.to ?? "user";
        const text = String(args?.text ?? "");
        const act: InformAction = {
          kind: "INFORM",
          to,
          factText: text,
          t: nowSec(),
        };
        await (agent as any).execAction?.(act, nowSec());
      },
    });
    return registry;
  }

  private ensureAgentSchema(): void {
    const info = this.sql
      .exec<{ name: string }>(`PRAGMA table_info(agents)`)
      .toArray();
    const hasTimegrain = info.some((c) => c.name === "timegrain_ms");
    if (!hasTimegrain) {
      this.sql.exec(`DROP TABLE IF EXISTS agents`);
      this.sql.exec(`DROP TABLE IF EXISTS agent_capabilities`);
    }
    this.sql.exec(`
      CREATE TABLE IF NOT EXISTS agents (
        id             TEXT PRIMARY KEY,
        timegrain_ms   INTEGER NOT NULL,
        program_source TEXT
      )
    `);
    this.sql.exec(`
      CREATE TABLE IF NOT EXISTS agent_capabilities (
        agent_id        TEXT NOT NULL,
        capability_name TEXT NOT NULL,
        precond_json    TEXT,
        PRIMARY KEY (agent_id, capability_name)
      )
    `);
    this.sql.exec(
      `CREATE INDEX IF NOT EXISTS idx_agent_caps_agent ON agent_capabilities(agent_id)`
    );
  }

  private createDefaultProfile(): AgentProfile {
    return {
      timegrainMs: 500,
      allowedCaps: new Set(["respond"]),
      capPreconds: new Map(),
      programSource: null,
    };
  }

  private loadPersistedAgents(): void {
    const agents = this.sql
      .exec<{ id: string; timegrain_ms: number; program_source: string | null }>(
        `SELECT id, timegrain_ms, program_source FROM agents`
      )
      .toArray();
    for (const row of agents) {
      const capRows = this.sql
        .exec<{ capability_name: string; precond_json: string | null }>(
          `SELECT capability_name, precond_json FROM agent_capabilities WHERE agent_id = ?`,
          row.id
        )
        .toArray();
      const allowedCaps = new Set<string>();
      const capPreconds = new Map<string, MentalCondition | undefined>();
      for (const cap of capRows) {
        allowedCaps.add(cap.capability_name);
        const cond = this.deserializeMentalCondition(cap.precond_json);
        if (cond) capPreconds.set(cap.capability_name, cond);
      }
      if (allowedCaps.size === 0) allowedCaps.add("respond");
      const profile: AgentProfile = {
        timegrainMs: row.timegrain_ms ?? 500,
        allowedCaps,
        capPreconds,
        programSource: row.program_source ?? null,
      };
      this.ensureAgent(row.id, {
        profile,
        rules: [new SimpleInformRule()],
        skipPersist: true,
      });
      if (profile.programSource) {
        try {
          const pc = new ProgramCompiler(row.id);
          const spec = pc.compile(profile.programSource);
          this.applyProgramSpec(row.id, spec, false, profile.programSource);
        } catch (err) {
          console.warn("failed to recompile program for agent", row.id, err);
        }
      }
    }
  }

  private saveAgent(agentId: string, profile: AgentProfile): void {
    if (profile.allowedCaps.size === 0) {
      profile.allowedCaps.add("respond");
    }
    this.sql.exec(
      `INSERT INTO agents (id, timegrain_ms, program_source)
       VALUES (?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET timegrain_ms = excluded.timegrain_ms, program_source = excluded.program_source`,
      ...[agentId, profile.timegrainMs, profile.programSource ?? null]
    );
    this.sql.exec(`DELETE FROM agent_capabilities WHERE agent_id = ?`, agentId);
    for (const name of profile.allowedCaps) {
      const precond = profile.capPreconds.get(name);
      this.sql.exec(
        `INSERT INTO agent_capabilities (agent_id, capability_name, precond_json)
         VALUES (?, ?, ?)`,
        ...[agentId, name, this.serializeMentalCondition(precond)]
      );
    }
  }

  private serializeMentalCondition(
    cond: MentalCondition | undefined
  ): string | null {
    if (!cond) return null;
    return JSON.stringify(cond);
  }

  private deserializeMentalCondition(
    text: string | null
  ): MentalCondition | undefined {
    if (!text) return undefined;
    try {
      return JSON.parse(text);
    } catch {
      return undefined;
    }
  }

  private applyProgramSpec(
    agentId: string,
    spec: CompiledProgram,
    persist = true,
    programSource?: string
  ): void {
    const ctx = this.ensureAgent(agentId);
    ctx.profile.timegrainMs = spec.timegrainMs ?? ctx.profile.timegrainMs;
    if (programSource !== undefined) ctx.profile.programSource = programSource;

    const neededCaps = new Set<string>();
    for (const def of spec.capabilityDefs) neededCaps.add(def.name);
    for (const rule of spec.rules) {
      for (const eff of rule.effects) this.collectCapabilities(eff.action, neededCaps);
    }
    if (neededCaps.size === 0) neededCaps.add("respond");

    const nextAllowed = new Set(neededCaps);
    ctx.profile.allowedCaps = nextAllowed;
    const nextPreconds = new Map<string, MentalCondition | undefined>();
    for (const def of spec.capabilityDefs) {
      if (def.precond) nextPreconds.set(def.name, def.precond);
    }
    ctx.profile.capPreconds = nextPreconds;

    ctx.agent.rules = spec.rules.map((r) => new DslCommitRule(r));
    if (persist) this.saveAgent(agentId, ctx.profile);
  }

  async fetch(req: Request) {
    const url = new URL(req.url);

    if (req.method === "POST" && url.pathname.endsWith("/program")) {
      const { agentId, text } = await req.json<any>();
      const targetId = agentId ?? "assistant";
      const pc = new ProgramCompiler(targetId);
      this.ensureAgent(targetId);
      const src = String(text ?? "");
      const spec = pc.compile(src);
      await this.installProgram(targetId, spec, src);
      return Response.json({ ok: true });
    }

    if (req.method === "POST" && url.pathname.endsWith("/enqueue")) {
      const { conversationId, userId, text, agentId } = await req.json<any>();
      const targetId = agentId ?? "assistant";
      this.ensureAgent(targetId);
      const __conv = conversationId ?? "default";
      // Convert the user message into an INFORM from `userId` to the target agent
      this.bus.send({
        type: "INFORM",
        src: userId ?? "user",
        dst: targetId,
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

    if (req.method === "GET" && url.pathname.endsWith("/agents")) {
      return Response.json({
        agents: [...this.agents.keys()],
      });
    }

    return new Response("DO not found", { status: 404 });
  }

  private async scheduleNextAlarm() {
    const nextDue = [...this.agents.values()]
      .map((ctx) => ctx.commitments.nextDueAt())
      .filter((n): n is number => typeof n === "number");
    if (nextDue.length === 0) return;
    const next = Math.min(...nextDue);
    await this.ctx.storage.setAlarm(next * 1000);
  }

  private async installProgram(
    agentId: string,
    spec: CompiledProgram,
    source: string
  ) {
    this.applyProgramSpec(agentId, spec, true, source);
  }

  private ensureAgent(
    agentId: string,
    opts?: { rules?: CommitRule[]; profile?: AgentProfile; skipPersist?: boolean }
  ): AgentContext {
    let ctx = this.agents.get(agentId);
    if (!ctx) {
      const profile = opts?.profile ?? this.createDefaultProfile();
      if (profile.allowedCaps.size === 0) profile.allowedCaps.add("respond");
      const caps = new ScopedCapabilityRegistry(this.globalCaps, profile);
      const beliefs = new BeliefStore(this.oracle, agentId, this.sql);
      const commitments = new CommitmentLedger(this.sql, agentId);
      const rules = opts?.rules ?? [new SimpleInformRule()];
      const agent = new Agent(
        agentId,
        this.bus,
        beliefs,
        commitments,
        caps,
        rules
      );
      ctx = {
        agent,
        beliefs,
        commitments,
        caps,
        profile,
      };
      this.agents.set(agentId, ctx);
      this.bus.registerAgent(agentId);
      if (!opts?.skipPersist) this.saveAgent(agentId, profile);
    } else if (opts?.rules) {
      ctx.agent.rules = opts.rules;
    }
    return ctx;
  }

  private collectCapabilities(action: Action, out: Set<string>): void {
    switch (action.kind) {
      case "DO":
        out.add(action.name);
        return;
      case "REQUEST":
      case "UNREQUEST":
      case "REFRAIN":
        this.collectCapabilities(action.action, out);
        return;
      case "IF":
        this.collectCapabilities(action.action, out);
        return;
      default:
        return;
    }
  }

  async alarm() {
    // Run one tick to execute due commitments and possibly schedule new ones
    await this.tick();
    await this.scheduleNextAlarm();
  }

  private async tick() {
    const now = nowSec();
    for (const [agentId, ctx] of this.agents) {
      const inbox = this.bus.drainInbox(agentId, 512);
      await ctx.agent.assimilateInbox(inbox);
      await ctx.agent.applyRules(inbox, now);
      await ctx.agent.executeDue(now);
    }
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
