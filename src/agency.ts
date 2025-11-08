// src/agency.ts
import { DurableObject } from "cloudflare:workers";
import type { Message, RuntimeEnv } from "./types";
import { nowSec } from "./utils";
import type { RuntimeConfig } from "./config";

/** Central Bus with messages only */
class Bus {
  constructor(private sql: SqlStorage) {
    try {
      this.sql.exec(`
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
    `);
    } catch (err) {
      console.error(`[Bus.constructor] Error initializing Bus schema:`, err);
      throw err;
    }
  }

  send(msg: Omit<Message, "id" | "sentAt">): Message {
    try {
      const sentAt = nowSec();
      const r = this.sql.exec(
        `INSERT INTO messages (conversation,type,src,dst,aboutTime,sentAt,contentJson,acked)
         VALUES (?,?,?,?,?,?,?,0) RETURNING id`,
        msg.conversationId,
        msg.type,
        msg.src,
        msg.dst,
        msg.aboutTime ?? null,
        sentAt,
        JSON.stringify(msg.content)
      );
      const id = Number(r.one().id);
      return { ...msg, id, sentAt };
    } catch (err) {
      console.error(
        `[Bus.send] Error sending message from ${msg.src} to ${msg.dst}:`,
        err
      );
      throw err;
    }
  }

