import type { Action, MessageType, MentalCondition } from "./types";
import { createLogger } from "./logger";

const logger = createLogger("DSL");
export type Truth = "T" | "F" | "U";
export type S = string | number | S[]; // S-expression AST

export function parseSExpr(src: string): S[] {
  // very small S-expression parser: symbols, numbers, "strings", parentheses
  const tokens: string[] = [];
  let i = 0;
  while (i < src.length) {
    const c = src[i];
    if (/\s/.test(c)) {
      i++;
      continue;
    }
    if (c === ";") {
      // comment till end of line
      while (i < src.length && src[i] !== "\n") i++;
      continue;
    }
    if (c === "(" || c === ")") {
      tokens.push(c);
      i++;
      continue;
    }
    if (c === '"') {
      i++;
      let buf = "";
      while (i < src.length && src[i] !== '"') {
        if (src[i] === "\\" && i + 1 < src.length) {
          buf += src[i + 1];
          i += 2;
        } else {
          buf += src[i++];
        }
      }
      if (src[i] !== '"') throw new Error("unterminated string");
      i++;
      tokens.push(`"${buf}"`);
      continue;
    }
    // symbol/number
    let j = i;
    while (j < src.length && !/\s|\(|\)/.test(src[j])) j++;
    tokens.push(src.slice(i, j));
    i = j;
  }
  let p = 0;
  function read(): S {
    if (tokens[p] === "(") {
      p++;
      const arr: S[] = [];
      while (tokens[p] !== ")") {
        if (p >= tokens.length) throw new Error("missing )");
        arr.push(read());
      }
      p++;
      return arr;
    }
    const t = tokens[p++];
    if (!t) throw new Error("unexpected EOF");
    if (t.startsWith('"')) return t.slice(1, -1);
    if (/^-?\d+$/.test(t)) return Number(t);
    return t; // symbol
  }
  const out: S[] = [];
  while (p < tokens.length) out.push(read());
  return out;
}

/* === Runtime domain types (import these from your lib if you split files) === */
export interface CompiledProgram {
  timegrainMs: number;
  capabilityDefs: { name: string; precond?: MentalCondition }[];
  initialBeliefs: string[];
  rules: DslCommitRuleSpec[];
}

/**
 * Evaluate time arithmetic expressions at runtime.
 * Supports: (+ now 5), (- now 10), (+ 1730724000 100), etc.
 */
export function evaluateTimeExpr(expr: S | undefined, now: number): number | undefined {
  if (expr === undefined) return now;
  if (typeof expr === "number") return expr;
  if (!Array.isArray(expr)) {
    const s = String(expr);
    if (s === "now") return now;
    if (/^\d+$/.test(s)) return Number(s);
    return now;
  }
  
  // Handle arithmetic: ["+", "now", 5] or ["-", 1730724000, 10]
  const [op, left, right] = expr as [S, S, S];
  const opStr = String(op);
  
  const leftVal = typeof left === "number" ? left 
    : String(left) === "now" ? now 
    : typeof left === "string" && /^\d+$/.test(left) ? Number(left)
    : now;
  
  const rightVal = typeof right === "number" ? right 
    : String(right) === "now" ? now 
    : typeof right === "string" && /^\d+$/.test(right) ? Number(right)
    : 0;
  
  if (opStr === "+") return leftVal + rightVal;
  if (opStr === "-") return leftVal - rightVal;
  
  return now; // fallback
}

export interface DslCommitRuleSpec {
  msgcond: S;
  mntlcond: MentalCondition;
  effects: { agent: string; action: Action }[];
}

/**
 * Parse a mental condition from S-expression format.
 * Used by both DSL compilation and LLM output parsing.
 * 
 * @param s - S-expression representing a mental condition
 * @param resolveAgent - Function to resolve agent identifiers (e.g., "myself" → actual ID)
 * @param flattenText - Function to flatten nested S-expressions into text
 * @param parseAction - Function to parse action S-expressions
 */
