// src/agent_do.ts
import { DurableObject } from "cloudflare:workers";
import { Agent } from "./agent";
import { BeliefStore, CommitmentLedger } from "./stores";
import { DslEngine } from "./engine";
import { ProgramCompiler, type CompiledProgram } from "./dsl";
import { MockOracle, LLMOracle, type LlmBeliefOracle } from "./logic";
import { nowSec, actionKey, actionCancelKey } from "./utils";
import type { Action, MentalCondition, RuntimeEnv } from "./types";
import { CapabilityRegistry, type RuntimeConfig } from ".";
import { ScopedCapabilityRegistry } from "./runtime-shared";
import type { AgencyDO } from "./agency";
import { PersistedObject } from "./state";

/** Bus proxy used by Agent: posts to Agency, but provides .sql passthrough for local logs */
class BusProxy {
  constructor(
    private agency: DurableObjectStub<AgencyDO>,
    public sql: SqlStorage
  ) {}
  send(msg: any) {
    return this.agency.fetch("https://a/bus/send", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(msg),
    });
  }
  async drain(agentId: string, limit = 512) {
    const r = await this.agency.fetch("https://a/bus/drain", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ agentId, limit }),
    });
    if (!r.ok) throw new Error(`drain failed: ${r.status}`);
    const json = await r.json<any>();
    return json.messages as any[];
  }
  async directory(): Promise<Map<string, string[]>> {
    try {
      const r = await this.agency.fetch("https://a/registry/directory");
      const { directory } = await r.json<{
        directory: Iterable<[string, string[]]>;
      }>();
      return new Map<string, string[]>(directory);
    } catch {
      return new Map();
    }
  }
}

type AgentProfile = {
  id: string;
  timegrainMs: number;
  llmSamplingEnabled: boolean;
  allowedCaps: Set<string>;
  capPreconds: Map<string, MentalCondition | undefined>;
  programSource: string | null;
};

type AgentInfo = {
  agentId: string;
  lastTickAt: number;
};

export class AgentDO extends DurableObject<RuntimeEnv> {
  private info: AgentInfo;
  private sql: SqlStorage;
  private oracle: LlmBeliefOracle;
  private globalCaps: CapabilityRegistry;
  private llmSampler?: (prompt: string) => Promise<string>;
  private profile!: AgentProfile;
  private beliefs!: BeliefStore;
  private commitments!: CommitmentLedger;
  private agent!: Agent;
  private bus!: BusProxy;

  constructor(ctx: DurableObjectState, env: RuntimeEnv) {
    super(ctx, env);
    try {
      this.sql = ctx.storage.sql;

      // Minimal schema (no messages table here)
      this.sql.exec(`
        CREATE TABLE IF NOT EXISTS beliefs (
        id TEXT PRIMARY KEY, agentId TEXT NOT NULL, text TEXT NOT NULL,
        aboutTime INTEGER, assertedAt INTEGER NOT NULL, polarity TEXT,
        confidence REAL, current INTEGER NOT NULL, source TEXT
      );
      CREATE INDEX IF NOT EXISTS idx_beliefs_agent_current ON beliefs(agentId, current);

      CREATE TABLE IF NOT EXISTS commitments (
        id TEXT PRIMARY KEY, toAgentId TEXT NOT NULL, payloadJson TEXT NOT NULL,
        actionKey TEXT NOT NULL, actionCancelKey TEXT NOT NULL,
        dueAt INTEGER NOT NULL, status TEXT NOT NULL CHECK (status IN ('pending','executing','executed','canceled','failed')),
        createdAt INTEGER NOT NULL, updatedAt INTEGER NOT NULL, causeMsgId INTEGER, conversationId TEXT
      );
      CREATE INDEX IF NOT EXISTS idx_commitments_due ON commitments(status, dueAt);
      CREATE INDEX IF NOT EXISTS idx_commitments_hash ON commitments(actionKey, status);
      CREATE INDEX IF NOT EXISTS idx_commitments_cancel_hash ON commitments(actionCancelKey, status);

      CREATE TABLE IF NOT EXISTS oracle_logs (
        id TEXT PRIMARY KEY, agentId TEXT NOT NULL, operation TEXT NOT NULL,
        queryJson TEXT NOT NULL, beliefIdsJson TEXT, verdict TEXT NOT NULL, explanation TEXT, timestamp INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_oracle_logs_agent ON oracle_logs(agentId, timestamp DESC);

      CREATE TABLE IF NOT EXISTS capability_checks (
        id TEXT PRIMARY KEY, agentId TEXT NOT NULL, capabilityName TEXT NOT NULL, timestamp INTEGER NOT NULL, result TEXT NOT NULL, oracleLogId TEXT
      );

      CREATE TABLE IF NOT EXISTS agent_profile (
        id TEXT PRIMARY KEY, timegrain_ms INTEGER NOT NULL, llm_sampling INTEGER NOT NULL, program_source TEXT
      );
      CREATE TABLE IF NOT EXISTS agent_capabilities (
        capability_name TEXT PRIMARY KEY, precond_json TEXT
      );
    `);

      // Oracle defaults (can be overwritten in initializeFromConfig())
      this.oracle =
        env.LLM_URL && env.LLM_KEY
          ? new LLMOracle({
              LLM_URL: env.LLM_URL,
              LLM_KEY: env.LLM_KEY,
              LLM_MODEL: env.LLM_MODEL,
            })
          : new MockOracle();

      // Global capabilities registry is built from config in initializeFromConfig()
      this.globalCaps = new CapabilityRegistry();

      // Agency stub for bus
      this.bus = new BusProxy(this.env.AGENCY.getByName("default"), this.sql);

      this.info = PersistedObject(this.ctx.storage.kv, { prefix: "internal_" });
    } catch (err) {
      console.error(`[AgentDO.constructor] Error initializing AgentDO:`, err);
      throw err;
    }
  }

