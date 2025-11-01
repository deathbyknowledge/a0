// src/index.ts
// Minimal AOP-ish runtime in a Cloudflare Worker + Durable Object.
// It exposes:
//   POST /api/chat   { conversationId, userId, text, workspace }  -> enqueues a user message
//   GET  /api/chat?conversation=ID&workspace=ID                   -> returns chat projection (messages)
//
// Routing: workspace parameter determines which RuntimeDO instance (shared agent space)
// conversationId is just a field on messages for threading/grouping within a workspace.
//
// This keeps Shoham's loop (update → execute) and speech acts. See paper: Fig. 1 (p. 69) 
// for the loop; §6.1–6.2 for speech acts and execution semantics.

import type { Agent } from "./agent";
import type { MentalCondition } from "./types";

export interface Env {
  RUNTIME: DurableObjectNamespace;
  LLM_URL?: string;
  LLM_KEY?: string;
}

/* =========================
 * Capabilities
 * ========================= */

export type ExecFn = (agent: Agent, args?: any) => Promise<void>;

export interface Capability {
  name: string;
  precond?: MentalCondition; // optional guard
  exec: ExecFn;
  meta?: Record<string, any>;
}

export class CapabilityRegistry {
  private caps = new Map<string, Capability>();
  register(cap: Capability) {
    this.caps.set(cap.name, cap);
  }
  get(name: string): Capability | undefined {
    return this.caps.get(name);
  }
  all(): Capability[] {
    return [...this.caps.values()];
  }
}
/* =========================
 * Runtime DO (interpreter + chat bus)
 * ========================= */

export default {
  async fetch(req: Request, env: Env) {
    const url = new URL(req.url);

    // POST /api/chat { conversationId, userId, text, workspace }
    if (req.method === "POST" && url.pathname === "/api/chat") {
      const { conversationId, userId, text, agentId, workspace } = await req.json<any>();
      const workspaceId = workspace ?? "default";
      const id = env.RUNTIME.idFromName(workspaceId);
      const stub = env.RUNTIME.get(id);
      const res = await stub.fetch("http://do/enqueue", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ conversationId, userId, text, agentId })
      });
      return res;
    }

    // GET /api/chat?conversation=ID&workspace=ID
    if (req.method === "GET" && url.pathname === "/api/chat") {
      const conversationId = url.searchParams.get("conversation") ?? "default";
      const workspaceId = url.searchParams.get("workspace") ?? "default";
      const id = env.RUNTIME.idFromName(workspaceId);
      const stub = env.RUNTIME.get(id);
      return stub.fetch(
        `http://do/messages?conversation=${encodeURIComponent(conversationId)}`
      );
    }

    // WebSocket upgrade for real-time connections
    if (req.headers.get("Upgrade") === "websocket") {
      const workspaceId = url.searchParams.get("workspace") ?? "default";
      const id = env.RUNTIME.idFromName(workspaceId);
      const stub = env.RUNTIME.get(id);
      // Forward the WebSocket upgrade request to the DO
      return stub.fetch(req);
    }

    // Catch-all for /api/* routes - forward to RuntimeDO with workspace routing
    if (url.pathname.startsWith("/api/")) {
      // Get workspaceId from query param, or for POST/PUT check body, or default
      let workspaceId = url.searchParams.get("workspace");
      
      if (!workspaceId && (req.method === "POST" || req.method === "PUT")) {
        // For POST/PUT requests, try to get workspace from body
        const clonedReq = req.clone();
        try {
          const body = await clonedReq.json<{workspace: string}>();
          workspaceId = body.workspace;
        } catch {
          // If body parsing fails, just use default
        }
      }
      
      workspaceId = workspaceId ?? "default";
      const id = env.RUNTIME.idFromName(workspaceId);
      const stub = env.RUNTIME.get(id);
      
      // Forward the request with the original URL preserved
      // The DO will handle detailed routing (agents/:id, agents/:id/beliefs, etc.)
      return stub.fetch(req);
    }

    return new Response("Not found", { status: 404 });
  }
};

export { RuntimeDO } from "./runtime";