export function parseMentalCondition(
  s: S,
  resolveAgent: (a: S) => string,
  flattenText: (s: S) => string,
  parseAction: (s: S) => Action
): MentalCondition {
  if (s === undefined || s === null) return { kind: "TRUE" };
  if (!Array.isArray(s)) {
    const u = String(s).toUpperCase();
    if (u === "TRUE" || u === "T") return { kind: "TRUE" };
    // Treat any bare string as B("...")
    return { kind: "B", queryText: String(s) };
  }
  const head = String(s[0]).toUpperCase();
  if (head === "B") {
    return { kind: "B", queryText: flattenText(s[1]) };
  }
  if (head === "CMT") {
    const ag = resolveAgent(s[1]);
    const action = parseAction((s as S[])[2]);
    return { kind: "CMT", action: actionWithTo(action, ag) };
  }
  if (head === "AND") {
    return {
      kind: "AND",
      children: (s.slice(1) as S[]).map((x) => 
        parseMentalCondition(x, resolveAgent, flattenText, parseAction)
      )
    };
  }
  if (head === "OR") {
    return {
      kind: "OR",
      children: (s.slice(1) as S[]).map((x) => 
        parseMentalCondition(x, resolveAgent, flattenText, parseAction)
      )
    };
  }
  if (head === "NOT") {
    return { 
      kind: "NOT", 
      child: parseMentalCondition(s[1] as S, resolveAgent, flattenText, parseAction) 
    };
  }
  // default: B of flattened string
  return { kind: "B", queryText: flattenText(s) };
}

/**
 * Flatten S-expression into plain text
 */
export function flattenSExprText(s: S): string {
  if (Array.isArray(s)) {
    return s.map((x) => flattenSExprText(x)).join(" ");
  }
  return String(s);
}

/**
 * Resolve agent identifier (e.g., "me" or "myself" → agent ID)
 */
export function resolveAgentId(agentId: string, a: S): string {
  const s = String(a);
  if (s === "me" || s === "myself") return agentId;
  return s;
}

/**
 * Parse key-value arguments (:key val :key2 val2 ...)
 */
export function parseKvArgs(items: S[]): Record<string, any> {
  const args: Record<string, any> = {};
  for (let i = 0; i < items.length; i += 2) {
    const k = String(items[i]);
    if (!k.startsWith(":")) continue;
    const v = items[i + 1];
    args[k.slice(1)] = Array.isArray(v) 
      ? v.map(String).join(" ")
      : typeof v === "number" ? v : String(v);
  }
  return args;
}

/**
 * Parse a single Action from S-expression.
 * Used by both DSL compilation and LLM output parsing.
 * 
 * @param sexpr - S-expression representing an action
 * @param now - Current timestamp for resolving time expressions
 * @param agentId - Agent ID for resolving "myself" references
 * @returns Parsed Action object or null if parsing fails
 */
export function parseAction(sexpr: S, now: number, agentId: string): Action | null {
  if (!Array.isArray(sexpr)) return null;
  
  const kind = String(sexpr[0]).toUpperCase();
  
  try {
    switch (kind) {
      case "INFORM": {
        const [, t, to, ...textParts] = sexpr;
        return {
          kind: "INFORM",
          to: String(to),
          factText: textParts.map(x => flattenSExprText(x)).join(" "),
          t: evaluateTimeExpr(t, now)
        };
      }
      case "REQUEST": {
        const [, t, to, innerAction] = sexpr;
        const inner = parseAction(innerAction as S, now, agentId);
        if (!inner) return null;
        return {
          kind: "REQUEST",
          to: String(to),
          action: inner,
          t: evaluateTimeExpr(t, now)
        };
      }
      case "UNREQUEST": {
        const [, t, to, innerAction] = sexpr;
        const inner = parseAction(innerAction as S, now, agentId);
        if (!inner) return null;
        return {
          kind: "UNREQUEST",
          to: String(to),
          action: inner,
          t: evaluateTimeExpr(t, now)
        };
      }
      case "DO": {
        const [, t, name, ...kvPairs] = sexpr;
        const args = parseKvArgs(kvPairs as S[]);
        return {
          kind: "DO",
          name: String(name),
          args,
          t: evaluateTimeExpr(t, now)
        };
      }
      case "IF": {
        const [, cond, innerAction] = sexpr;
        const inner = parseAction(innerAction as S, now, agentId);
        if (!inner) return null;
        const parsedCond = parseMentalCondition(
          cond as S,
          (a) => resolveAgentId(agentId, a),
          (s) => flattenSExprText(s),
          (s) => parseAction(s, now, agentId) as Action
        );
        return {
          kind: "IF",
          cond: parsedCond,
          action: inner
        };
      }
      case "REFRAIN": {
        const [, innerAction] = sexpr;
        const inner = parseAction(innerAction as S, now, agentId);
        if (!inner) return null;
        return {
          kind: "REFRAIN",
          action: inner
        };
      }
      default:
        return null;
    }
  } catch (err) {
    logger.internal("Failed to parse action S-expr", { sexpr, error: err });
    return null;
  }
}