  /** Called by factory to install configuration & capabilities */
  protected initializeFromConfig(config: RuntimeConfig) {
    try {
      for (const cap of config.capabilities) this.globalCaps.register(cap);

      if (config.oracle)
        this.oracle = new LLMOracle({
          LLM_URL: config.oracle.url,
          LLM_KEY: config.oracle.apiKey,
          LLM_MODEL: config.oracle.model,
        });
      else if (config.llm)
        this.oracle = new LLMOracle({
          LLM_URL: config.llm.url,
          LLM_KEY: config.llm.apiKey,
          LLM_MODEL: config.llm.model,
        });

      if (config.llmSampler) this.llmSampler = config.llmSampler;
      else if (config.llm) {
        this.llmSampler = async (prompt) => {
          const r = await fetch(config.llm!.url, {
            method: "POST",
            headers: {
              "content-type": "application/json",
              authorization: `Bearer ${config.llm!.apiKey}`,
            },
            body: JSON.stringify({
              model: config.llm!.model ?? "openai/gpt-oss-20b",
              messages: [{ role: "user", content: prompt }],
              temperature: 0.3,
            }),
          });
          const j = await r.json<any>();
          return (
            j.output?.trim?.() ??
            j.choices?.[0]?.message?.content?.trim?.() ??
            j.choices?.[0]?.text?.trim?.() ??
            ""
          );
        };
      } else if (this.env.LLM_URL && this.env.LLM_KEY) {
        this.llmSampler = async (prompt) => {
          const r = await fetch(this.env.LLM_URL, {
            method: "POST",
            headers: {
              "content-type": "application/json",
              authorization: `Bearer ${this.env.LLM_KEY}`,
            },
            body: JSON.stringify({
              model: this.env.LLM_MODEL ?? "openai/gpt-oss-20b",
              messages: [{ role: "user", content: prompt }],
              temperature: 0.3,
            }),
          });
          const j = await r.json<any>();
          return (
            j.output?.trim?.() ??
            j.choices?.[0]?.message?.content?.trim?.() ??
            j.choices?.[0]?.text?.trim?.() ??
            ""
          );
        };
      }
    } catch (err) {
      console.error(
        `[AgentDO.initializeFromConfig] Error initializing config:`,
        err
      );
      throw err;
    }
  }

