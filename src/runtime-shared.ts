// src/runtime-shared.ts
import type { MentalCondition } from "./types";
import { CapabilityRegistry } from ".";

interface AgentProfile {
  timegrainMs: number;
  llmSamplingEnabled: boolean;
  allowedCaps: string[];
  capPreconds: Record<string, MentalCondition | undefined>;
  programSource: string | null;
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
