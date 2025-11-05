import { CapabilityRegistry } from ".";
import { BeliefStore, CommitmentLedger } from "./stores";
import { MockOracle, LLMOracle, type LlmBeliefOracle } from "./logic";
import type {
  Action,
  DoAction,
  InformAction,
  InformContent,
  Message,
  MentalCondition,
  UnrequestContent,
  Commitment,
} from "./types";
import { actionKey, actionCancelKey, nowSec } from "./utils";
import { Agent } from "./agent";
import { DurableObject } from "cloudflare:workers";
import { ProgramCompiler, type CompiledProgram } from "./dsl";
import { DslEngine } from "./engine";
import type { RuntimeConfig, LLMConfig, OracleConfig } from "./config";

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
  id              TEXT PRIMARY KEY,
  toAgentId       TEXT NOT NULL,
  payloadJson     TEXT NOT NULL,
  actionKey       TEXT NOT NULL,
  actionCancelKey TEXT NOT NULL,
  dueAt           INTEGER NOT NULL,
  status          TEXT NOT NULL CHECK (status IN ('pending','executed','canceled','failed')),
  createdAt       INTEGER NOT NULL,
  updatedAt       INTEGER NOT NULL,
  causeMsgId      INTEGER,
  conversationId  TEXT
);
CREATE INDEX IF NOT EXISTS idx_commitments_due ON commitments(status, dueAt);
CREATE INDEX IF NOT EXISTS idx_commitments_hash ON commitments(actionKey, status);
CREATE INDEX IF NOT EXISTS idx_commitments_cancel_hash ON commitments(actionCancelKey, status);

-- Rule execution traces (for Rule Tracer)
CREATE TABLE IF NOT EXISTS rule_traces (
  id           TEXT PRIMARY KEY,
  agentId      TEXT NOT NULL,
  ruleIndex    INTEGER NOT NULL,
  tickAt       INTEGER NOT NULL,
  msgcondMatches TEXT, -- JSON array of envs
  mentalResult TEXT,   -- T/F/U
  mentalExplanation TEXT,
  effectsCommitted INTEGER NOT NULL,
  whyNotReason TEXT
);
CREATE INDEX IF NOT EXISTS idx_rule_traces_agent ON rule_traces(agentId, tickAt DESC);