  private ensureProfile(id: string) {
    try {
      let r = this.sql
        .exec(`SELECT * FROM agent_profile WHERE id = ?`, id)
        .toArray()[0] as any;
      if (!r) {
        this.sql.exec(
          `INSERT INTO agent_profile(id, timegrain_ms, llm_sampling, program_source) VALUES (?, 500, 0, NULL)`,
          id
        );
        r = this.sql
          .exec(`SELECT * FROM agent_profile WHERE id = ?`, id)
          .toArray()[0] as any;
      }
      const capsRows = this.sql
        .exec(`SELECT capability_name, precond_json FROM agent_capabilities`)
        .toArray() as any[];
      this.profile = {
        id,
        timegrainMs: Number(r.timegrain_ms ?? 500),
        llmSamplingEnabled: (r.llm_sampling ?? 0) === 1,
        programSource: r.program_source ?? null,
        allowedCaps: new Set<string>(capsRows.map((x) => x.capability_name)),
        capPreconds: new Map<string, MentalCondition | undefined>(
          capsRows.map((x) => [
            x.capability_name,
            x.precond_json ? JSON.parse(x.precond_json) : undefined,
          ])
        ),
      };
      const caps = new ScopedCapabilityRegistry(this.globalCaps, this.profile);
      this.beliefs = new BeliefStore(this.oracle, id, this.sql);
      this.commitments = new CommitmentLedger(this.sql, id);
      this.agent = new Agent(
        id,
        this.bus,
        this.beliefs,
        this.commitments,
        caps
      );
      this.agent.llmSamplingEnabled = this.profile.llmSamplingEnabled;
      
      // If there's a persisted program, load it
      if (this.profile.programSource) {
        try {
          const pc = new ProgramCompiler(id);
          const spec = pc.compile(this.profile.programSource);
          this.agent.program = { engine: new DslEngine(spec.rules) };
        } catch (err) {
          console.error(
            `[AgentDO.ensureProfile] Error loading persisted program for agent ${id}:`,
            err
          );
        }
      }
    } catch (err) {
      console.error(
        `[AgentDO.ensureProfile] Error ensuring profile for agent ${id}:`,
        err
      );
      throw err;
    }
  }

