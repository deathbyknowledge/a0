/* =========================
 * Stores
 * ========================= */

import type { LlmBeliefOracle } from "./logic";
import type {
  Belief,
  InformContent,
  Message,
  Truth,
  Commitment,
} from "./types";
import { nowSec } from "./utils";

export class BeliefStore {
  private beliefs: Belief[] = [];
  constructor(
    private oracle: LlmBeliefOracle,
    private sql?: SqlStorage
  ) {}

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
      source: `msg:${msg.id}`,
    };
    // TODO: For demo we skip contradiction checks. Plug oracle.contradicts here.
    if (this.sql) {
      this.sql.exec(
        `INSERT INTO beliefs (id, text, aboutTime, assertedAt, polarity, confidence, current, source)
         VALUES (?, ?, ?, ?, ?, ?, 1, ?)`,
        ...[
          b.id,
          b.text,
          b.aboutTime ?? null,
          b.assertedAt,
          b.polarity ?? null,
          b.confidence ?? null,
          b.source ?? null,
        ]
      );
    } else {
      this.beliefs.push(b);
    }
    return b;
  }

  // B(query) with LLM — currently unimplemented so rules below avoid B(…)
  async B(queryText: string, aboutTime?: number): Promise<Truth> {
    if (this.sql) {
      const args: any[] = [`%${queryText.toLowerCase()}%`];
      const timeClause = aboutTime != null ? " AND aboutTime = ?" : "";
      if (aboutTime != null) args.push(aboutTime);
      const row = this.sql
        .exec(
          `SELECT 1 FROM beliefs WHERE current = 1
         AND LOWER(text) LIKE ?${timeClause} LIMIT 1`,
          ...args
        )
        .one();
      return row ? "T" : "U";
    }
    const hit = this.allCurrent().some(
      (b) =>
        b.text.toLowerCase().includes(queryText.toLowerCase()) &&
        (aboutTime == null || b.aboutTime === aboutTime)
    );
    return hit ? "T" : "U";
  }

  allCurrent(): Belief[] {
    if (this.sql) {
      const rows = this.sql
        .exec(`SELECT * FROM beliefs WHERE current = 1 ORDER BY assertedAt ASC`)
        .toArray() as any[];
      return rows.map((r) => ({
        id: r.id,
        text: r.text,
        aboutTime: r.aboutTime ?? undefined,
        assertedAt: r.assertedAt,
        polarity: r.polarity ?? undefined,
        confidence: r.confidence ?? undefined,
        current: Boolean(r.current),
        source: r.source ?? undefined,
      }));
    }
    return this.beliefs.filter((b) => b.current);
  }
}

export class CommitmentLedger {
  private list: Commitment[] = [];
  constructor(private sql?: SqlStorage) {}

  all(): Commitment[] {
    if (this.sql) return this.fetchAll();
    return this.list.slice();
  }

  pending(): Commitment[] {
    if (this.sql) return this.fetchWhere(`status = 'pending'`);
    return this.list.filter((c) => c.status === "pending");
  }

  byHash(hash: string): Commitment[] {
    if (this.sql)
      return this.fetchWhere(`actionHash = ? AND status = 'pending'`, [hash]);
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
    if (this.sql) {
      this.sql.exec(
        `INSERT INTO commitments (id, toAgentId, payloadJson, actionHash, dueAt, status, createdAt, updatedAt)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        ...[
          c.id,
          c.toAgentId,
          JSON.stringify(c.payload),
          c.actionHash,
          c.dueAt,
          c.status,
          c.createdAt,
          c.updatedAt,
        ]
      );
    } else {
      this.list.push(c);
    }
  }

  cancelByHash(hash: string): number {
    if (this.sql) {
      const rows = this.sql
        .exec(
          `UPDATE commitments SET status = 'canceled', updatedAt = ?
           WHERE actionHash = ? AND status = 'pending' RETURNING id`,
          ...[nowSec(), hash]
        )
        .toArray();
      return rows.length;
    }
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

  updateStatus(id: string, status: Commitment["status"], now: number): void {
    if (this.sql) {
      this.sql.exec(
        `UPDATE commitments SET status = ?, updatedAt = ? WHERE id = ?`,
        ...[status, now, id]
      );
    } else {
      const c = this.list.find((x) => x.id === id);
      if (c) {
        c.status = status;
        c.updatedAt = now;
      }
    }
  }

  due(now: number): Commitment[] {
    if (this.sql)
      return this.fetchWhere(`status = 'pending' AND dueAt <= ?`, [now]);
    return this.list.filter((c) => c.status === "pending" && c.dueAt <= now);
  }

  nextDueAt(): number | undefined {
    if (this.sql) {
      const row = this.sql
        .exec<{
          d: number;
        }>(`SELECT MIN(dueAt) AS d FROM commitments WHERE status = 'pending'`)
        .one();
      return row?.d;
    }
    const pending = this.list.filter((c) => c.status === "pending");
    return pending.length
      ? Math.min(...pending.map((c) => c.dueAt))
      : undefined;
  }

  private fetchAll(): Commitment[] {
    return this.rowsToCommitments(
      this.sql!.exec(
        `SELECT * FROM commitments ORDER BY createdAt ASC`
      ).toArray()
    );
  }
  private fetchWhere(where: string, args: any[] = []): Commitment[] {
    return this.rowsToCommitments(
      this.sql!.exec(
        `SELECT * FROM commitments WHERE ${where} ORDER BY dueAt ASC`,
        ...args
      ).toArray()
    );
  }
  private rowsToCommitments(rows: any[]): Commitment[] {
    return (rows as any[]).map((r) => ({
      id: r.id,
      toAgentId: r.toAgentId,
      payload: JSON.parse(r.payloadJson),
      actionHash: r.actionHash,
      dueAt: r.dueAt,
      status: r.status,
      createdAt: r.createdAt,
      updatedAt: r.updatedAt,
      causeMsgId: r.causeMsgId ?? undefined,
    }));
  }
}