/**
 * Parse Agent-0 text output (typically from LLM) into typed Actions.
 * Stops parsing at (DO now noop) terminator.
 * 
 * @param text - Raw text containing Agent-0 actions (one per line)
 * @param now - Current timestamp
 * @param agentId - Agent ID for resolving "myself" references
 * @returns Array of parsed Action objects
 */
export function parseAgent0Text(text: string, now: number, agentId: string): Action[] {
  const actions: Action[] = [];
  const lines = text.split("\n").map(l => l.trim()).filter(l => l && !l.startsWith(";"));
  
  for (const line of lines) {
    try {
      const sexprs = parseSExpr(line);
      if (sexprs.length === 0) continue;
      
      for (const sexpr of sexprs) {
        const action = parseAction(sexpr, now, agentId);
        if (action) {
          // Check for termination
          if (action.kind === "DO" && action.name === "noop") {
            return actions;
          }
          actions.push(action);
        }
      }
    } catch (err) {
      logger.internal(`Failed to parse line: ${line}`, err);
    }
  }
  
  return actions;
}

/* =========================
   Compile DSL → runtime spec
   ========================= */
export class ProgramCompiler {
  constructor(private selfId: string) {}

  compile(text: string): CompiledProgram {
    const sexprs = parseSExpr(text);
    let timegrainMs = 500;
    const capabilityDefs: { name: string; precond?: MentalCondition }[] = [];
    const initialBeliefs: string[] = [];
    const rules: DslCommitRuleSpec[] = [];

    for (const form of sexprs) {
      if (!Array.isArray(form)) continue;
      const head = String(form[0]).toUpperCase();
      if (head === "TIMEGRAIN" || head === "TIMEGRAIN:=") {
        // Allow: (timegrain := 500)  OR  timegrain := 500
        timegrainMs = Number(
          Array.isArray(form[2]) ? form[2][0] : (form[2] ?? form[1])
        );
      } else if (head === "CAPABILITIES" || head === "CAPABILITIES:=") {
        const hasAssign = String(form[1]).toUpperCase() === ":=";
        const body = (hasAssign ? form.slice(2) : form.slice(1)) as S[];
        const items = body.filter((x) => Array.isArray(x)) as S[];
        for (const it of items) {
          // ( <DO name> <mntlcond|true> ) or ( name <mntlcond|true> )
          const [maybeDO, name, pre] = it as S[];
          const isDO = String(maybeDO).toUpperCase() === "DO" || String(maybeDO).startsWith("DO");
          const capName = isDO ? String(name) : String(maybeDO);
          const precond = this.parseMntlCond(isDO ? pre : name);
          capabilityDefs.push({ name: capName, precond: this.normalizeTRUE(precond) });
        }
      } else if (
        head === "INITIAL" &&
        String(form[1]).toUpperCase() === "BELIEFS"
      ) {
        const facts = form.slice(2) as S[];
        for (const f of facts) {
          if (Array.isArray(f)) initialBeliefs.push(this.flattenText(f));
          else initialBeliefs.push(String(f));
        }
      } else if (
        head === "COMMITMENT" &&
        String(form[1]).toUpperCase() === "RULES"
      ) {
        // list of (COMMIT msgcond mntlcond (agent action) ...)
        const rs = form.slice(2) as S[];
        for (const r of rs) rules.push(this.parseCommitRule(r as S));
      } else if (head === "COMMIT") {
        rules.push(this.parseCommitRule(form as S));
      }
    }

    return { timegrainMs, capabilityDefs, initialBeliefs, rules };
  }