  private applyProgramSpec(
    spec: CompiledProgram,
    persist = true,
    programSource?: string
  ) {
    try {
      // Update profile
      this.profile.timegrainMs = spec.timegrainMs ?? this.profile.timegrainMs;
      this.profile.llmSamplingEnabled = spec.llmSamplingEnabled;
      this.agent.llmSamplingEnabled = spec.llmSamplingEnabled;
      if (programSource !== undefined)
        this.profile.programSource = programSource;

      // Capabilities
      const needed = new Set<string>();
      for (const d of spec.capabilityDefs) needed.add(d.name);
      for (const r of spec.rules)
        for (const eff of r.effects) {
          const walk = (a: Action) => {
            if (a.kind === "DO") needed.add(a.name);
            else if (
              a.kind === "REQUEST" ||
              a.kind === "UNREQUEST" ||
              a.kind === "IF" ||
              a.kind === "REFRAIN"
            )
              walk(a.action);
          };
          walk(eff.action);
        }

      this.profile.allowedCaps = new Set(needed);
      this.profile.capPreconds = new Map();
      for (const d of spec.capabilityDefs)
        if (d.precond) this.profile.capPreconds.set(d.name, d.precond);

      // Persist profile + caps
      if (persist) {
        if (spec.initialBeliefs?.length) {
          const now = nowSec();
          for (const beliefText of spec.initialBeliefs) {
            const exists = this.sql
              .exec(
                `SELECT 1 FROM beliefs WHERE agentId = ? AND current = 1 AND text = ? LIMIT 1`,
                this.profile.id,
                beliefText
              )
              .toArray()[0];
            if (!exists) {
              this.sql.exec(
                `INSERT INTO beliefs (id, agentId, text, assertedAt, current, source)
         VALUES (?, ?, ?, ?, 1, 'initial')`,
                crypto.randomUUID(),
                this.profile.id,
                beliefText,
                now
              );
            }
          }
        }

        this.sql.exec(
          `INSERT OR REPLACE INTO agent_profile(id, timegrain_ms, llm_sampling, program_source) VALUES (?,?,?,?)`,
          this.profile.id,
          this.profile.timegrainMs,
          this.profile.llmSamplingEnabled ? 1 : 0,
          this.profile.programSource ?? null
        );
        this.sql.exec(`DELETE FROM agent_capabilities`);
        for (const name of this.profile.allowedCaps) {
          const pre = this.profile.capPreconds.get(name);
          this.sql.exec(
            `INSERT INTO agent_capabilities(capability_name, precond_json) VALUES (?, ?)`,
            name,
            pre ? JSON.stringify(pre) : null
          );
        }
      }

      // Update engine
      this.agent.program = { engine: new DslEngine(spec.rules) };

      // Publish directory to Agency (best‑effort)
      const caps = [...this.profile.allowedCaps];
      this.bus.sql = this.sql; // ensure logging path
      this.env.AGENCY.get(this.env.AGENCY.idFromName("default"))
        .fetch("https://a/registry/setCaps", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            agentId: this.profile.id,
            capabilities: caps,
          }),
        })
        .catch((err) => {
          console.error(
            `[AgentDO.applyProgramSpec] Error publishing directory:`,
            err
          );
        });
    } catch (err) {
      console.error(
        `[AgentDO.applyProgramSpec] Error applying program spec for agent ${this.profile?.id}:`,
        err
      );
      throw err;
    }
  }

  private async tick() {
    try {
      console.log("[AgentDO.tick] Ticking agent", this.profile.id, nowSec());
      const now = nowSec();
      // Directory for LLM prompt
      const dir = await this.bus.directory();
      if (!dir.size) dir.set(this.profile.id, [...this.profile.allowedCaps]);

      // Drain inbox from Agency
      const inbox = await this.bus.drain(this.profile.id, 512);

      // Assimilate → rules → optional sampling
      await this.agent.assimilateInbox(inbox as any);
      await this.agent.applyProgram(inbox as any, now);
      if (
        inbox.length > 0 &&
        this.agent.llmSamplingEnabled &&
        this.llmSampler
      ) {
        await this.agent.sampleLLM({
          now,
          timegrainSec: Math.ceil(this.profile.timegrainMs / 1000),
          inbox: inbox as any,
          agentsDirectory: dir,
          conversationId: (inbox as any[])[inbox.length - 1]?.conversationId,
          llmCaller: this.llmSampler!,
        });
      }

      // Execute due (with inner sampling loop as today)
      await this.executeDueWithSampling(now, dir);

      // Update last tick time for scheduling
      this.info.lastTickAt = now;
      await this.scheduleNextAlarm();
    } catch (err) {
      console.error(
        `[AgentDO.tick] Error during tick for agent ${this.profile?.id}:`,
        err
      );
      throw err;
    }
  }

  private async executeDueWithSampling(
    now: number,
    dir: Map<string, string[]>
  ) {
    const MAX_ITER = 10;
    let it = 0;
    while (it < MAX_ITER) {
      const due = this.commitments.due(now);
      if (due.length === 0) break;
      for (const c of due)
        this.commitments.updateStatus(c.id, "executing" as any, now);

      let hadDo = false;
      for (const c of due) {
        let ok = true;
        try {
          hadDo ||= c.payload.kind === "DO";
          await this.agent.execAction(c as any, now);
        } catch (err) {
          console.error(
            `[AgentDO.executeDueWithSampling] Error executing commitment ${c.id}:`,
            err
          );
          ok = false;
        }
        this.commitments.updateStatus(c.id, ok ? "executed" : "failed", now);
      }

      if (hadDo && this.agent.llmSamplingEnabled && this.llmSampler) {
        await this.agent.sampleLLM({
          now,
          timegrainSec: Math.ceil(this.profile.timegrainMs / 1000),
          inbox: [],
          agentsDirectory: dir,
          conversationId: due[0]?.conversationId,
          llmCaller: this.llmSampler!,
        });
        it++;
      } else break;
    }
  }

  private async scheduleNextAlarm() {
    const now = nowSec();
    const times: number[] = [];
    const nextDue = this.commitments.nextDueAt();
    if (typeof nextDue === "number") times.push(nextDue);
    const deltaSec = Math.max(1, Math.ceil(this.profile.timegrainMs / 1000));
    // Schedule for next timegrain, but if we're behind, schedule from now
    const nextTick = (this.info.lastTickAt ?? now) + deltaSec;
    times.push(nextTick > now ? nextTick : now + deltaSec);
    await this.ctx.storage.setAlarm(Math.min(...times) * 1000);
  }

  async alarm() {
    try {
      // Ensure agent is initialized before ticking
      if (!this.agent && this.info.agentId) {
        this.ensureProfile(this.info.agentId);
      }
      await this.tick();
    } catch (err) {
      console.error(
        `[AgentDO.alarm] Error in alarm handler for agent ${this.profile?.id}:`,
        err
      );
      throw err;
    }
  }

  async fetch(req: Request) {
    const url = new URL(req.url);

    // Internal lifecycle
    if (url.pathname === "/internal/init" && req.method === "POST") {
      try {
        const { id, programSource } = await req.json<any>();
        this.info.agentId = id;
        this.ensureProfile(id);
        if (programSource) {
          const pc = new ProgramCompiler(id);
          const spec = pc.compile(String(programSource));
          this.applyProgramSpec(spec, true, String(programSource));
        }
        await this.scheduleNextAlarm();
        return Response.json({ ok: true });
      } catch (err) {
        console.error(`[AgentDO.fetch] Error in /internal/init:`, err);
        return new Response(`Internal error: ${err}`, { status: 500 });
      }
    }

    if (!this.info.agentId)
      return new Response("Internal error: agent not init", { status: 500 });

    const agentId = this.info.agentId;
    console.log(`[AgentDO.fetch] Agent ID: ${agentId}`);
    // Only ensure profile if agent not already initialized
    if (!this.agent) {
      this.ensureProfile(this.info.agentId);
    }
    if (url.pathname === "/internal/wake" && req.method === "POST") {
      try {
        await this.tick();
        return Response.json({ ok: true });
      } catch (err) {
        console.error(`[AgentDO.fetch] Error in /internal/wake:`, err);
        return new Response(`Internal error: ${err}`, { status: 500 });
      }
    }

    // Info for UI panel aggregate
    if (url.pathname === "/info" && req.method === "GET") {
      try {
        const pending = this.commitments.pending().length;
        const nextAlarmDue = this.commitments.nextDueAt();
        return Response.json({
          id: this.profile.id,
          timegrainMs: this.profile.timegrainMs,
          programSource: this.profile.programSource,
          allowedCaps: [...this.profile.allowedCaps],
          pendingCommitments: pending,
          nextAlarmDue,
        });
      } catch (err) {
        console.error(`[AgentDO.fetch] Error in /info:`, err);
        return new Response(`Internal error: ${err}`, { status: 500 });
      }
    }

    // Program preview/install
    if (url.pathname === "/program/preview" && req.method === "POST") {
      try {
        const { text } = await req.json<any>();
        const pc = new ProgramCompiler(this.profile.id);
        const newSpec = pc.compile(String(text ?? ""));
        const currentSrc = this.profile.programSource ?? "";
        let currentSpec: CompiledProgram | undefined;
        if (currentSrc) {
          try {
            currentSpec = new ProgramCompiler(this.profile.id).compile(
              currentSrc
            );
          } catch {}
        }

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
          initialBeliefs: { additions: newSpec.initialBeliefs },
        };

        const curRules =
          currentSpec?.rules.map((r, i) => ({ i, t: JSON.stringify(r) })) ?? [];
        const newRules = newSpec.rules.map((r, i) => ({
          i,
          t: JSON.stringify(r),
        }));
        const curSet = new Set(curRules.map((x) => x.t));
        const newSet = new Set(newRules.map((x) => x.t));
        for (const r of newRules)
          if (!curSet.has(r.t))
            diff.rules.added.push({ index: r.i, rule: newSpec.rules[r.i] });
        for (const r of curRules)
          if (!newSet.has(r.t))
            diff.rules.removed.push({
              index: r.i,
              rule: currentSpec!.rules[r.i],
            });

        const curCaps = new Map(
          (currentSpec?.capabilityDefs ?? []).map((c) => [c.name, c])
        );
        const nxtCaps = new Map(newSpec.capabilityDefs.map((c) => [c.name, c]));
        for (const [name, def] of nxtCaps) {
          if (!curCaps.has(name)) diff.capabilities.added.push(def);
          else {
            const a = JSON.stringify(curCaps.get(name)!.precond);
            const b = JSON.stringify(def.precond);
            if (a !== b)
              diff.capabilities.modified.push({
                name,
                oldPrecond: curCaps.get(name)!.precond,
                newPrecond: def.precond,
              });
          }
        }
        for (const [name, def] of curCaps)
          if (!nxtCaps.has(name)) diff.capabilities.removed.push(def);

        return Response.json({ diff, newSpec, currentSpec });
      } catch (err) {
        console.error(`[AgentDO.fetch] Error in /program/preview:`, err);
        return new Response(`Internal error: ${err}`, { status: 500 });
      }
    }
    if (url.pathname === "/program" && req.method === "POST") {
      try {
        const { text } = await req.json<any>();
        const pc = new ProgramCompiler(this.profile.id);
        const spec = pc.compile(String(text ?? ""));
        this.applyProgramSpec(spec, true, String(text ?? ""));
        await this.scheduleNextAlarm();
        return Response.json({ ok: true });
      } catch (err) {
        console.error(`[AgentDO.fetch] Error in /program POST:`, err);
        return new Response(`Internal error: ${err}`, { status: 500 });
      }
    }

    // Agent‑scoped API forwarded by Agency
    if (url.pathname === "/beliefs" && req.method === "GET") {
      try {
        return Response.json({ current: this.beliefs.allCurrent() });
      } catch (err) {
        console.error(`[AgentDO.fetch] Error in /beliefs:`, err);
        return new Response(`Internal error: ${err}`, { status: 500 });
      }
    }
    // Commitments with optional status filter
    // Supports both /commitments?status=X and /commitments/:status
    const commitmentsMatch = url.pathname.match(/^\/commitments(?:\/([^/]+))?$/);
    if (commitmentsMatch && req.method === "GET") {
      try {
        const statusFromPath = commitmentsMatch[1] ? decodeURIComponent(commitmentsMatch[1]) : null;
        const statusFromQuery = url.searchParams.get("status");
        const status = statusFromPath || statusFromQuery;
        let xs = this.commitments.all();
        if (status) xs = xs.filter((c) => c.status === status);
        return Response.json({ commitments: xs });
      } catch (err) {
        console.error(`[AgentDO.fetch] Error in /commitments:`, err);
        return new Response(`Internal error: ${err}`, { status: 500 });
      }
    }
    if (url.pathname === "/rules" && req.method === "GET") {
      try {
        const rules = this.agent.program?.engine?.["rules"] ?? [];
        return Response.json({
          rules: rules.map((_r: any, index: number) => ({
            index,
            type: "DslCommitRule",
          })),
        });
      } catch (err) {
        console.error(`[AgentDO.fetch] Error in /rules:`, err);
        return new Response(`Internal error: ${err}`, { status: 500 });
      }
    }
    if (url.pathname === "/capabilities" && req.method === "GET") {
      try {
        const capabilities = [...this.profile.allowedCaps].map((name) => {
          const precond = this.profile.capPreconds.get(name);
          return { name, precond };
        });
        return Response.json({ capabilities });
      } catch (err) {
        console.error(`[AgentDO.fetch] Error in /capabilities:`, err);
        return new Response(`Internal error: ${err}`, { status: 500 });
      }
    }

    if (url.pathname === "/dry-run" && req.method === "POST") {
      try {
        const { action } = await req.json<any>();
        const hash = actionKey(action);
        if (action.kind === "DO") {
          const cap = this.agent.caps.get(action.name);
          if (!cap)
            return Response.json({
              wouldCommit: false,
              reason: `Capability '${action.name}' not found`,
              actionKey: hash,
            });
          if (cap.precond) {
            const res = await this.agent.evalMental(cap.precond);
            if (res !== "T")
              return Response.json({
                wouldCommit: false,
                reason: `Capability precondition failed: ${res}`,
                capableResult: res,
                actionKey: hash,
              });
          }
        }
        const cancelHash = actionCancelKey(action);
        const conflicts = this.commitments.byCancelKey(cancelHash);
        if (
          action.kind !== "REFRAIN" &&
          conflicts.some((c) => c.payload.kind === "REFRAIN")
        ) {
          return Response.json({
            wouldCommit: false,
            reason: "Action conflicts with existing REFRAIN commitment",
            conflicts,
            actionKey: hash,
          });
        }
        if (
          action.kind === "REFRAIN" &&
          conflicts.some((c) => c.payload.kind !== "REFRAIN")
        ) {
          return Response.json({
            wouldCommit: false,
            reason: "REFRAIN conflicts with existing action commitment",
            conflicts,
            actionKey: hash,
          });
        }
        const duplicates = this.commitments.byKey(hash);
        if (duplicates.length && action.kind !== "REFRAIN") {
          return Response.json({
            wouldCommit: true,
            reason:
              "Would commit (note: action already has pending commitments)",
            conflicts: duplicates,
            actionKey: hash,
          });
        }
        return Response.json({
          wouldCommit: true,
          reason: "Would commit successfully",
          actionKey: hash,
        });
      } catch (err) {
        console.error(`[AgentDO.fetch] Error in /dry-run:`, err);
        return new Response(`Internal error: ${err}`, { status: 500 });
      }
    }

    return new Response("AgentDO: not found", { status: 404 });
  }
}
