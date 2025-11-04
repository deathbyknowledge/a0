// Main library exports for Agent-0 runtime
import { DurableObject } from "cloudflare:workers";
import { RuntimeDO } from "./runtime";
import type { RuntimeConfig } from "./config";
import type { Agent } from "./agent";
import type { MentalCondition } from "./types";

// Re-export types for library users
export type { RuntimeConfig, AgentConfig, LLMConfig, OracleConfig } from "./config";
export type { Agent } from "./agent";
export type { Action, Belief, Commitment, Message, MentalCondition } from "./types";

/* =========================
 * Capabilities Registry
 * ========================= */

export type ExecFn = (agent: Agent, args?: any) => Promise<void>;

export interface Capability {
  name: string;
  precond?: MentalCondition;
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

/**
 * Create an Agent-0 runtime with the given configuration.
 * Returns Worker exports (default handler + RuntimeDO class) ready for deployment.
 * 
 * @example
 * ```typescript
 * import { createRuntime } from 'a0';
 * 
 * export default createRuntime({
 *   capabilities: [
 *     {
 *       name: 'sendEmail',
 *       exec: async (agent, args) => {
 *         // Send email implementation
 *       }
 *     }
 *   ],
 *   agents: [
 *     {
 *       id: 'assistant',
 *       programSource: `
 *         (llm-sampling := true)
 *         (capabilities := (sendEmail TRUE))
 *         (commit (?who INFORM ?text) TRUE
 *           (myself (DO now sendEmail :to ?who :text ?text)))
 *       `
 *     }
 *   ],
 *   llm: {
 *     url: 'https://api.openai.com/v1/chat/completions',
 *     apiKey: 'your-api-key',
 *     model: 'gpt-4'
 *   }
 * });
 * ```
 */
export function createRuntime(config: RuntimeConfig) {
  // Validate config
  if (!config.capabilities || !Array.isArray(config.capabilities)) {
    throw new Error('RuntimeConfig.capabilities must be an array');
  }
  
  // Create DO class with config baked in via factory pattern
  class ConfiguredRuntimeDO extends RuntimeDO {
    constructor(ctx: DurableObjectState, env: Env) {
      super(ctx, env);
      
      // Always initialize with config
      // DO constructor is called once per DO instance, so this runs once per instance
      this.initializeFromConfig(config);
    }
  }
  
  // Return Worker exports
  return {
    handler: async (request: Request, env: Env, ctx: ExecutionContext) => {
        // Get DO instance - use 'default' as the namespace
        const id = env.RUNTIME.idFromName('default');
        const stub = env.RUNTIME.get(id);
        return stub.fetch(request);
      
    },
    Runtime: ConfiguredRuntimeDO
  };
}