  drainInbox(agentId: string, limit = 256): Message[] {
    try {
      const rows = this.sql
        .exec(
          `
        WITH picked AS (
          SELECT id FROM messages
          WHERE dst = ? AND acked = 0
          ORDER BY id ASC LIMIT ?
        )
        UPDATE messages SET acked = 1
        WHERE id IN (SELECT id FROM picked)
        RETURNING *`,
          agentId,
          limit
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
    } catch (err) {
      console.error(
        `[Bus.drainInbox] Error draining inbox for agent ${agentId}:`,
        err
      );
      throw err;
    }
  }

  listByConversation(conversation: string): Message[] {
    try {
      const rows = this.sql
        .exec(
          `SELECT * FROM messages WHERE conversation = ? ORDER BY id ASC`,
          conversation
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
    } catch (err) {
      console.error(
        `[Bus.listByConversation] Error listing conversation ${conversation}:`,
        err
      );
      throw err;
    }
  }

  unreadFor(agentId: string): number {
    try {
      const row = this.sql
        .exec(
          `SELECT COUNT(*) AS c FROM messages WHERE dst = ? AND acked = 0`,
          agentId
        )
        .one();
      return Number(row?.c ?? 0);
    } catch (err) {
      console.error(
        `[Bus.unreadFor] Error getting unread count for agent ${agentId}:`,
        err
      );
      throw err;
    }
  }
}

export class AgencyDO extends DurableObject<RuntimeEnv> {
  private runtimeConfig?: RuntimeConfig;
  private hasAttemptedBoot = false;
  private sql: SqlStorage;
  private bus: Bus;
  private ws = new Set<WebSocket>();

  constructor(ctx: DurableObjectState, env: RuntimeEnv) {
    super(ctx, env);
    try {
      this.sql = ctx.storage.sql;
      this.bus = new Bus(this.sql);
      // simple registry + capability directory
      this.sql.exec(`
        CREATE TABLE IF NOT EXISTS agents_registry (
          id TEXT PRIMARY KEY,
          durable_name TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS agents_directory (
          agent_id TEXT NOT NULL,
          capability_name TEXT NOT NULL,
          PRIMARY KEY(agent_id, capability_name)
        );
      `);
    } catch (err) {
      console.error(`[AgencyDO.constructor] Error initializing AgencyDO:`, err);
      throw err;
    }
  }

  // called by the factory subclass
  protected initializeFromConfig(config: RuntimeConfig) {
    this.runtimeConfig = config;
  }

  private async bootFromConfigOnce() {
    if (this.hasAttemptedBoot) return;
    this.hasAttemptedBoot = true;

    const cfg = this.runtimeConfig;
    if (!cfg?.agents?.length) return;

    for (const a of cfg.agents) {
      // 1) ensure registry row (idempotent)
      this.sql.exec(
        `INSERT OR IGNORE INTO agents_registry(id, durable_name) VALUES (?, ?)`,
        a.id,
        a.id
      );
      // 2) create/init AgentDO with its program (safe to call repeatedly)
      const stub = this.agentStub(a.id);
      await stub.fetch("https://a/internal/init", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ id: a.id, programSource: a.programSource }),
      });
    }
  }

  private agentStub(id: string) {
    return this.env.AGENTS.getByName(id);
  }

  private broadcast(event: any) {
    const s = JSON.stringify(event);
    for (const ws of this.ws) {
      try {
        ws.send(s);
      } catch {
        this.ws.delete(ws);
      }
    }
  }

  async fetch(req: Request) {
    const url = new URL(req.url);

    await this.bootFromConfigOnce();

    // WS
    if (req.headers.get("Upgrade") === "websocket") {
      const pair = new WebSocketPair();
      const [client, server] = Object.values(pair);
      this.ctx.acceptWebSocket(server);
      this.ws.add(server);
      return new Response(null, { status: 101, webSocket: client });
    }

    // ---- Bus internals (AgentDOs call these)
    if (url.pathname === "/bus/drain" && req.method === "POST") {
      try {
        const { agentId, limit } = await req.json<any>();
        if (!agentId) return new Response("agentId required", { status: 400 });
        const out = this.bus.drainInbox(agentId, limit ?? 512);
        return Response.json({ messages: out });
      } catch (err) {
        console.error(`[AgencyDO.fetch] Error in /bus/drain:`, err);
        return new Response(`Internal error: ${err}`, { status: 500 });
      }
    }
    if (url.pathname === "/bus/send" && req.method === "POST") {
      try {
        const msg = await req.json<any>();
        const saved = this.bus.send(msg);
        // broadcast to UI
        this.broadcast({ type: "message", data: saved });
        // Agent will process message on next scheduled tick
        return Response.json({ ok: true, messageId: saved.id });
      } catch (err) {
        console.error(`[AgencyDO.fetch] Error in /bus/send:`, err);
        return new Response(`Internal error: ${err}`, { status: 500 });
      }
    }

    // ---- Registry helpers (for directory shown to LLM sampler)
    if (url.pathname === "/registry/setCaps" && req.method === "POST") {
      try {
        const { agentId, capabilities } = await req.json<any>();
        if (!agentId) return new Response("agentId required", { status: 400 });
        this.sql.exec(
          `DELETE FROM agents_directory WHERE agent_id = ?`,
          agentId
        );
        for (const name of (capabilities as string[]) ?? []) {
          this.sql.exec(
            `INSERT INTO agents_directory(agent_id, capability_name) VALUES (?, ?)`,
            agentId,
            name
          );
        }
        return Response.json({ ok: true });
      } catch (err) {
        console.error(`[AgencyDO.fetch] Error in /registry/setCaps:`, err);
        return new Response(`Internal error: ${err}`, { status: 500 });
      }
    }
    if (url.pathname === "/registry/directory" && req.method === "GET") {
      try {
        const rows = this.sql
          .exec(
            `SELECT agent_id, capability_name FROM agents_directory ORDER BY agent_id`
          )
          .toArray() as any[];
        const dir = new Map<string, string[]>();
        for (const r of rows) {
          if (!dir.has(r.agent_id)) dir.set(r.agent_id, []);
          dir.get(r.agent_id)!.push(r.capability_name);
        }
        return Response.json({ directory: [...dir.entries()] });
      } catch (err) {
        console.error(`[AgencyDO.fetch] Error in /registry/directory:`, err);
        return new Response(`Internal error: ${err}`, { status: 500 });
      }
    }

    // ---- Public API: Conversations endpoint with path parameters
    // Match: /api/conversations/:conversationId/messages
    const conversationMatch = url.pathname.match(
      /^\/api\/conversations\/([^\/]+)\/messages$/
    );
    if (conversationMatch) {
      const conversationId = decodeURIComponent(conversationMatch[1]);

      if (req.method === "POST") {
        try {
          const body = await req.json<any>();
          // Merge conversationId from path with body
          const messageData = { ...body, conversationId };
          // validate
          for (const k of ["src", "dst", "type"]) {
            if (!messageData[k])
              return new Response(`Missing ${k}`, { status: 400 });
          }
          const saved = this.bus.send(messageData);
          // broadcast to UI
          this.broadcast({ type: "message", data: saved });
          // Agent will process message on next scheduled tick
          return Response.json({ ok: true, messageId: saved.id });
        } catch (err) {
          console.error(
            `[AgencyDO.fetch] Error in POST /api/conversations/${conversationId}/messages:`,
            err
          );
          return new Response(`Internal error: ${err}`, { status: 500 });
        }
      }

      if (req.method === "GET") {
        try {
          const agentFilter = url.searchParams.get("agent");
          const limitStr = url.searchParams.get("limit");
          let list = this.bus.listByConversation(conversationId);
          if (agentFilter)
            list = list.filter(
              (m) => m.src === agentFilter || m.dst === agentFilter
            );
          if (limitStr) {
            const n = parseInt(limitStr, 10);
            if (n > 0) list = list.slice(-n);
          }
          return Response.json({ messages: list });
        } catch (err) {
          console.error(
            `[AgencyDO.fetch] Error in GET /api/conversations/${conversationId}/messages:`,
            err
          );
          return new Response(`Internal error: ${err}`, { status: 500 });
        }
      }
    }

    if (url.pathname === "/api/agents" && req.method === "GET") {
      try {
        const rows = this.sql
          .exec(`SELECT id FROM agents_registry ORDER BY id`)
          .toArray() as any[];
        return Response.json({ agents: rows.map((r) => r.id) });
      } catch (err) {
        console.error(`[AgencyDO.fetch] Error in /api/agents GET:`, err);
        return new Response(`Internal error: ${err}`, { status: 500 });
      }
    }
    if (url.pathname === "/api/agents" && req.method === "POST") {
      try {
        const { id, programSource } = await req.json<any>();
        if (!id) return new Response("id required", { status: 400 });
        this.sql.exec(
          `INSERT OR IGNORE INTO agents_registry(id, durable_name) VALUES (?, ?)`,
          id,
          id
        );
        // ensure agent exists + optional program
        await this.agentStub(id).fetch("https://a/internal/init", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ id, programSource }),
        });
        return Response.json({ ok: true, agentId: id });
      } catch (err) {
        console.error(`[AgencyDO.fetch] Error in /api/agents POST:`, err);
        return new Response(`Internal error: ${err}`, { status: 500 });
      }
    }

    // /api/agents/:id (+ subresources)
    const m = url.pathname.match(/^\/api\/agents\/([^/]+)(?:\/(.*))?$/);
    if (m) {
      const id = decodeURIComponent(m[1]);
      const rest = m[2] ?? "";

      if (req.method === "GET" && rest === "") {
        try {
          // info requires combining Agency unread count + AgentDO info
          const unread = this.bus.unreadFor(id);
          const r = await this.agentStub(id).fetch("https://a/info");
          if (!r.ok) return new Response(await r.text(), { status: r.status });
          const info = await r.json<any>();
          return Response.json({ ...info, unreadCount: unread });
        } catch (err) {
          console.error(
            `[AgencyDO.fetch] Error in /api/agents/${id} GET:`,
            err
          );
          return new Response(`Internal error: ${err}`, { status: 500 });
        }
      }

      // Forward simple GETs to agent
      if (
        req.method === "GET" &&
        ["beliefs", "commitments", "rules", "capabilities"].includes(rest)
      ) {
        try {
          const prox = await this.agentStub(id).fetch(
            `https://a/${rest}${url.search}`,
            { method: "GET" }
          );
          return new Response(await prox.text(), {
            status: prox.status,
            headers: prox.headers,
          });
        } catch (err) {
          console.error(
            `[AgencyDO.fetch] Error forwarding GET /${rest} to agent ${id}:`,
            err
          );
          return new Response(`Internal error: ${err}`, { status: 500 });
        }
      }

      // PUT program to agent
      if (req.method === "PUT" && rest === "") {
        try {
          const prox = await this.agentStub(id).fetch("https://a/program", {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: await req.text(),
          });
          return new Response(await prox.text(), {
            status: prox.status,
            headers: prox.headers,
          });
        } catch (err) {
          console.error(
            `[AgencyDO.fetch] Error forwarding PUT /program to agent ${id}:`,
            err
          );
          return new Response(`Internal error: ${err}`, { status: 500 });
        }
      }
    }

    if (url.pathname === "/api/program/preview" && req.method === "POST") {
      try {
        const { agentId, text } = await req.json<any>();
        const r = await this.agentStub(agentId).fetch(
          "https://a/program/preview",
          {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ text }),
          }
        );
        return new Response(await r.text(), {
          status: r.status,
          headers: r.headers,
        });
      } catch (err) {
        console.error(`[AgencyDO.fetch] Error in /api/program/preview:`, err);
        return new Response(`Internal error: ${err}`, { status: 500 });
      }
    }
    if (url.pathname === "/api/program" && req.method === "POST") {
      try {
        const { agentId, text } = await req.json<any>();
        const r = await this.agentStub(agentId).fetch("https://a/program", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ text }),
        });
        return new Response(await r.text(), {
          status: r.status,
          headers: r.headers,
        });
      } catch (err) {
        console.error(`[AgencyDO.fetch] Error in /api/program POST:`, err);
        return new Response(`Internal error: ${err}`, { status: 500 });
      }
    }

    if (url.pathname === "/api/dry-run" && req.method === "POST") {
      try {
        const { agentId } = await req.json<any>();
        const r = await this.agentStub(agentId).fetch("https://a/dry-run", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: await req.text(),
        });
        return new Response(await r.text(), {
          status: r.status,
          headers: r.headers,
        });
      } catch (err) {
        console.error(`[AgencyDO.fetch] Error in /api/dry-run:`, err);
        return new Response(`Internal error: ${err}`, { status: 500 });
      }
    }

    return new Response("AgencyDO: not found", { status: 404 });
  }
}
