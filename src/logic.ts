import type { Truth, Belief } from "./types";

/* =========================
 * LLM Belief Oracle
 * ========================= */

export interface OracleVerdict {
  verdict: Truth; // 'T' | 'F' | 'U'
  usedBeliefIds?: string[];
  explanation?: string;
  score?: number;
}

export interface LlmBeliefOracle {
  entailedBy(
    query: { text: string; aboutTime?: number },
    workingSet: Belief[]
  ): Promise<OracleVerdict>;
  equal?(a: Belief, b: Belief): Promise<OracleVerdict>;
  contradicts(a: Belief, b: Belief): Promise<OracleVerdict>;
}

export class UnimplementedOracle implements LlmBeliefOracle {
  async entailedBy(): Promise<OracleVerdict> {
    return { verdict: "U" };
  }

  async contradicts(): Promise<OracleVerdict> {
    return { verdict: "U" };
  }
}

// Minimal three-valued logic
const kNOT = (x: Truth): Truth => (x === "T" ? "F" : x === "F" ? "T" : "U");
const kAND = (a: Truth, b: Truth): Truth =>
  a === "F" || b === "F" ? "F" : a === "T" && b === "T" ? "T" : "U";
const kOR = (a: Truth, b: Truth): Truth =>
  a === "T" || b === "T" ? "T" : a === "F" && b === "F" ? "F" : "U";