-- Oracle verdict logs
CREATE TABLE IF NOT EXISTS oracle_logs (
  id           TEXT PRIMARY KEY,
  agentId      TEXT NOT NULL,
  operation    TEXT NOT NULL, -- 'entailedBy' | 'contradicts'
  queryJson    TEXT NOT NULL,
  beliefIdsJson TEXT,
  verdict      TEXT NOT NULL, -- T/F/U
  explanation  TEXT,
  timestamp    INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_oracle_logs_agent ON oracle_logs(agentId, timestamp DESC);

-- Contradiction queue
CREATE TABLE IF NOT EXISTS contradiction_queue (
  id           TEXT PRIMARY KEY,
  agentId      TEXT NOT NULL,
  newBeliefId  TEXT NOT NULL,
  conflictingBeliefId TEXT NOT NULL,
  status       TEXT NOT NULL, -- 'pending' | 'resolved'
  resolution   TEXT, -- 'keep_new' | 'keep_old' | 'negate' | 'retract'
  queuedAt     INTEGER NOT NULL,
  resolvedAt   INTEGER
);
CREATE INDEX IF NOT EXISTS idx_contradiction_queue_agent ON contradiction_queue(agentId, status);

-- Belief state transition events (for timeline)
CREATE TABLE IF NOT EXISTS belief_events (
  id           TEXT PRIMARY KEY,
  agentId      TEXT NOT NULL,
  beliefId     TEXT NOT NULL,
  action       TEXT NOT NULL, -- 'insert' | 'retract'
  timestamp    INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_belief_events_agent_ts ON belief_events(agentId, timestamp DESC);

-- Commitment state transition events (for timeline)
CREATE TABLE IF NOT EXISTS commitment_events (
  id           TEXT PRIMARY KEY,
  commitmentId TEXT NOT NULL,
  agentId      TEXT NOT NULL,
  fromStatus   TEXT,
  toStatus     TEXT NOT NULL,
  timestamp    INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_commitment_events_agent_ts ON commitment_events(agentId, timestamp DESC);

-- Capability precondition checks (for Capabilities tab)
CREATE TABLE IF NOT EXISTS capability_checks (
  id           TEXT PRIMARY KEY,
  agentId      TEXT NOT NULL,
  capabilityName TEXT NOT NULL,
  timestamp    INTEGER NOT NULL,
  result       TEXT NOT NULL, -- T/F/U
  oracleLogId  TEXT
);
CREATE INDEX IF NOT EXISTS idx_capability_checks_agent ON capability_checks(agentId, capabilityName, timestamp DESC);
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

  getMessage(id: number): Message | undefined {
    try {
      const row = this.sql
        .exec(`SELECT * FROM messages WHERE id = ?`, id)
        .one() as any;

      if (!row) return undefined;

      return {
        id: row.id,
        type: row.type,
        src: row.src,
        dst: row.dst,
        aboutTime: row.aboutTime ?? undefined,
        sentAt: row.sentAt,
        conversationId: row.conversation,
        content: JSON.parse(row.contentJson),
      };
    } catch {
      return undefined;
    }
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
  llmSamplingEnabled: boolean;
  allowedCaps: Set<string>;
  capPreconds: Map<string, MentalCondition | undefined>;
  programSource: string | null;
}

export class ScopedCapabilityRegistry {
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
  private oracle: LlmBeliefOracle;
  private agents = new Map<string, AgentContext>();
  private globalCaps: CapabilityRegistry;
  private wsConnections = new Set<WebSocket>();
  private llmSampler?: (prompt: string) => Promise<string>;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    // Oracle will be initialized from config in initializeFromConfig()
    // Temporary default until config is applied
    this.oracle = env.LLM_URL && env.LLM_KEY
        ? new LLMOracle({ LLM_URL: env.LLM_URL, LLM_KEY: env.LLM_KEY })
        : new MockOracle();
    this.sql = ctx.storage.sql;
    this.bus = new Bus(this.sql);
    this.globalCaps = this.createGlobalCapabilityRegistry();
    this.ensureAgentSchema();
    this.loadPersistedAgents();
    // Config will be applied by initializeFromConfig() called from factory
  }
  
  /**
   * Initialize runtime from user-provided config.
   * Called by the factory after construction.
   */
  protected initializeFromConfig(config: RuntimeConfig): void {
    // Register capabilities from config
    for (const cap of config.capabilities) {
      this.globalCaps.register(cap);
    }
    
    // Set up Oracle with separate config (or fallback to agent LLM config)
    if (config.oracle) {
      // Use dedicated oracle config
      this.oracle = new LLMOracle({
        LLM_URL: config.oracle.url,
        LLM_KEY: config.oracle.apiKey,
        LLM_MODEL: config.oracle.model,
      });
    } else if (config.llm) {
      // Fallback to agent LLM config
      this.oracle = new LLMOracle({
        LLM_URL: config.llm.url,
        LLM_KEY: config.llm.apiKey,
        LLM_MODEL: config.llm.model,
      });
    } else if (this.env.LLM_URL && this.env.LLM_KEY) {
      // Fallback to env vars (already initialized in constructor)
      // Keep existing oracle
    } else {
      // No LLM config at all - use MockOracle
      this.oracle = new MockOracle();
    }
    
    // Set up LLM sampler for agent reasoning
    if (config.llmSampler) {
      this.llmSampler = config.llmSampler;
    } else if (config.llm) {
      // Use provided LLM config
      this.llmSampler = async (prompt: string) => {
        return this.callLLMWithConfig(prompt, config.llm!);
      };
    } else if (this.env.LLM_URL && this.env.LLM_KEY) {
      // Fallback to env vars
      this.llmSampler = async (prompt: string) => {
        return this.callLLM(prompt);
      };
    }
    // No default echo sampler - tests must explicitly configure llmSampler in RuntimeConfig
    
    // Initialize configured agents
    if (config.agents) {
      for (const agentConfig of config.agents) {
        try {
          const pc = new ProgramCompiler(agentConfig.id);
          const spec = pc.compile(agentConfig.programSource);
          
          // Validate LLM config if agent uses llm-sampling
          if (spec.llmSamplingEnabled && !this.llmSampler) {
            throw new Error(
              `Agent '${agentConfig.id}' has llm-sampling enabled but no LLM configuration provided. ` +
              `Provide llm config, llmSampler function, or set LLM_URL/LLM_KEY env vars.`
            );
          }
          
          this.applyProgramSpec(agentConfig.id, spec, true, agentConfig.programSource);
          
          // Add initial beliefs if specified
          if (spec.initialBeliefs.length > 0) {
            const ctx = this.agents.get(agentConfig.id);
            if (ctx) {
              const now = nowSec();
              for (const beliefText of spec.initialBeliefs) {
                this.sql.exec(
                  `INSERT INTO beliefs (id, agentId, text, assertedAt, current, source)
                   VALUES (?, ?, ?, ?, 1, 'initial')`,
                  crypto.randomUUID(),
                  agentConfig.id,
                  beliefText,
                  now
                );
              }
            }
          }
        } catch (err) {
          console.error(`Failed to initialize agent '${agentConfig.id}':`, err);
          throw err;
        }
      }
    }
  }

  private createGlobalCapabilityRegistry(): CapabilityRegistry {
    const registry = new CapabilityRegistry();
    // Capabilities are registered from user config
    return registry;
  }

  private ensureAgentSchema(): void {
    const info = this.sql
      .exec<{ name: string }>(`PRAGMA table_info(agents)`)
      .toArray();
    const hasTimegrain = info.some((c) => c.name === "timegrain_ms");
    const hasLlmSampling = info.some((c) => c.name === "llm_sampling");
    if (!hasTimegrain || !hasLlmSampling) {
      this.sql.exec(`DROP TABLE IF EXISTS agents`);
      this.sql.exec(`DROP TABLE IF EXISTS agent_capabilities`);
    }
    this.sql.exec(`
      CREATE TABLE IF NOT EXISTS agents (
        id             TEXT PRIMARY KEY,
        timegrain_ms   INTEGER NOT NULL,
        llm_sampling   INTEGER NOT NULL DEFAULT 0,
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
      llmSamplingEnabled: false,
      allowedCaps: new Set(),
      capPreconds: new Map(),
      programSource: null,
    };
  }

  private loadPersistedAgents(): void {
    const agents = this.sql
      .exec<{
        id: string;
        timegrain_ms: number;
        llm_sampling: number;
        program_source: string | null;
      }>(`SELECT id, timegrain_ms, llm_sampling, program_source FROM agents`)
      .toArray();
    for (const row of agents) {
      const capRows = this.sql
        .exec<{
          capability_name: string;
          precond_json: string | null;
        }>(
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
      const profile: AgentProfile = {
        timegrainMs: row.timegrain_ms ?? 500,
        llmSamplingEnabled: (row.llm_sampling ?? 0) === 1,
        allowedCaps,
        capPreconds,
        programSource: row.program_source ?? null,
      };
      this.ensureAgent(row.id, {
        profile,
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
    this.sql.exec(
      `INSERT INTO agents (id, timegrain_ms, llm_sampling, program_source)
       VALUES (?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET timegrain_ms = excluded.timegrain_ms, llm_sampling = excluded.llm_sampling, program_source = excluded.program_source`,
      ...[agentId, profile.timegrainMs, profile.llmSamplingEnabled ? 1 : 0, profile.programSource ?? null]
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
    ctx.profile.llmSamplingEnabled = spec.llmSamplingEnabled;
    ctx.agent.llmSamplingEnabled = spec.llmSamplingEnabled; // Sync to agent instance
    if (programSource !== undefined) ctx.profile.programSource = programSource;

    const neededCaps = new Set<string>();
    for (const def of spec.capabilityDefs) neededCaps.add(def.name);
    for (const rule of spec.rules) {
      for (const eff of rule.effects)
        this.collectCapabilities(eff.action, neededCaps);
    }
    const nextAllowed = new Set(neededCaps);
    ctx.profile.allowedCaps = nextAllowed;
    const nextPreconds = new Map<string, MentalCondition | undefined>();
    for (const def of spec.capabilityDefs) {
      if (def.precond) nextPreconds.set(def.name, def.precond);
    }
    ctx.profile.capPreconds = nextPreconds;

    ctx.agent.program = { engine: new DslEngine(spec.rules) };
    if (persist) this.saveAgent(agentId, ctx.profile);
  }

  async fetch(req: Request) {
    const url = new URL(req.url);

    // WebSocket upgrade
    if (req.headers.get("Upgrade") === "websocket") {
      const pair = new WebSocketPair();
      const [client, server] = Object.values(pair);

      this.ctx.acceptWebSocket(server);
      this.wsConnections.add(server);

      return new Response(null, {
        status: 101,
        webSocket: client,
      });
    }

    // POST /api/program/preview - preview program changes without installing
    if (req.method === "POST" && url.pathname.endsWith("/program/preview")) {
      const { agentId, text } = await req.json<any>();
      const targetId = agentId ?? "assistant";

      // Compile new program
      const pc = new ProgramCompiler(targetId);
      const newSrc = String(text ?? "");
      const newSpec = pc.compile(newSrc);

      // Get current program if agent exists
      const ctx = this.agents.get(targetId);
      const currentSource = ctx?.profile.programSource || "";
      let currentSpec: CompiledProgram | undefined;

      if (currentSource) {
        try {
          const currentPc = new ProgramCompiler(targetId);
          currentSpec = currentPc.compile(currentSource);
        } catch {
          currentSpec = undefined;
        }
      }

      // Generate diff
      const diff: any = {
        timegrain: {
          old: currentSpec?.timegrainMs ?? 500,
          new: newSpec.timegrainMs ?? 500,
        },
        rules: {
          added: [] as any[],
          removed: [] as any[],
          modified: [] as any[],
        },
        capabilities: {
          added: [] as any[],
          removed: [] as any[],
          modified: [] as any[],
        },
        initialBeliefs: {
          additions: newSpec.initialBeliefs,
        },
      };

      // Compare rules
      const currentRuleTexts =
        currentSpec?.rules.map((r, i) => ({
          index: i,
          text: JSON.stringify(r),
        })) || [];
      const newRuleTexts = newSpec.rules.map((r, i) => ({
        index: i,
        text: JSON.stringify(r),
      }));

      const currentRuleSet = new Set(currentRuleTexts.map((r) => r.text));
      const newRuleSet = new Set(newRuleTexts.map((r) => r.text));

      for (const rule of newRuleTexts) {
        if (!currentRuleSet.has(rule.text)) {
          diff.rules.added.push({
            index: rule.index,
            rule: newSpec.rules[rule.index],
          });
        }
      }

      for (const rule of currentRuleTexts) {
        if (!newRuleSet.has(rule.text)) {
          diff.rules.removed.push({
            index: rule.index,
            rule: currentSpec!.rules[rule.index],
          });
        }
      }

      // Compare capabilities
      const currentCapMap = new Map(
        (currentSpec?.capabilityDefs || []).map((c) => [c.name, c])
      );
      const newCapMap = new Map(newSpec.capabilityDefs.map((c) => [c.name, c]));

      for (const [name, def] of newCapMap) {
        if (!currentCapMap.has(name)) {
          diff.capabilities.added.push(def);
        } else {
          const oldDef = currentCapMap.get(name)!;
          const oldPrecond = JSON.stringify(oldDef.precond);
          const newPrecond = JSON.stringify(def.precond);
          if (oldPrecond !== newPrecond) {
            diff.capabilities.modified.push({
              name,
              oldPrecond: oldDef.precond,
              newPrecond: def.precond,
            });
          }
        }
      }

      for (const [name, def] of currentCapMap) {
        if (!newCapMap.has(name)) {
          diff.capabilities.removed.push(def);
        }
      }

      return Response.json({ diff, newSpec, currentSpec });
    }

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

    // GET /api/user/role - mock role for MVP (query param based)
    if (req.method === "GET" && url.pathname === "/api/user/role") {
      // For MVP: check query param, default to 'power'
      // In production: integrate with real auth system
      const role = url.searchParams.get("mock_role") || "power";
      return Response.json({ role });
    }

    // POST /api/messages - send any message type to the bus
    if (req.method === "POST" && url.pathname === "/api/messages") {
      const { src, dst, type, conversationId, content, aboutTime } = await req.json<any>();
      
      // Validate required fields
      if (!src || !dst || !type || !conversationId) {
        return new Response("Missing required fields: src, dst, type, conversationId", { status: 400 });
      }
      
      // Validate message type
      if (!["INFORM", "REQUEST", "UNREQUEST"].includes(type)) {
        return new Response("Invalid message type. Must be INFORM, REQUEST, or UNREQUEST", { status: 400 });
      }
      
      // Ensure target agent exists
      if (!this.agents.has(dst)) {
        return new Response(`Agent not found: ${dst}`, { status: 404 });
      }
      
      // Send message to bus
      const msg = this.bus.send({
        type,
        src,
        dst,
        conversationId,
        content,
        aboutTime,
      });
      
      // Tick once (update → execute)
      await this.tick();
      return Response.json({ ok: true, messageId: msg.id });
    }

    // GET /api/messages - retrieve messages for a conversation
    if (req.method === "GET" && url.pathname === "/api/messages") {
      const convo = url.searchParams.get("conversation");
      const agentFilter = url.searchParams.get("agent");
      const limitStr = url.searchParams.get("limit");
      
      if (!convo) {
        return new Response("Missing required parameter: conversation", { status: 400 });
      }
      
      let messages = this.bus.listByConversation(convo);
      
      // Optional agent filter
      if (agentFilter) {
        messages = messages.filter(m => m.src === agentFilter || m.dst === agentFilter);
      }
      
      // Optional limit
      if (limitStr) {
        const limit = parseInt(limitStr, 10);
        if (!isNaN(limit) && limit > 0) {
          messages = messages.slice(-limit);
        }
      }
      
      return Response.json({ messages });
    }

    if (req.method === "POST" && url.pathname.endsWith("/enqueue")) {
      const { conversationId, userId, text, agentId } = await req.json<any>();
      // MVP: Role enforcement placeholder - all roles can INFORM for now
      // Future: restrict based on query param mock_role or real auth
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

    // GET /api/messages/:id/commitments - get commitments caused by a specific message
    const msgCommitmentsMatch = url.pathname.match(/^\/api\/messages\/(\d+)\/commitments$/);
    if (req.method === "GET" && msgCommitmentsMatch) {
      const msgId = parseInt(msgCommitmentsMatch[1], 10);
      const rows = this.sql.exec(
        `SELECT * FROM commitments WHERE causeMsgId = ? ORDER BY dueAt ASC`,
        msgId
      ).toArray() as any[];
      
      const commitments = rows.map((r) => ({
        id: r.id,
        toAgentId: r.toAgentId,
        payload: JSON.parse(r.payloadJson),
        actionKey: r.actionKey,
        actionCancelKey: r.actionCancelKey,
        dueAt: r.dueAt,
        status: r.status,
        createdAt: r.createdAt,
        updatedAt: r.updatedAt,
        causeMsgId: r.causeMsgId ?? undefined,
        conversationId: r.conversationId ?? undefined,
      }));
      
      return Response.json({ commitments });
    }

    if (req.method === "GET" && url.pathname.endsWith("/agents")) {
      return Response.json({
        agents: [...this.agents.keys()],
      });
    }

    // POST /api/agents - create new agent
    if (req.method === "POST" && url.pathname.endsWith("/agents")) {
      const { id, programSource } = await req.json<any>();

      if (!id) {
        return new Response("Missing agent id", { status: 400 });
      }

      // Check if agent already exists
      if (this.agents.has(id)) {
        return new Response("Agent already exists", { status: 409 });
      }

      // Create agent with program if provided
      if (programSource) {
        try {
          const pc = new ProgramCompiler(id);
          const spec = pc.compile(programSource);
          this.applyProgramSpec(id, spec, true, programSource);
        } catch (err) {
          return new Response(`Failed to compile program: ${err}`, {
            status: 400,
          });
        }
      } else {
        // Create agent with default profile
        this.ensureAgent(id);
      }

      return Response.json({ ok: true, agentId: id });
    }

    // GET /api/agents/:id - individual agent details
    const agentMatch = url.pathname.match(/\/api\/agents\/([^\/]+)$/);
    if (req.method === "GET" && agentMatch) {
      const agentId = agentMatch[1];
      const ctx = this.agents.get(agentId);
      if (!ctx) {
        return new Response("Agent not found", { status: 404 });
      }

      const unreadCount = this.sql
        .exec(
          `SELECT COUNT(*) as count FROM messages WHERE dst = ? AND acked = 0`,
          agentId
        )
        .one() as { count: number };

      const pendingCommitments = ctx.commitments.pending().length;
      const nextAlarmDue = ctx.commitments.nextDueAt();

      return Response.json({
        id: agentId,
        timegrainMs: ctx.profile.timegrainMs,
        programSource: ctx.profile.programSource,
        allowedCaps: ctx.caps.allowed(),
        unreadCount: unreadCount.count,
        pendingCommitments,
        nextAlarmDue,
      });
    }

    // PUT /api/agents/:id - update agent program
    if (req.method === "PUT" && agentMatch) {
      const agentId = agentMatch[1];
      const ctx = this.agents.get(agentId);

      if (!ctx) {
        return new Response("Agent not found", { status: 404 });
      }

      const { programSource } = await req.json<any>();

      if (!programSource) {
        return new Response("Missing programSource", { status: 400 });
      }

      try {
        const pc = new ProgramCompiler(agentId);
        const spec = pc.compile(programSource);
        await this.installProgram(agentId, spec, programSource);
        return Response.json({ ok: true });
      } catch (err) {
        return new Response(`Failed to compile program: ${err}`, {
          status: 400,
        });
      }
    }

    // GET /api/agents/:id/beliefs
    const beliefsMatch = url.pathname.match(
      /\/api\/agents\/([^\/]+)\/beliefs$/
    );
    if (req.method === "GET" && beliefsMatch) {
      const agentId = beliefsMatch[1];
      const ctx = this.agents.get(agentId);
      if (!ctx) {
        return new Response("Agent not found", { status: 404 });
      }

      const current = ctx.beliefs.allCurrent();

      return Response.json({ current, assimilationLog: [] });
    }

    // GET /api/agents/:id/commitments
    const commitmentsMatch = url.pathname.match(
      /\/api\/agents\/([^\/]+)\/commitments$/
    );
    if (req.method === "GET" && commitmentsMatch) {
      const agentId = commitmentsMatch[1];
      const ctx = this.agents.get(agentId);
      if (!ctx) {
        return new Response("Agent not found", { status: 404 });
      }

      const status = url.searchParams.get("status");
      let commitments = ctx.commitments.all();

      if (status) {
        commitments = commitments.filter((c) => c.status === status);
      }

      return Response.json({ commitments });
    }

    // GET /api/agents/:id/rules
    const rulesMatch = url.pathname.match(/\/api\/agents\/([^\/]+)\/rules$/);
    if (req.method === "GET" && rulesMatch) {
      const agentId = rulesMatch[1];
      const ctx = this.agents.get(agentId);
      if (!ctx) {
        return new Response("Agent not found", { status: 404 });
      }

      // Get rules from the program/engine if available
      const rules = ctx.agent.program?.engine?.["rules"] ?? [];
      return Response.json({
        rules: rules.map((_r: any, idx: number) => ({
          index: idx,
          type: "DslCommitRule",
        })),
      });
    }

    // GET /api/agents/:id/rules/traces
    const tracesMatch = url.pathname.match(
      /\/api\/agents\/([^\/]+)\/rules\/traces$/
    );
    if (req.method === "GET" && tracesMatch) {
      const agentId = tracesMatch[1];
      const limit = parseInt(url.searchParams.get("limit") || "50", 10);

      const traces = this.sql
        .exec(
          `SELECT * FROM rule_traces WHERE agentId = ? ORDER BY tickAt DESC LIMIT ?`,
          agentId,
          limit
        )
        .toArray();

      return Response.json({ traces });
    }

    // GET /api/agents/:id/capabilities
    const capsMatch = url.pathname.match(
      /\/api\/agents\/([^\/]+)\/capabilities$/
    );
    if (req.method === "GET" && capsMatch) {
      const agentId = capsMatch[1];
      const ctx = this.agents.get(agentId);
      if (!ctx) {
        return new Response("Agent not found", { status: 404 });
      }

      const allowed = ctx.caps.allowed();
      const capabilities = allowed.map((name) => {
        const cap = ctx.caps.get(name);
        return {
          name,
          precond: cap?.precond,
        };
      });

      return Response.json({ capabilities });
    }

    // POST /api/dry-run - preview commit decision without persisting
    if (req.method === "POST" && url.pathname === "/api/dry-run") {
      // MVP: Mock role check via query param
      const role = url.searchParams.get("mock_role") || "power";
      if (role === "operator") {
        return new Response(
          "Operator role not allowed for dry-run. Power role required.",
          { status: 403 }
        );
      }

      const { agentId, action } = await req.json<any>();
      if (!agentId || !action) {
        return new Response("Missing agentId or action", { status: 400 });
      }

      const ctx = this.agents.get(agentId);
      if (!ctx) {
        return new Response("Agent not found", { status: 404 });
      }

      // Run dry-run evaluation
      const result = await this.dryRunAction(agentId, action);
      return Response.json(result);
    }

    // // GET /api/oracle/config - get current oracle configuration
    // if (req.method === "GET" && url.pathname === "/api/oracle/config") {
    //   const config = this.oracle.getConfig();
    //   return Response.json({ config });
    // }

    // // PUT /api/oracle/config - update oracle configuration
    // if (req.method === "PUT" && url.pathname === "/api/oracle/config") {
    //   const { config } = await req.json<any>();
    //   if (!config) {
    //     return new Response("Missing config", { status: 400 });
    //   }
    //   this.oracle.updateConfig(config);

    //   // Broadcast config update
    //   this.broadcast({
    //     type: "oracle_config_updated",
    //     config: this.oracle.getConfig(),
    //     timestamp: nowSec(),
    //   });

    //   return Response.json({ ok: true, config: this.oracle.getConfig() });
    // }

    // GET /api/oracle/logs - fetch oracle verdict logs
    if (req.method === "GET" && url.pathname === "/api/oracle/logs") {
      const agentId = url.searchParams.get("agent");
      const operation = url.searchParams.get("operation");
      const verdict = url.searchParams.get("verdict");
      const limit = parseInt(url.searchParams.get("limit") || "50", 10);
      const offset = parseInt(url.searchParams.get("offset") || "0", 10);

      let query = "SELECT * FROM oracle_logs WHERE 1=1";
      const params: any[] = [];

      if (agentId) {
        query += " AND agentId = ?";
        params.push(agentId);
      }
      if (operation) {
        query += " AND operation = ?";
        params.push(operation);
      }
      if (verdict) {
        query += " AND verdict = ?";
        params.push(verdict);
      }

      query += " ORDER BY timestamp DESC LIMIT ? OFFSET ?";
      params.push(limit, offset);

      const logs = this.sql.exec(query, ...params).toArray();

      return Response.json({ logs });
    }

    // GET /api/contradictions - fetch pending contradictions
    if (req.method === "GET" && url.pathname === "/api/contradictions") {
      const agentId = url.searchParams.get("agent");

      let query = "SELECT * FROM contradiction_queue WHERE status = 'pending'";
      const params: any[] = [];

      if (agentId) {
        query += " AND agentId = ?";
        params.push(agentId);
      }

      query += " ORDER BY queuedAt DESC";

      const queue = this.sql.exec(query, ...params).toArray();

      // Enrich with belief details
      const enriched = queue.map((item: any) => {
        const newBelief = this.sql
          .exec("SELECT * FROM beliefs WHERE id = ?", item.newBeliefId)
          .one();
        const conflictingBelief = this.sql
          .exec("SELECT * FROM beliefs WHERE id = ?", item.conflictingBeliefId)
          .one();

        return {
          ...item,
          newBelief,
          conflictingBelief,
        };
      });

      return Response.json({ queue: enriched });
    }

    // POST /api/contradictions/:id/resolve - resolve a contradiction
    if (
      req.method === "POST" &&
      url.pathname.match(/^\/api\/contradictions\/[^/]+\/resolve$/)
    ) {
      const id = url.pathname.split("/")[3];
      const { resolution, preview } = await req.json<any>();

      if (!resolution) {
        return new Response("Missing resolution", { status: 400 });
      }

      // Fetch contradiction
      const item = this.sql
        .exec(
          "SELECT * FROM contradiction_queue WHERE id = ? AND status = 'pending'",
          id
        )
        .one() as any;

      if (!item) {
        return new Response("Contradiction not found or already resolved", {
          status: 404,
        });
      }

      const newBelief = this.sql
        .exec("SELECT * FROM beliefs WHERE id = ?", item.newBeliefId)
        .one() as any;

      const conflictingBelief = this.sql
        .exec("SELECT * FROM beliefs WHERE id = ?", item.conflictingBeliefId)
        .one() as any;

      // Calculate belief deltas
      const deltas: any = {
        before: {
          [item.newBeliefId]: newBelief?.current ? "current" : "not current",
          [item.conflictingBeliefId]: conflictingBelief?.current
            ? "current"
            : "not current",
        },
        after: {} as any,
      };

      switch (resolution) {
        case "keep_new":
          deltas.after[item.newBeliefId] = "current";
          deltas.after[item.conflictingBeliefId] = "not current";
          break;
        case "keep_old":
          deltas.after[item.newBeliefId] = "not current";
          deltas.after[item.conflictingBeliefId] = "current";
          break;
        case "negate":
          deltas.after[item.newBeliefId] = "not current";
          deltas.after[item.conflictingBeliefId] = "not current";
          break;
        case "retract":
          deltas.after[item.newBeliefId] = "deleted";
          deltas.after[item.conflictingBeliefId] = "deleted";
          break;
        default:
          return new Response("Invalid resolution", { status: 400 });
      }

      // If preview mode, just return deltas
      if (preview) {
        return Response.json({ deltas, newBelief, conflictingBelief });
      }

      // Apply resolution
      const now = nowSec();

      switch (resolution) {
        case "keep_new":
          this.sql.exec(
            "UPDATE beliefs SET current = 0 WHERE id = ?",
            item.conflictingBeliefId
          );
          this.sql.exec(
            "UPDATE beliefs SET current = 1 WHERE id = ?",
            item.newBeliefId
          );
          break;
        case "keep_old":
          this.sql.exec(
            "UPDATE beliefs SET current = 0 WHERE id = ?",
            item.newBeliefId
          );
          this.sql.exec(
            "UPDATE beliefs SET current = 1 WHERE id = ?",
            item.conflictingBeliefId
          );
          break;
        case "negate":
          this.sql.exec(
            "UPDATE beliefs SET current = 0 WHERE id = ?",
            item.newBeliefId
          );
          this.sql.exec(
            "UPDATE beliefs SET current = 0 WHERE id = ?",
            item.conflictingBeliefId
          );
          break;
        case "retract":
          this.sql.exec("DELETE FROM beliefs WHERE id = ?", item.newBeliefId);
          this.sql.exec(
            "DELETE FROM beliefs WHERE id = ?",
            item.conflictingBeliefId
          );
          break;
      }

      // Mark contradiction as resolved
      this.sql.exec(
        "UPDATE contradiction_queue SET status = 'resolved', resolution = ?, resolvedAt = ? WHERE id = ?",
        resolution,
        now,
        id
      );

      // Broadcast update
      this.broadcast({
        type: "contradiction_resolved",
        contradictionId: id,
        resolution,
        timestamp: now,
      });

      return Response.json({ ok: true, deltas });
    }

    // GET /api/timeline - unified event stream
    if (req.method === "GET" && url.pathname === "/api/timeline") {
      const agentId = url.searchParams.get("agent");
      const from = parseInt(url.searchParams.get("from") || "0", 10);
      const to = parseInt(
        url.searchParams.get("to") || String(nowSec() + 1000),
        10
      );

      // Query messages
      let messagesQuery = `SELECT id, type, src, dst, sentAt as timestamp, 'message' as eventType, contentJson as data FROM messages WHERE sentAt >= ? AND sentAt <= ?`;
      const params: any[] = [from, to];
      if (agentId) {
        messagesQuery += ` AND (src = ? OR dst = ?)`;
        params.push(agentId, agentId);
      }

      const messages = this.sql.exec(messagesQuery, ...params).toArray();

      // Query belief events
      let beliefQuery = `SELECT id, agentId, beliefId, action, timestamp, 'belief_event' as eventType FROM belief_events WHERE timestamp >= ? AND timestamp <= ?`;
      const beliefParams: any[] = [from, to];
      if (agentId) {
        beliefQuery += ` AND agentId = ?`;
        beliefParams.push(agentId);
      }

      const beliefEvents = this.sql
        .exec(beliefQuery, ...beliefParams)
        .toArray();

      // Query commitment events
      let commitmentQuery = `SELECT id, agentId, commitmentId, fromStatus, toStatus, timestamp, 'commitment_event' as eventType FROM commitment_events WHERE timestamp >= ? AND timestamp <= ?`;
      const commitmentParams: any[] = [from, to];
      if (agentId) {
        commitmentQuery += ` AND agentId = ?`;
        commitmentParams.push(agentId);
      }

      const commitmentEvents = this.sql
        .exec(commitmentQuery, ...commitmentParams)
        .toArray();

      // Combine and sort
      const events = [...messages, ...beliefEvents, ...commitmentEvents].sort(
        (a: any, b: any) => a.timestamp - b.timestamp
      );

      return Response.json({ events });
    }

    return new Response("DO not found", { status: 404 });
  }

  private async scheduleNextAlarm() {
    const now = nowSec();
    const times: number[] = [];

    // Collect commitment due times
    for (const ctx of this.agents.values()) {
      const nextDue = ctx.commitments.nextDueAt();
      if (typeof nextDue === "number") {
        times.push(nextDue);
      }

      // Also schedule based on timegrain for periodic ticks
      // Even without commitments, agents should tick to process inbox and evaluate rules
      const deltaSec = Math.max(1, Math.ceil(ctx.profile.timegrainMs / 1000));
      const nextTick = Math.min((ctx.agent.lastTickAt ?? now) + deltaSec, now + 1);
      times.push(nextTick);
    }

    if (times.length === 0) return;
    const next = Math.min(...times);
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
    opts?: {
      profile?: AgentProfile;
      skipPersist?: boolean;
    }
  ): AgentContext {
    let ctx = this.agents.get(agentId);
    if (!ctx) {
      const profile = opts?.profile ?? this.createDefaultProfile();
      const caps = new ScopedCapabilityRegistry(this.globalCaps, profile);
      const beliefs = new BeliefStore(this.oracle, agentId, this.sql);
      const commitments = new CommitmentLedger(this.sql, agentId);
      const agent = new Agent(agentId, this.bus, beliefs, commitments, caps);
      agent.llmSamplingEnabled = profile.llmSamplingEnabled;
      ctx = {
        agent,
        beliefs,
        commitments,
        caps,
        profile,
      };
      this.agents.set(agentId, ctx);
      if (!opts?.skipPersist) this.saveAgent(agentId, profile);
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

  async webSocketMessage(ws: WebSocket, message: string | ArrayBuffer) {
    try {
      if (typeof message === "string") {
        const data = JSON.parse(message);
        // Handle client messages if needed (e.g., subscribe to specific agents)
        if (data.type === "ping") {
          ws.send(JSON.stringify({ type: "pong" }));
        }
      }
    } catch (err) {
      console.error("WebSocket message error:", err);
    }
  }

  async webSocketClose(
    ws: WebSocket,
    code: number,
    reason: string,
    wasClean: boolean
  ) {
    this.wsConnections.delete(ws);
    ws.close(code, reason);
  }

  private broadcast(event: any) {
    const message = JSON.stringify(event);
    for (const ws of this.wsConnections) {
      try {
        ws.send(message);
      } catch (err) {
        console.error("WebSocket broadcast error:", err);
        this.wsConnections.delete(ws);
      }
    }
  }

  private async tick() {
    console.log("tick");
    const now = nowSec();
    
    // Build agents directory for LLM sampling
    const agentsDirectory = new Map<string, string[]>();
    for (const [id, ctx] of this.agents.entries()) {
      agentsDirectory.set(id, ctx.caps.allowed());
    }
    
    for (const [agentId, ctx] of this.agents) {
      const inbox = this.bus.drainInbox(agentId, 512);

      // Broadcast inbox messages
      for (const msg of inbox) {
        this.broadcast({ type: "message", data: msg });
      }

      // 1. Assimilate inbox (update beliefs, cancel commitments)
      await ctx.agent.assimilateInbox(inbox);
      
      // 2. Apply DSL program rules
      await ctx.agent.applyProgram(inbox, now);
      
      // 3. LLM sampling trigger: new messages arrived
      if (inbox.length > 0 && ctx.agent.llmSamplingEnabled) {
        await ctx.agent.sampleLLM({
          now,
          timegrainSec: Math.ceil(ctx.profile.timegrainMs / 1000),
          inbox,
          agentsDirectory,
          conversationId: inbox[inbox.length - 1]?.conversationId,
          llmCaller: this.llmSampler!
        });
      }
      
      // 4. Execute due commitments (includes inner loop for DO actions)
      await this.executeDueWithSampling(ctx, now, agentsDirectory);

      // Update last tick time for timegrain-based scheduling
      ctx.agent.lastTickAt = now;
    }
    await this.scheduleNextAlarm();
  }

  /**
   * Execute due commitments with inner loop for DO actions
   */
  private async executeDueWithSampling(
    ctx: AgentContext,
    now: number,
    agentsDirectory: Map<string, string[]>
  ): Promise<void> {
    const MAX_ITERATIONS = 10;
    let iteration = 0;
    
    while (iteration < MAX_ITERATIONS) {
      const due = ctx.commitments.due(now);
      if (due.length === 0) break;
      
      let hadDoAction = false;
      
      for (const c of due) {
        let ok = true;
        try {
          // Check if this is a DO action
          const isDoAction = c.payload.kind === "DO";
          if (isDoAction) hadDoAction = true;
          
          await ctx.agent.execAction(c, now);
        } catch (err) {
          ok = false;
          console.warn(`Action execution failed for ${ctx.agent.id}:`, err);
        }
        
        // Update commitment status
        ctx.commitments.updateStatus(c.id, ok ? "executed" : "failed", now);
      }
      
      // Inner loop: if we executed DO actions and LLM sampling is enabled, re-sample
      if (hadDoAction && ctx.agent.llmSamplingEnabled) {
        await ctx.agent.sampleLLM({
          now,
          timegrainSec: Math.ceil(ctx.profile.timegrainMs / 1000),
          inbox: [], // No new messages in inner loop
          agentsDirectory,
          conversationId: due[0]?.conversationId,
          llmCaller: this.llmSampler!
        });
        iteration++;
      } else {
        break; // No DO actions or sampling disabled, exit loop
      }
    }
    
    if (iteration >= MAX_ITERATIONS) {
      console.warn(`Agent ${ctx.agent.id} hit max iterations (${MAX_ITERATIONS}) in inner loop`);
    }
  }

  private async callLLMWithConfig(text: string, config: LLMConfig): Promise<string> {
    try {
      const res = await fetch(config.url, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${config.apiKey}`,
        },
        body: JSON.stringify({
          model: config.model ?? "openai/gpt-oss-20b",
          messages: [{ role: "user", content: text }],
          temperature: 0.3,
        }),
      });
      if (!res.ok) {
        console.error(`LLM API error: ${res.status} ${res.statusText}`);
        return text; // Fallback to echo
      }
      const json = await res.json<{
        output?: string;
        choices?: { message?: { content?: string }; text?: string }[];
      }>();
      const candidate =
        json.output?.trim?.() ??
        json.choices?.[0]?.message?.content?.trim?.() ??
        json.choices?.[0]?.text?.trim?.();
      return candidate ?? text;
    } catch (err) {
      console.error('LLM call failed:', err);
      return text;
    }
  }

  private async callLLM(text: string): Promise<string> {
    if (!this.env.LLM_URL || !this.env.LLM_KEY) {
      throw new Error('LLM_URL and LLM_KEY environment variables must be set for LLM sampling');
    }
    
    try {
      const res = await fetch(this.env.LLM_URL, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${this.env.LLM_KEY}`,
        },
        body: JSON.stringify({
          model: this.env.LLM_MODEL ?? "openai/gpt-oss-20b",
          messages: [{ role: "user", content: text }],
          temperature: 0.3,
        }),
      });
      
      if (!res.ok) {
        const errorText = await res.text();
        throw new Error(`LLM API returned ${res.status}: ${errorText}`);
      }
      
      const json = await res.json<{
        output?: string;
        choices?: { message?: { content?: string }; text?: string }[];
      }>();
      
      const candidate =
        json.output?.trim?.() ??
        json.choices?.[0]?.message?.content?.trim?.() ??
        json.choices?.[0]?.text?.trim?.();
      
      if (!candidate) {
        throw new Error('LLM returned empty response');
      }
      
      return candidate;
    } catch (err) {
      console.error('LLM call failed:', err);
      throw err;
    }
  }

  private async dryRunAction(
    agentId: string,
    action: Action
  ): Promise<{
    wouldCommit: boolean;
    reason: string;
    capableResult?: "T" | "F" | "U";
    conflicts?: Commitment[];
    actionKey?: string;
  }> {
    const ctx = this.agents.get(agentId);
    if (!ctx) {
      return { wouldCommit: false, reason: "Agent not found" };
    }

    const hash = actionKey(action);

    // Check if it's a DO action - needs capability check
    if (action.kind === "DO") {
      const cap = ctx.caps.get(action.name);
      if (!cap) {
        return {
          wouldCommit: false,
          reason: `Capability '${action.name}' not found`,
          actionKey: hash,
        };
      }

      // Check precondition if exists
      if (cap.precond) {
        const result = await ctx.agent.evalMental(cap.precond);
        if (result !== "T") {
          return {
            wouldCommit: false,
            reason: `Capability precondition failed: ${result}`,
            capableResult: result,
            actionKey: hash,
          };
        }
      }
    }

    // For REFRAIN conflicts, use cancelKey instead of actionKey (time-independent)
    const cancelHash = actionCancelKey(action);
    
    // Check for REFRAIN conflicts
    if (action.kind !== "REFRAIN") {
      const existingCommitments = ctx.commitments.byCancelKey(cancelHash);
      const refrainConflicts = existingCommitments.filter(
        (c) => c.payload.kind === "REFRAIN"
      );
      if (refrainConflicts.length > 0) {
        return {
          wouldCommit: false,
          reason: "Action conflicts with existing REFRAIN commitment",
          conflicts: refrainConflicts,
          actionKey: hash,
        };
      }
    }

    // Check for action vs REFRAIN conflict
    if (action.kind === "REFRAIN") {
      const existingCommitments = ctx.commitments.byCancelKey(cancelHash);
      const actionConflicts = existingCommitments.filter(
        (c) => c.payload.kind !== "REFRAIN"
      );
      if (actionConflicts.length > 0) {
        return {
          wouldCommit: false,
          reason: "REFRAIN conflicts with existing action commitment",
          conflicts: actionConflicts,
          actionKey: hash,
        };
      }
    }

    // Check for CMT in mental conditions (would prevent if action is already committed)
    // This is implicit - just informational
    const existingCommitments = ctx.commitments.byKey(hash);
    if (existingCommitments.length > 0 && action.kind !== "REFRAIN") {
      return {
        wouldCommit: true,
        reason: "Would commit (note: action already has pending commitments)",
        conflicts: existingCommitments,
        actionKey: hash,
      };
    }

    return {
      wouldCommit: true,
      reason: "Would commit successfully",
      actionKey: hash,
    };
  }
}
