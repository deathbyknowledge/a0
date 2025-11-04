import type { Capability } from "./";

/**
 * Initial agent configuration for bootstrapping.
 * Agents can also be created dynamically via HTTP API.
 */
export interface AgentConfig {
  /** Unique identifier for the agent */
  id: string;
  /** Agent-0 DSL program source code */
  programSource: string;
}

/**
 * LLM configuration for agents with llm-sampling enabled.
 * Used for agent reasoning and action generation.
 */
export interface LLMConfig {
  /** LLM API endpoint URL */
  url: string;
  /** API key for authentication */
  apiKey: string;
  /** Optional model name (e.g., "gpt-4", "claude-3-opus") */
  model?: string;
}

/**
 * Oracle LLM configuration for belief operations.
 * Used for entailment checking and contradiction detection.
 * Generally should use a faster/cheaper model than agent sampling.
 */
export interface OracleConfig {
  /** LLM API endpoint URL */
  url: string;
  /** API key for authentication */
  apiKey: string;
  /** Optional model name (e.g., "gpt-3.5-turbo" for faster/cheaper operations) */
  model?: string;
}

/**
 * Runtime configuration for the Agent-0 system.
 * Provides capabilities, optional initial agents, and LLM configuration.
 */
export interface RuntimeConfig {
  /**
   * Array of capabilities that agents can use in their programs.
   * These are private actions (DO actions) available to all agents.
   */
  capabilities: Capability[];
  
  /**
   * Optional array of agents to initialize on startup.
   * Additional agents can be created dynamically via HTTP API.
   */
  agents?: AgentConfig[];
  
  /**
   * LLM configuration for agents with llm-sampling enabled.
   * Used for agent reasoning and action generation.
   * Can provide explicit config, custom sampler, or falls back to env vars.
   */
  llm?: LLMConfig;
  
  /**
   * Optional custom LLM sampler function for agent sampling.
   * If provided, this will be used instead of the default HTTP-based LLM caller.
   */
  llmSampler?: (prompt: string) => Promise<string>;
  
  /**
   * Optional separate LLM configuration for oracle operations.
   * Used for belief entailment and contradiction checking.
   * If not provided, falls back to `llm` config or env vars.
   * Recommended: Use a faster/cheaper model than agent sampling (e.g., gpt-3.5-turbo).
   */
  oracle?: OracleConfig;
}