  private parseCommitRule(form: S): DslCommitRuleSpec {
    if (!Array.isArray(form) || String(form[0]).toUpperCase() !== "COMMIT")
      throw new Error("bad rule");
    const msgcond = form[1] as S;
    const mntlcond = this.parseMntlCond(form[2] as S);
    const effects: { agent: string; action: Action }[] = [];
    const pairs = (form.slice(3) as S[]).filter((x) => Array.isArray(x)) as S[];
    for (const p of pairs) {
      const [agent, action] = p as S[];
      effects.push({
        agent: this.resolveAgent(agent),
        action: this.parseAction(action)
      });
    }
    return { msgcond, mntlcond: this.normalizeTRUE(mntlcond), effects };
  }

  private parseMntlCond(s: S): MentalCondition {
    return parseMentalCondition(
      s,
      (a) => this.resolveAgent(a),
      (s) => this.flattenText(s),
      (s) => this.parseAction(s)
    );
  }

  private parseAction(s: S): Action {
    if (!Array.isArray(s)) throw new Error("action must be list");
    const tag = String(s[0]).toUpperCase();
    switch (tag) {
      case "INFORM": {
        const [, t, to, text] = s as S[];
        return {
          kind: "INFORM",
          to: this.resolveAgent(to),
          factText: this.flattenText(text),
          t: this.resolveTime(t)
        };
      }
      case "REQUEST": {
        const [, t, to, inner] = s as S[];
        return {
          kind: "REQUEST",
          to: this.resolveAgent(to),
          action: this.parseAction(inner),
          t: this.resolveTime(t)
        };
      }
      case "UNREQUEST": {
        const [, t, to, inner] = s as S[];
        return {
          kind: "UNREQUEST",
          to: this.resolveAgent(to),
          action: this.parseAction(inner),
          t: this.resolveTime(t)
        };
      }
      case "REFRAIN": {
        const [, inner] = s as S[];
        return { kind: "REFRAIN", action: this.parseAction(inner) };
      }
      case "DO": {
        const [, t, name, ...rest] = s as S[];
        return {
          kind: "DO",
          name: String(name),
          args: this.parseKv(rest as S[]),
          t: this.resolveTime(t)
        };
      }
      case "IF": {
        const [, cond, inner] = s as S[];
        return {
          kind: "IF",
          cond: this.parseMntlCond(cond),
          action: this.parseAction(inner)
        };
      }
      default:
        throw new Error(`unknown action: ${tag}`);
    }
  }

  private parseKv(items: S[]): any {
    // (:key val :key2 val2 ...)
    const out: any = {};
    for (let i = 0; i < items.length; i += 2) {
      const k = String(items[i]);
      if (!k.startsWith(":")) throw new Error("kv args must be :key value");
      const v = items[i + 1];
      out[k.slice(1)] = Array.isArray(v)
        ? this.flattenText(v)
        : typeof v === "number"
          ? v
          : String(v);
    }
    return out;
  }

  private resolveTime(t: S): number | undefined {
    if (t === undefined) return undefined;
    if (typeof t === "number") return t;
    if (Array.isArray(t)) {
      // Time arithmetic: (+ now 5), (- 1730724000 10), etc.
      // Return as-is, will be evaluated later with actual 'now' value
      return t as any; // Special marker for runtime evaluation
    }
    const s = String(t);
    if (s === "now") return undefined; // filled at instantiation time
    if (/^\d+$/.test(s)) return Number(s);
    return undefined;
  }

  private resolveAgent(a: S): string {
    if (Array.isArray(a)) return this.flattenText(a);
    const s = String(a);
    if (s === "myself") return this.selfId;
    return s;
  }

  private flattenText(s: S): string {
    if (Array.isArray(s)) return s.map((x) => this.flattenText(x)).join(" ");
    return String(s);
  }

