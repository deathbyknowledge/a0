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
  RefrainAction,
} from "./types";
import { nowSec, actionCancelKey } from "./utils";
import { createLogger } from "./logger";

const logger = createLogger("Stores");

export class BeliefStore {
  private beliefs: Belief[] = [];
  constructor(
    private oracle: LlmBeliefOracle,
    private agentId: string,
    private sql?: SqlStorage
  ) {}

  async addGullibleFromInform(msg: Message): Promise<Belief> {
    if (msg.type !== "INFORM") throw new Error("not INFORM");
    const c = msg.content as InformContent;
    const belief: Belief = {
      id: crypto.randomUUID(),
      text: c.factText,
      aboutTime: c.factAboutTime,
      assertedAt: msg.sentAt,
      polarity: c.polarity ?? "pos",
      confidence: 1,
      current: true,
      source: `msg:${msg.id}`,
      agentId: this.agentId,
    };

    const current = this.allCurrent();
    for (const existing of current) {
      const verdict = await this.oracle.contradicts(belief, existing);

      // Log oracle verdict
      if (this.sql) {
        this.sql.exec(
          `INSERT INTO oracle_logs (id, agentId, operation, queryJson, beliefIdsJson, verdict, explanation, timestamp)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
          crypto.randomUUID(),
          this.agentId,
          "contradicts",
          JSON.stringify({ newBelief: belief, existingBelief: existing }),
          JSON.stringify([belief.id, existing.id]),
          verdict.verdict,
          verdict.explanation ?? null,
          nowSec()
        );
      }

      if (verdict.verdict === "T") {
        this.markBeliefAsNotCurrent(existing.id);
      }
    }

    if (this.sql) {
      this.sql.exec(
        `INSERT INTO beliefs (id, agentId, text, aboutTime, assertedAt, polarity, confidence, current, source)
         VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?)`,
        ...[
          belief.id,
          this.agentId,
          belief.text,
          belief.aboutTime ?? null,
          belief.assertedAt,
          belief.polarity ?? null,
          belief.confidence ?? null,
          belief.source ?? null,
        ]
      );
    } else {
      this.beliefs.push(belief);
    }
    return belief;
  }

  async B(queryText: string, aboutTime?: number): Promise<Truth> {
    const workingSet = this.allCurrent();
    const verdict = await this.oracle.entailedBy(
      { text: queryText, aboutTime },
      workingSet
    );

    // Log oracle verdict
    if (this.sql) {
      const usedBeliefIds = verdict.usedBeliefIds ?? [];
      this.sql.exec(
        `INSERT INTO oracle_logs (id, agentId, operation, queryJson, beliefIdsJson, verdict, explanation, timestamp)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        crypto.randomUUID(),
        this.agentId,
        "entailedBy",
        JSON.stringify({ text: queryText, aboutTime }),
        JSON.stringify(usedBeliefIds),
        verdict.verdict,
        verdict.explanation ?? null,
        nowSec()
      );
    }

    if (verdict.verdict === "T" || verdict.verdict === "F") {
      return verdict.verdict;
    }
    return this.fallbackTruth(queryText, aboutTime);
  }

