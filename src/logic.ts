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
    const partialMatches = workingSet.filter(
      (b) =>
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
      (a.aboutTime == null ||
        b.aboutTime == null ||
        a.aboutTime === b.aboutTime)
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
      explanation:
        "No contradiction detected (mock oracle - simple heuristics)",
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

export class LLMOracle implements LlmBeliefOracle {
  constructor(private env: { LLM_URL?: string; LLM_KEY?: string, LLM_MODEL?: string }) {}

  private async llm(prompt: string): Promise<string> {
    if (!this.env.LLM_URL || !this.env.LLM_KEY) return "U";
    const res = await fetch(this.env.LLM_URL, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${this.env.LLM_KEY}`,
      },
      body: JSON.stringify({
        model: this.env.LLM_MODEL ?? "openai/gpt-oss-20b",
        messages: [{ role: "user", content: prompt }],
        temperature: 0,
      }),
    });
    if (!res.ok) return "U";
    const json = await res.json<{
      output?: string;
      choices?: { message?: { content?: string }; text?: string }[];
    }>();
    return (
      json.output?.trim?.() ??
      json.choices?.[0]?.message?.content?.trim?.() ??
      json.choices?.[0]?.text?.trim?.() ??
      "U"
    );
  }

  async entailedBy(
    query: { text: string; aboutTime?: number },
    workingSet: Belief[]
  ): Promise<OracleVerdict> {
    const q = query.text.trim();
    // 1) fast exact match (with optional aboutTime)
    const exact = workingSet.find(
      (b) =>
        b.current &&
        b.text.toLocaleLowerCase() === q.toLocaleLowerCase() &&
        (query.aboutTime == null || b.aboutTime === query.aboutTime)
    );

    if (exact) {
      return {
        verdict: "T",
        usedBeliefIds: [exact.id],
        score: 1.0,
        explanation: "Exact text match",
      };
    }

    // 2) cheap lexical overlap
    const hits = workingSet.filter((b) =>
      b.text.toLowerCase().includes(q.toLowerCase())
    );
    if (hits.length > 0) {
      return {
        verdict: "U",
        usedBeliefIds: hits.slice(0, 3).map((b) => b.id),
        score: 0.5,
        explanation: "Lexical overlap but not exact",
      };
    }
    // 3) ask LLM over a compact context
    const ctx = workingSet
      .slice(-12) // last N beliefs; adjust
      .map((b) => `- ${b.text}${b.aboutTime ? ` @t=${b.aboutTime}` : ""}`)
      .join("\n");
    const prompt = [
      "Decide if the claim is entailed by the beliefs.",
      "Return exactly one of: T, F, or U.",
      query.aboutTime != null
        ? `Only consider beliefs with aboutTime == ${query.aboutTime}.`
        : "Ignore time unless relevant.",
      "",
      "Beliefs:",
      ctx || "(none)",
      "",
      `Claim: ${q}`,
      "Answer:",
    ].join("\n");
    const out = (await this.llm(prompt)).trim().toUpperCase().slice(0, 1);
    const verdict = out === "T" || out === "F" ? (out as Truth) : "U";
    return { verdict, score: verdict === "U" ? 0.0 : 0.7 };
  }

  async contradicts(a: Belief, b: Belief): Promise<OracleVerdict> {
    // Guard: if times are both set and differ, likely not contradictory.
    if (
      a.aboutTime != null &&
      b.aboutTime != null &&
      a.aboutTime !== b.aboutTime
    ) {
      return { verdict: "F", usedBeliefIds: [a.id, b.id], score: 0.2 };
    }
    // Lightweight negation heuristic first
    const neg = ["not ", "no ", "never ", "isn't", "aren't", "cannot", "can't"];
    const p = (s: string) => s.toLowerCase();
    const aNeg = neg.some((x) => p(a.text).includes(x));
    const bNeg = neg.some((x) => p(b.text).includes(x));
    if (aNeg !== bNeg && overlap(p(a.text), p(b.text)) > 3) {
      return { verdict: "T", usedBeliefIds: [a.id, b.id], score: 0.6 };
    }
    // Ask the model
    const prompt = [
      "Are the two statements logically contradictory?",
      "Answer with exactly T (contradict), F (not contradictory), or U (unknown).",
      `A: ${a.text}`,
      `B: ${b.text}`,
      "Answer:",
    ].join("\n");
    const out = (await this.llm(prompt)).trim().toUpperCase().slice(0, 1);
    const verdict = out === "T" || out === "F" ? (out as Truth) : "U";
    return {
      verdict,
      usedBeliefIds: [a.id, b.id],
      score: verdict === "T" ? 0.7 : 0.3,
    };

    function overlap(x: string, y: string) {
      const xs = new Set(x.split(/\W+/).filter((w) => w.length > 3));
      return y.split(/\W+/).filter((w) => xs.has(w)).length;
    }
  }
}

// Minimal three-valued logic
const kNOT = (x: Truth): Truth => (x === "T" ? "F" : x === "F" ? "T" : "U");
const kAND = (a: Truth, b: Truth): Truth =>
  a === "F" || b === "F" ? "F" : a === "T" && b === "T" ? "T" : "U";
const kOR = (a: Truth, b: Truth): Truth =>
  a === "T" || b === "T" ? "T" : a === "F" && b === "F" ? "F" : "U";
