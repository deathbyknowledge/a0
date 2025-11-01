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

export interface MockOracleConfig {
  entailmentThreshold?: number;
  contradictionThreshold?: number;
  defaultVerdict?: Truth;
}

export class MockOracle implements LlmBeliefOracle {
  private config: Required<MockOracleConfig>;

  constructor(config: MockOracleConfig = {}) {
    this.config = {
      entailmentThreshold: config.entailmentThreshold ?? 0.7,
      contradictionThreshold: config.contradictionThreshold ?? 0.8,
      defaultVerdict: config.defaultVerdict ?? "U",
    };
  }

  async entailedBy(
    query: { text: string; aboutTime?: number },
    workingSet: Belief[]
  ): Promise<OracleVerdict> {
    // Mock implementation: return Unknown with explanation
    // In real implementation, this would call LLM
    
    // For demo purposes: if query text exactly matches any belief, return T
    const exactMatch = workingSet.find(
      (b) =>
        b.text.toLowerCase() === query.text.toLowerCase() &&
        (query.aboutTime == null || b.aboutTime === query.aboutTime)
    );
    
    if (exactMatch) {
      return {
        verdict: "T",
        usedBeliefIds: [exactMatch.id],
        explanation: `Exact match found in beliefs: "${exactMatch.text}"`,
        score: 1.0,
      };
    }

    // Check for partial matches (simple substring match)
    const partialMatches = workingSet.filter((b) =>
      b.text.toLowerCase().includes(query.text.toLowerCase()) ||
      query.text.toLowerCase().includes(b.text.toLowerCase())
    );

    if (partialMatches.length > 0) {
      // Return U with explanation about partial matches
      return {
        verdict: "U",
        usedBeliefIds: partialMatches.slice(0, 3).map((b) => b.id),
        explanation: `Partial matches found but not conclusive: ${partialMatches
          .slice(0, 2)
          .map((b) => `"${b.text}"`)
          .join(", ")}`,
        score: 0.5,
      };
    }

    // No matches at all
    return {
      verdict: this.config.defaultVerdict,
      usedBeliefIds: [],
      explanation: `No relevant beliefs found for query: "${query.text}"`,
      score: 0.0,
    };
  }

  async contradicts(a: Belief, b: Belief): Promise<OracleVerdict> {
    // Mock implementation: return F (no contradictions) by default
    // In real implementation, this would use LLM to detect semantic contradictions
    
    // Simple heuristic: check for negation words
    const negationWords = ["not", "no", "never", "false"];
    const aHasNegation = negationWords.some((w) =>
      a.text.toLowerCase().includes(w)
    );
    const bHasNegation = negationWords.some((w) =>
      b.text.toLowerCase().includes(w)
    );

    // Check if same topic but one has negation
    const aWords = a.text.toLowerCase().split(/\s+/);
    const bWords = b.text.toLowerCase().split(/\s+/);
    const overlap = aWords.filter((w) => bWords.includes(w) && w.length > 3);

    if (
      overlap.length > 1 &&
      aHasNegation !== bHasNegation &&
      (a.aboutTime == null || b.aboutTime == null || a.aboutTime === b.aboutTime)
    ) {
      return {
        verdict: "T",
        usedBeliefIds: [a.id, b.id],
        explanation: `Potential contradiction detected: "${a.text}" vs "${b.text}"`,
        score: 0.6,
      };
    }

    // No contradiction detected
    return {
      verdict: "F",
      usedBeliefIds: [a.id, b.id],
      explanation: "No contradiction detected (mock oracle - simple heuristics)",
      score: 0.1,
    };
  }

  updateConfig(config: Partial<MockOracleConfig>): void {
    this.config = { ...this.config, ...config };
  }

  getConfig(): MockOracleConfig {
    return { ...this.config };
  }
}

// Minimal three-valued logic
const kNOT = (x: Truth): Truth => (x === "T" ? "F" : x === "F" ? "T" : "U");
const kAND = (a: Truth, b: Truth): Truth =>
  a === "F" || b === "F" ? "F" : a === "T" && b === "T" ? "T" : "U";
const kOR = (a: Truth, b: Truth): Truth =>
  a === "T" || b === "T" ? "T" : a === "F" && b === "F" ? "F" : "U";