  private fallbackTruth(queryText: string, aboutTime?: number): Truth {
    if (this.sql) {
      const args: any[] = [this.agentId, `%${queryText.toLowerCase()}%`];
      const timeClause = aboutTime != null ? " AND aboutTime = ?" : "";
      if (aboutTime != null) args.push(aboutTime);
      const row = this.sql
        .exec(
          `SELECT 1 FROM beliefs WHERE agentId = ? AND current = 1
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
        .exec(
          `SELECT * FROM beliefs WHERE agentId = ? AND current = 1 ORDER BY assertedAt ASC`,
          this.agentId
        )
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
        agentId: r.agentId,
      }));
    }
    return this.beliefs.filter((b) => b.current);
  }

  private markBeliefAsNotCurrent(id: string): void {
    if (this.sql) {
      this.sql.exec(
        `UPDATE beliefs SET current = 0 WHERE id = ? AND agentId = ?`,
        ...[id, this.agentId]
      );
    } else {
      const target = this.beliefs.find((x) => x.id === id);
      if (target) target.current = false;
    }
  }
}

export class CommitmentLedger {
  private list: Commitment[] = [];
  constructor(
    private sql?: SqlStorage,
    private scopeAgentId?: string
  ) {}

  all(): Commitment[] {
    if (this.sql) return this.fetchWhere("");
    return this.list.filter((c) => this.matchesScope(c));
  }

  pending(): Commitment[] {
    if (this.sql) return this.fetchWhere(`status = 'pending'`);
    return this.list.filter(
      (c) => this.matchesScope(c) && c.status === "pending"
    );
  }

  byKey(hash: string): Commitment[] {
    if (this.sql)
      return this.fetchWhere(`status = 'pending' AND actionKey = ?`, [hash]);
    return this.list.filter(
      (c) =>
        this.matchesScope(c) && c.actionKey === hash && c.status === "pending"
    );
  }

  byCancelKey(hash: string): Commitment[] {
    if (this.sql)
      return this.fetchWhere(`status = 'pending' AND actionCancelKey = ?`, [
        hash,
      ]);
    return this.list.filter(
      (c) =>
        this.matchesScope(c) &&
        c.actionCancelKey === hash &&
        c.status === "pending"
    );
  }

  add(c: Commitment): void {
    if (this.scopeAgentId) {
      c.toAgentId = this.scopeAgentId;
    }
    logger.internal(
      `Adding commitment for agent ${c.toAgentId}`,
      {
        id: c.id,
        action: c.payload,
        actionKey: c.actionKey,
        dueAt: c.dueAt,
        conversationId: c.conversationId,
      }
    );
    const isRefrain = c.payload.kind === "REFRAIN";
    // Check for duplicate commitments: same actionKey and dueAt
    // This prevents the same action from being scheduled multiple times at the same time
    if (!isRefrain) {
      const existingSame = this.byKey(c.actionKey).filter(
        (existing) =>
          existing.dueAt === c.dueAt && existing.status === "pending"
      );
      if (existingSame.length > 0) {
        logger.internal(
          `Skipping duplicate commitment with actionKey ${c.actionKey} and dueAt ${c.dueAt}`
        );
        return; // Skip adding duplicate
      }
    }

    // For REFRAIN, check conflicts using the inner action's cancel key
    // For normal actions, check if any REFRAIN exists for this action
    let checkKey = c.actionCancelKey;
    if (isRefrain && (c.payload as RefrainAction).action) {
      checkKey = actionCancelKey((c.payload as RefrainAction).action);
    }

    const conflicts = this.byCancelKey(checkKey).filter((x) => x.id !== c.id);

    // For normal action commitments, also check against REFRAINs with matching inner actions
    if (!isRefrain) {
      const refrainConflicts = this.pending().filter((x) => {
        if (x.payload.kind === "REFRAIN" && x.payload.action) {
          const innerKey = actionCancelKey(x.payload.action);
          return innerKey === c.actionCancelKey;
        }
        return false;
      });
      if (refrainConflicts.length > 0) {
        throw new Error("conflict: action vs existing REFRAIN");
      }
    }

    if (isRefrain && conflicts.some((x) => x.payload.kind !== "REFRAIN")) {
      throw new Error("conflict: REFRAIN vs existing action");
    }
    if (!isRefrain && conflicts.some((x) => x.payload.kind === "REFRAIN")) {
      throw new Error("conflict: action vs existing REFRAIN");
    }
    if (this.sql) {
      this.sql.exec(
        `INSERT INTO commitments (id, toAgentId, payloadJson, actionKey, actionCancelKey, dueAt, status, createdAt, updatedAt, causeMsgId, conversationId)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        ...[
          c.id,
          c.toAgentId,
          JSON.stringify(c.payload),
          c.actionKey,
          c.actionCancelKey,
          c.dueAt,
          c.status,
          c.createdAt,
          c.updatedAt,
          c.causeMsgId ?? null,
          c.conversationId ?? null,
        ]
      );
    } else {
      this.list.push({ ...c });
    }
  }

