// Main library exports for Agent-0 runtime
import type { RuntimeConfig } from "./config";
import type { Agent } from "./agent";
import type { MentalCondition, RuntimeEnv } from "./types";

// Re-export types for library users
export type {
  RuntimeConfig,
  AgentConfig,
  OracleConfig,
} from "./config";
export type { Agent } from "./agent";
export type {
  Action,
  Belief,
  Commitment,
  Message,
  MentalCondition,
} from "./types";
export {
  parseSExpr,
  parseAction,
  parseAgent0Text,
  evaluateTimeExpr,
  parseMentalCondition,
  flattenSExprText,
  resolveAgentId,
  parseKvArgs,
  ProgramCompiler,
  type CompiledProgram,
  type DslCommitRuleSpec,
  type S,
  type Truth,
} from "./dsl";
import { AgencyDO } from "./agency";
import { AgentDO } from "./agent_do";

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
 * Returns Worker exports (default handler + AgencyDO + AgentDO classes) ready for deployment.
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
  class ConfiguredAgencyDO extends AgencyDO {
    constructor(ctx: DurableObjectState, env: RuntimeEnv) {
      super(ctx, env);
      this.initializeFromConfig(config);
    }
  }
  class ConfiguredAgentDO extends AgentDO {
    constructor(ctx: DurableObjectState, env: RuntimeEnv) {
      super(ctx, env);
      // pass configuration down (caps, oracle/llm)
      this.initializeFromConfig(config);
    }
  }

  return {
    handler: async (req: Request, env: RuntimeEnv) => {
      const url = new URL(req.url);
      
      // All requests must be routed via /agency/:agencyName/**
      const agencyMatch = url.pathname.match(/^\/agency\/([^/]+)(\/.*)?$/);
      if (agencyMatch) {
        const agencyName = decodeURIComponent(agencyMatch[1]);
        const remainingPath = agencyMatch[2] || '/';
        const stub = env.AGENCY.getByName(agencyName);
        // Rewrite URL to remove /agency/:agencyName prefix
        const newUrl = new URL(req.url);
        newUrl.pathname = remainingPath;
        // Create new request with modified URL, preserving method, headers, and body
        return stub.fetch(new Request(newUrl.toString(), {
          method: req.method,
          headers: req.headers,
          body: req.body,
        }));
      }
      
      // No match - return error
      return new Response(
        `Invalid route. All requests must be prefixed with /agency/:agencyName\n\nExample: /agency/default/api/agents`,
        { status: 404 }
      );
    },
    Agency: ConfiguredAgencyDO,
    Agent: ConfiguredAgentDO,
  };
}