  private normalizeTRUE(m: MentalCondition | undefined): MentalCondition {
    return m ?? { kind: "TRUE" };
  }
}

/* =========================
   Runtime glue: a rule you can install
   ========================= */

export interface RuleContext {
  inbox: RuntimeMessage[];
  beliefs: any[];
  now: number;
} // keep minimal
export interface RuntimeMessage {
  id: number;
  type: MessageType;
  src: string;
  dst: string;
  sentAt: number;
  conversationId: string;
  content: any;
}

export class DslCommitRule {
  constructor(private spec: DslCommitRuleSpec) {}

  async evaluate(
    agent: { evalMental: (m: MentalCondition) => Promise<Truth> },
    ctx: RuleContext
  ): Promise<Action[]> {
    const envs = this.matchMsgCond(this.spec.msgcond, ctx.inbox);
    const out: Action[] = [];
    for (const env of envs) {
      const ok = await agent.evalMental(
        this.substCond(this.spec.mntlcond, env.env)
      );
      if (ok === "T") {
        for (const eff of this.spec.effects) {
          const action = this.substAction(eff.action, env.env, ctx.now);
          out.push(action);
        }
      }
    }
    return out;
  }

  async evaluateWithCauses(
    agent: { evalMental: (m: MentalCondition) => Promise<Truth> },
    ctx: RuleContext
  ): Promise<{ actions: Action[]; msgIdsPerAction: number[][] }> {
    const envs = this.matchMsgCond(this.spec.msgcond, ctx.inbox);
    const actions: Action[] = [];
    const msgIdsPerAction: number[][] = [];
    
    for (const { env, msgIds } of envs) {
      const ok = await agent.evalMental(
        this.substCond(this.spec.mntlcond, env)
      );
      if (ok === "T") {
        for (const eff of this.spec.effects) {
          const action = this.substAction(eff.action, env, ctx.now);
          actions.push(action);
          msgIdsPerAction.push(msgIds);
        }
      }
    }
    
    return { actions, msgIdsPerAction };
  }

  /* ---------- message condition matching (very small) ---------- */
  private matchMsgCond(
    cond: S,
    inbox: RuntimeMessage[]
  ): { env: Record<string, string>; msgIds: number[] }[] {
    const head = Array.isArray(cond) ? String(cond[0]).toUpperCase() : "B";
    if (!Array.isArray(cond)) return [{ env: {}, msgIds: [] }];
    if (head === "AND") {
      return (cond.slice(1) as S[])
        .reduce(
          (acc, c) => this.bindAnd(acc, this.matchMsgCond(c as S, inbox)),
          [{ env: {} as Record<string, string>, msgIds: [] as number[] }] as { env: Record<string, string>; msgIds: number[] }[]
        );
    }
    if (head === "OR") {
      return cond.slice(1).flatMap((c) => this.matchMsgCond(c as S, inbox));
    }
    if (head === "NOT") {
      const m = this.matchMsgCond(cond[1] as S, inbox);
      return m.length === 0 ? [{ env: {}, msgIds: [] }] : [];
    }
    // pattern: (<from> INFORM <text>) | (<from> REQUEST <action>) | (<from> UNREQUEST <action>)
    return inbox.flatMap((msg) => {
      const env = this.tryMatchMsgPattern(cond, msg);
      return env ? [{ env, msgIds: [msg.id] }] : [];
    });
  }

  private tryMatchMsgPattern(
    pat: S,
    msg: RuntimeMessage
  ): Record<string, string> | null {
    if (!Array.isArray(pat) || pat.length < 3) return null;
    const from = String(pat[0]);
    const type = String(pat[1]).toUpperCase();
    if (type !== msg.type) return null;
    const env: Record<string, string> = {};
    if (from.startsWith("?")) env[from] = msg.src;
    else if (from !== msg.src) return null;

    if (type === "INFORM") {
      const text = this.flatten(pat[2]);
      if (text.startsWith("?"))
        env[text] = String(msg.content.factText ?? msg.content);
      else if (text !== String(msg.content.factText ?? msg.content))
        return null;
      return env;
    } else {
      // REQUEST/UNREQUEST: unify inner action structure
      const actionPat = pat[2];
      
      // If pattern is just a variable, bind the whole action
      if (!Array.isArray(actionPat)) {
        const key = String(actionPat);
        if (key.startsWith("?")) {
          env[key] = JSON.stringify(msg.content.action);
          return env;
        }
        return null;
      }
      
      // Otherwise, unify structurally
      const unifyResult = this.unifyActionPattern(actionPat, msg.content.action);
      if (!unifyResult) return null;
      
      // Merge bindings
      return { ...env, ...unifyResult };
    }
  }

