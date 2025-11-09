// src/runtime-shared.ts
import type { Agent } from "./agent";
import type { AgentProfile, MentalCondition, Message } from "./types";

/**
 * Context provided to capabilities during execution
 */
export interface TickContext {
  /** Messages received in this tick (before assimilation) */
  inbox: Message[];
  /** Current timestamp (epoch seconds) */
  now: number;
  /** Active conversation ID for this execution */
  conversationId?: string;
}

export type ExecFn<
  T extends Record<string, unknown> = Record<string, unknown>,
> = (agent: Agent, args?: T, context?: TickContext) => Promise<void>;

export interface Capability<
  T extends Record<string, unknown> = Record<string, unknown>,
> {
  name: string;
  precond?: MentalCondition;
  exec: ExecFn<T>;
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

export class ScopedCapabilityRegistry {
  constructor(
    private global: CapabilityRegistry,
    private profile: AgentProfile
  ) {}

  get(name: string) {
    if (!this.profile.allowedCaps.includes(name)) return undefined;
    const cap = this.global.get(name);
    if (!cap) return undefined;
    const precond = this.profile.capPreconds[name];
    if (precond !== undefined) return { ...cap, precond };
    return cap;
  }

  allow(name: string) {
    // Mutation-safe: reassign to trigger PersistedObject persistence
    if (!this.profile.allowedCaps.includes(name)) {
      this.profile.allowedCaps = [...this.profile.allowedCaps, name];
    }
  }

  setPrecond(name: string, cond?: MentalCondition) {
    // Direct mutation works since capPreconds is a nested PersistedObject
    if (cond) {
      this.profile.capPreconds[name] = cond;
    } else {
      delete this.profile.capPreconds[name];
    }
  }

  allowed(): string[] {
    return this.profile.allowedCaps;
  }
}
