/* =========================
 * Stores
 * ========================= */

import type { LlmBeliefOracle } from "./logic";
import type {
  Belief,
  InformContent,
  Message,
  Truth,
  Commitment
} from "./types";
import { nowSec } from "./utils";

export class BeliefStore {
  private beliefs: Belief[] = [];
  constructor(private oracle: LlmBeliefOracle) {}

  async addGullibleFromInform(msg: Message): Promise<Belief> {
    if (msg.type !== "INFORM") throw new Error("not INFORM");
    const c = msg.content as InformContent;
    const b: Belief = {
      id: crypto.randomUUID(),
      text: c.factText,
      aboutTime: c.factAboutTime,
      assertedAt: msg.sentAt,
      polarity: c.polarity ?? "pos",
      confidence: 1,
      current: true,
      source: `msg:${msg.id}`
    };
    // TODO: For demo we skip contradiction checks. Plug oracle.contradicts here.
    this.beliefs.push(b);
    return b;
  }

  // B(query) with LLM — currently unimplemented so rules below avoid B(…)
  async B(_queryText: string, _aboutTime?: number): Promise<Truth> {
    throw new Error(
      "BeliefStore.B is unimplemented (plug your oracle + RAG here)."
    );
  }

  allCurrent(): Belief[] {
    return this.beliefs.filter((b) => b.current);
  }
}

export class CommitmentLedger {
  private list: Commitment[] = [];
  all(): Commitment[] {
    return this.list.slice();
  }
  pending(): Commitment[] {
    return this.list.filter((c) => c.status === "pending");
  }
  byHash(hash: string): Commitment[] {
    return this.list.filter(
      (c) => c.actionHash === hash && c.status === "pending"
    );
  }

  add(c: Commitment): void {
    const isRefrain = c.payload.kind === "REFRAIN";
    const conflicts = this.byHash(c.actionHash).filter((x) => x.id !== c.id);
    if (isRefrain && conflicts.some((x) => x.payload.kind !== "REFRAIN")) {
      throw new Error("conflict: REFRAIN vs existing action");
    }
    if (!isRefrain && conflicts.some((x) => x.payload.kind === "REFRAIN")) {
      throw new Error("conflict: action vs existing REFRAIN");
    }
    this.list.push(c);
  }

  cancelByHash(hash: string): number {
    let n = 0;
    for (const c of this.list) {
      if (c.actionHash === hash && c.status === "pending") {
        c.status = "canceled";
        c.updatedAt = nowSec();
        n++;
      }
    }
    return n;
  }

  due(now: number): Commitment[] {
    return this.list.filter(c => c.status === "pending" && c.dueAt <= now);
  }
}
