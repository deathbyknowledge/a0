// src/runtime-shared.ts
import type { MentalCondition } from "./types";
import { CapabilityRegistry } from ".";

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
    if (precond !== undefined) return { ...cap, precond };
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
