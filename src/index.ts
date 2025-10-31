// src/index.ts
// Minimal AOP-ish runtime in a Cloudflare Worker + Durable Object.
// It exposes:
//   POST /api/chat   { conversationId, userId, text }  -> enqueues a user message
//   GET  /api/chat?conversation=ID                     -> returns chat projection (messages)
//
// This keeps Shoham’s loop (update → execute) and speech acts. The “program” (rules)
// is the SimpleInformRule below. See paper: Fig. 1 (p. 69) for the loop; §6.1–6.2 for
// speech acts and execution semantics.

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

    // POST /api/chat { conversationId, userId, text }
    if (req.method === "POST" && url.pathname === "/api/chat") {
      const { conversationId, userId, text } = await req.json<any>();
      const id = env.RUNTIME.idFromName(conversationId);
      const stub = env.RUNTIME.get(id);
      const res = await stub.fetch("http://do/enqueue", {
        method: "POST",
        body: JSON.stringify({ conversationId, userId, text })
      });
      return res;
    }

    // GET /api/chat?conversation=ID
    if (req.method === "GET" && url.pathname === "/api/chat") {
      const conversationId = url.searchParams.get("conversation") ?? "default";
      const id = env.RUNTIME.idFromName(conversationId);
      const stub = env.RUNTIME.get(id);
      return stub.fetch(
        `http://do/messages?conversation=${encodeURIComponent(conversationId)}`
      );
    }

    if (req.method === "POST" && url.pathname === "/api/program") {
      const { text } = await req.json<any>();
      const id = env.RUNTIME.idFromName("default");
      const stub = env.RUNTIME.get(id);
      return stub.fetch("http://do/program", { method: "POST", body: text });
    }

    return new Response("Not found", { status: 404 });
  }
};

export { RuntimeDO } from "./runtime";