  /**
   * Unify an action pattern with an actual action, extracting variable bindings.
   * Returns null if unification fails, or a record of variable bindings if successful.
   */
  private unifyActionPattern(
    pat: S,
    action: any
  ): Record<string, string> | null {
    // If pattern is a variable, bind it
    if (!Array.isArray(pat)) {
      const key = String(pat);
      if (key.startsWith("?")) {
        return { [key]: JSON.stringify(action) };
      }
      // Non-variable pattern must match exactly
      return String(pat) === String(action) ? {} : null;
    }

    // Action must be an object/structure
    if (!action || typeof action !== 'object') return null;

    // Pattern is [KIND, ...fields]
    const patKind = String(pat[0]).toUpperCase();
    const actKind = String(action.kind).toUpperCase();
    
    if (patKind !== actKind) return null;

    const env: Record<string, string> = {};

    switch (patKind) {
      case "DO": {
        // Pattern: (DO t name :arg val ...)
        // Match name
        if (pat.length > 2) {
          const namePat = pat[2];
          if (!Array.isArray(namePat)) {
            const nameKey = String(namePat);
            if (nameKey.startsWith("?")) {
              env[nameKey] = action.name;
            } else if (nameKey !== action.name) {
              return null;
            }
          }
        }
        
        // Match args - could be extended to unify individual arg patterns
        // For now, just check if specified args match
        if (pat.length > 3 && action.args) {
          for (let i = 3; i < pat.length; i += 2) {
            const argKey = String(pat[i]);
            if (argKey.startsWith(":")) {
              const argName = argKey.slice(1);
              const argValPat = pat[i + 1];
              const actualVal = action.args[argName];
              
              if (!Array.isArray(argValPat)) {
                const valStr = String(argValPat);
                if (valStr.startsWith("?")) {
                  env[valStr] = String(actualVal ?? "");
                } else if (valStr !== String(actualVal)) {
                  return null;
                }
              }
            }
          }
        }
        return env;
      }

      case "INFORM": {
        // Pattern: (INFORM t to text)
        if (pat.length > 2) {
          const toPat = pat[2];
          if (!Array.isArray(toPat)) {
            const toKey = String(toPat);
            if (toKey.startsWith("?")) {
              env[toKey] = action.to;
            } else if (toKey !== action.to) {
              return null;
            }
          }
        }
        
        if (pat.length > 3) {
          const textPat = this.flatten(pat[3]);
          if (textPat.startsWith("?")) {
            env[textPat] = action.factText;
          } else if (textPat !== action.factText) {
            return null;
          }
        }
        return env;
      }

      case "REQUEST":
      case "UNREQUEST": {
        // Pattern: (REQUEST t to innerAction)
        if (pat.length > 2) {
          const toPat = pat[2];
          if (!Array.isArray(toPat)) {
            const toKey = String(toPat);
            if (toKey.startsWith("?")) {
              env[toKey] = action.to;
            } else if (toKey !== action.to) {
              return null;
            }
          }
        }
        
        // Recursively unify inner action
        if (pat.length > 3) {
          const innerPat = pat[3];
          const innerEnv = this.unifyActionPattern(innerPat, action.action);
          if (!innerEnv) return null;
          Object.assign(env, innerEnv);
        }
        return env;
      }

      case "REFRAIN": {
        // Pattern: (REFRAIN innerAction)
        if (pat.length > 1) {
          const innerPat = pat[1];
          const innerEnv = this.unifyActionPattern(innerPat, action.action);
          if (!innerEnv) return null;
          Object.assign(env, innerEnv);
        }
        return env;
      }

      default:
        return null;
    }
  }