  cancelByKey(hash: string): number {
    if (this.sql) {
      const [clause, params] = this.applyScope(
        `actionKey = ? AND status = 'pending'`,
        [hash]
      );
      const rows = this.sql
        .exec(
          `UPDATE commitments SET status = 'canceled', updatedAt = ?
           WHERE ${clause} RETURNING id`,
          ...[nowSec(), ...params]
        )
        .toArray();
      return rows.length;
    }
    let n = 0;
    for (const c of this.list) {
      if (
        this.matchesScope(c) &&
        c.actionKey === hash &&
        c.status === "pending"
      ) {
        c.status = "canceled";
        c.updatedAt = nowSec();
        n++;
      }
    }
    return n;
  }

  cancelByCancelKey(hash: string): number {
    if (this.sql) {
      const [clause, params] = this.applyScope(
        `actionCancelKey = ? AND status = 'pending'`,
        [hash]
      );
      const rows = this.sql
        .exec(
          `UPDATE commitments SET status = 'canceled', updatedAt = ?
           WHERE ${clause} RETURNING id`,
          ...[nowSec(), ...params]
        )
        .toArray();
      return rows.length;
    }
    let n = 0;
    for (const c of this.list) {
      if (
        this.matchesScope(c) &&
        c.actionCancelKey === hash &&
        c.status === "pending"
      ) {
        c.status = "canceled";
        c.updatedAt = nowSec();
        n++;
      }
    }
    return n;
  }

  updateStatus(id: string, status: Commitment["status"], now: number): void {
    if (this.sql) {
      const [clause, params] = this.applyScope(`id = ?`, [id]);
      this.sql.exec(
        `UPDATE commitments SET status = ?, updatedAt = ? WHERE ${clause}`,
        ...[status, now, ...params]
      );
    } else {
      const c = this.list.find((x) => this.matchesScope(x) && x.id === id);
      if (c) {
        c.status = status;
        c.updatedAt = now;
      }
    }
  }

  due(now: number): Commitment[] {
    if (this.sql)
      return this.fetchWhere(`status = 'pending' AND dueAt <= ?`, [now]);
    return this.list.filter(
      (c) => this.matchesScope(c) && c.status === "pending" && c.dueAt <= now
    );
  }

  nextDueAt(): number | undefined {
    if (this.sql) {
      const [clause, params] = this.applyScope(`status = 'pending'`);
      const whereSql = clause.trim().length ? `WHERE ${clause}` : "";
      const row = this.sql
        .exec<{
          d: number;
        }>(`SELECT MIN(dueAt) AS d FROM commitments ${whereSql}`, ...params)
        .one();
      return row?.d;
    }
    const pending = this.list.filter(
      (c) => this.matchesScope(c) && c.status === "pending"
    );
    return pending.length
      ? Math.min(...pending.map((c) => c.dueAt))
      : undefined;
  }

  private fetchWhere(where: string, args: any[] = []): Commitment[] {
    const [clause, params] = this.applyScope(where, args);
    const whereSql = clause.trim().length ? `WHERE ${clause}` : "";
    return this.rowsToCommitments(
      this.sql!.exec(
        `SELECT * FROM commitments ${whereSql} ORDER BY dueAt ASC`,
        ...params
      ).toArray()
    );
  }

  private applyScope(where: string, args: any[] = []): [string, any[]] {
    if (!this.scopeAgentId) return [where, args];
    const trimmed = where.trim();
    const clause = trimmed.length
      ? `${trimmed} AND toAgentId = ?`
      : `toAgentId = ?`;
    return [clause, [...args, this.scopeAgentId]];
  }

  private matchesScope(c: Commitment): boolean {
    return !this.scopeAgentId || c.toAgentId === this.scopeAgentId;
  }

  private rowsToCommitments(rows: any[]): Commitment[] {
    return (rows as any[]).map((r) => ({
      id: r.id,
      toAgentId: r.toAgentId,
      payload: JSON.parse(r.payloadJson),
      actionKey: r.actionKey,
      actionCancelKey: r.actionCancelKey,
      dueAt: r.dueAt,
      status: r.status,
      createdAt: r.createdAt,
      updatedAt: r.updatedAt,
      causeMsgId: r.causeMsgId ?? undefined,
      conversationId: r.conversationId ?? undefined,
    }));
  }
}