  private bindAnd(
    a: { env: Record<string, string>; msgIds: number[] }[],
    b: { env: Record<string, string>; msgIds: number[] }[]
  ): { env: Record<string, string>; msgIds: number[] }[] {
    const out: { env: Record<string, string>; msgIds: number[] }[] = [];
    for (const ea of a)
      for (const eb of b) {
        const ok = Object.keys(ea.env).every((k) => !(k in eb.env) || eb.env[k] === ea.env[k]);
        if (ok) {
          // Union message IDs
          const msgIds = [...new Set([...ea.msgIds, ...eb.msgIds])];
          out.push({ env: { ...ea.env, ...eb.env }, msgIds });
        }
      }
    return out;
  }

  /* ---------- substitution helpers ---------- */
  private substCond(
    c: MentalCondition,
    env: Record<string, string>
  ): MentalCondition {
    switch (c.kind) {
      case "B":
        return {
          kind: "B",
          queryText: this.substStr(c.queryText, env),
          aboutTime: c.aboutTime
        };
      case "CMT":
        return { kind: "CMT", action: this.substAction(c.action, env) };
      case "AND":
        return {
          kind: "AND",
          children: c.children.map((x) => this.substCond(x, env))
        };
      case "OR":
        return {
          kind: "OR",
          children: c.children.map((x) => this.substCond(x, env))
        };
      case "NOT":
        return { kind: "NOT", child: this.substCond(c.child, env) };
      case "TRUE":
        return c;
    }
  }

  private substAction(
    a: Action,
    env: Record<string, string>,
    now?: number
  ): Action {
    const evalTime = (t: any): number | undefined => {
      if (t === undefined) return now;
      if (typeof t === "number") return t;
      if (Array.isArray(t) && now !== undefined) {
        // Time arithmetic expression
        return evaluateTimeExpr(t, now);
      }
      return t ?? now;
    };

    switch (a.kind) {
      case "INFORM":
        return {
          kind: "INFORM",
          to: this.substStr(a.to, env),
          factText: this.substStr(a.factText, env),
          t: evalTime(a.t)
        };
      case "REQUEST":
        return {
          kind: "REQUEST",
          to: this.substStr(a.to, env),
          action: this.substAction(a.action, env, now),
          t: evalTime(a.t)
        };
      case "UNREQUEST":
        return {
          kind: "UNREQUEST",
          to: this.substStr(a.to, env),
          action: this.substAction(a.action, env, now),
          t: evalTime(a.t)
        };
      case "DO":
        return {
          kind: "DO",
          name: a.name,
          args: this.substObj(a.args, env),
          t: evalTime(a.t)
        };
      case "REFRAIN":
        return {
          kind: "REFRAIN",
          action: this.substAction(a.action, env, now),
          t: evalTime(a.t)
        };
      case "IF":
        return {
          kind: "IF",
          cond: this.substCond(a.cond, env),
          action: this.substAction(a.action, env, now),
          t: evalTime(a.t)
        };
    }
  }

  private substStr(s: string, env: Record<string, string>): string {
    return s.replace(/\?[A-Za-z0-9_]+/g, (v) => env[v] ?? v);
  }
  private substObj(o: any, env: Record<string, string>): any {
    if (!o || typeof o !== "object") return o;
    const out: any = Array.isArray(o) ? [] : {};
    for (const k of Object.keys(o)) {
      const v = (o as any)[k];
      if (typeof v === "string") out[k] = this.substStr(v, env);
      else out[k] = v;
    }
    return out;
  }
  private flatten(x: S): string {
    return Array.isArray(x)
      ? x.map((y) => this.flatten(y)).join(" ")
      : String(x);
  }
}

function actionWithTo(a: Action, to: string): Action {
  if (a.kind === "INFORM" || a.kind === "REQUEST" || a.kind === "UNREQUEST")
    return { ...a, to };
  if (a.kind === "IF") return { ...a, action: actionWithTo(a.action, to) };
  if (a.kind === "REFRAIN") return { ...a, action: actionWithTo(a.action, to) };
  return a;
}
