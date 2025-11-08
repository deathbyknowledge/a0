import ReactDOM from "react-dom/client";
import React, {useEffect, useMemo, useRef, useState} from "react";

// =============================
// Agent‑0 Workbench — single‑file React UI
// - Tailwind only, no external deps
// - Talks to your Worker endpoints under /agency/:agencyName/api/*
// - Two screens: Workbench (run/build) and Playground (focused chat)
// =============================

// ---- minimal types (mirrors your runtime)
type MsgType = "INFORM" | "REQUEST" | "UNREQUEST";

type Message = {
  id: number;
  type: MsgType;
  src: string;
  dst: string;
  aboutTime?: number;
  sentAt: number;
  conversationId: string;
  content: any;
};

type Belief = {
  id: string;
  text: string;
  aboutTime?: number;
  assertedAt: number;
};

type Commitment = {
  id: string;
  toAgentId: string;
  payload: any;
  dueAt: number;
  status: "pending" | "executed" | "canceled" | "failed";
  conversationId?: string;
};

type AgentInfo = {
  id: string;
  timegrainMs: number;
  programSource?: string | null;
  allowedCaps: string[];
  unreadCount: number;
  pendingCommitments: number;
  nextAlarmDue?: number;
};

// ---- Action types (mirrors dsl.ts/types.ts)
type Action = 
  | { kind: "INFORM"; to: string; factText: string; t?: number | any }
  | { kind: "REQUEST"; to: string; action: Action; t?: number | any }
  | { kind: "UNREQUEST"; to: string; action: Action; t?: number | any }
  | { kind: "DO"; name: string; args?: Record<string, any>; t?: number | any }
  | { kind: "REFRAIN"; action: Action; t?: number | any }
  | { kind: "IF"; cond: MentalCondition; action: Action; t?: number | any };

type MentalCondition =
  | { kind: "TRUE" }
  | { kind: "B"; queryText: string; aboutTime?: number }
  | { kind: "CMT"; action: Action }
  | { kind: "AND"; children: MentalCondition[] }
  | { kind: "OR"; children: MentalCondition[] }
  | { kind: "NOT"; child: MentalCondition };

// ---- helpers
const AGENCY_NAME = "default"; // Default agency name
const fmtTime = (sec?: number) => sec ? new Date(sec * 1000).toLocaleTimeString() : "—";
const cls = (...xs: (string | false | null | undefined)[]) => xs.filter(Boolean).join(" ");

// Convert Action to DSL S-expression syntax
function flattenActionToDSL(action: Action): string {
  const fmtTime = (t?: number | any): string => {
    if (t === undefined) return "now";
    if (typeof t === "number") return String(t);
    if (Array.isArray(t)) {
      // Time arithmetic like ["+", "now", 5]
      return `(${t.map(x => typeof x === "string" ? x : String(x)).join(" ")})`;
    }
    return "now";
  };

  switch (action.kind) {
    case "INFORM":
      return `(INFORM ${fmtTime(action.t)} ${action.to} "${action.factText}")`;
    case "REQUEST":
      return `(REQUEST ${fmtTime(action.t)} ${action.to} ${flattenActionToDSL(action.action)})`;
    case "UNREQUEST":
      return `(UNREQUEST ${fmtTime(action.t)} ${action.to} ${flattenActionToDSL(action.action)})`;
    case "DO": {
      const args = action.args
        ? " " + Object.entries(action.args).map(([k, v]) => `:${k} ${typeof v === "string" ? `"${v}"` : v}`).join(" ")
        : "";
      return `(DO ${fmtTime(action.t)} ${action.name}${args})`;
    }
    case "REFRAIN":
      return `(REFRAIN ${flattenActionToDSL(action.action)})`;
    case "IF":
      return `(IF ${flattenMentalCondToDSL(action.cond)} ${flattenActionToDSL(action.action)})`;
  }
}

// Convert MentalCondition to DSL S-expression syntax
function flattenMentalCondToDSL(cond: MentalCondition): string {
  switch (cond.kind) {
    case "TRUE":
      return "TRUE";
    case "B":
      return `(B "${cond.queryText}")`;
    case "CMT":
      return `(CMT ${flattenActionToDSL(cond.action)})`;
    case "AND":
      return `(AND ${cond.children.map(flattenMentalCondToDSL).join(" ")})`;
    case "OR":
      return `(OR ${cond.children.map(flattenMentalCondToDSL).join(" ")})`;
    case "NOT":
      return `(NOT ${flattenMentalCondToDSL(cond.child)})`;
  }
}

// Convert Action to message content for API
function serializeAction(action: Action): any {
  switch (action.kind) {
    case "INFORM":
      return { kind: "INFORM", factText: action.factText };
    case "REQUEST":
      return { kind: "REQUEST", action: serializeAction(action.action) };
    case "UNREQUEST":
      return { kind: "UNREQUEST", action: serializeAction(action.action) };
    case "DO":
      return { kind: "DO", name: action.name, args: action.args || {} };
    case "REFRAIN":
      return { kind: "REFRAIN", action: serializeAction(action.action) };
    case "IF":
      return { kind: "IF", cond: serializeMentalCond(action.cond), action: serializeAction(action.action) };
  }
}

function serializeMentalCond(cond: MentalCondition): any {
  switch (cond.kind) {
    case "TRUE":
      return { kind: "TRUE" };
    case "B":
      return { kind: "B", queryText: cond.queryText, aboutTime: cond.aboutTime };
    case "CMT":
      return { kind: "CMT", action: serializeAction(cond.action) };
    case "AND":
      return { kind: "AND", children: cond.children.map(serializeMentalCond) };
    case "OR":
      return { kind: "OR", children: cond.children.map(serializeMentalCond) };
    case "NOT":
      return { kind: "NOT", child: serializeMentalCond(cond.child) };
  }
}

// Validate action has required fields
function validateAction(action: Action): string[] {
  const errors: string[] = [];
  switch (action.kind) {
    case "INFORM":
      if (!action.to) errors.push("INFORM requires 'to' field");
      if (!action.factText) errors.push("INFORM requires 'factText' field");
      break;
    case "REQUEST":
    case "UNREQUEST":
      if (!action.to) errors.push(`${action.kind} requires 'to' field`);
      errors.push(...validateAction(action.action));
      break;
    case "DO":
      if (!action.name) errors.push("DO requires 'name' field");
      break;
    case "REFRAIN":
      errors.push(...validateAction(action.action));
      break;
    case "IF":
      errors.push(...validateAction(action.action));
      errors.push(...validateMentalCond(action.cond));
      break;
  }
  return errors;
}

function validateMentalCond(cond: MentalCondition): string[] {
  const errors: string[] = [];
  switch (cond.kind) {
    case "B":
      if (!cond.queryText) errors.push("B requires 'queryText' field");
      break;
    case "CMT":
      errors.push(...validateAction(cond.action));
      break;
    case "AND":
    case "OR":
      if (!cond.children.length) errors.push(`${cond.kind} requires at least one child`);
      cond.children.forEach(c => errors.push(...validateMentalCond(c)));
      break;
    case "NOT":
      errors.push(...validateMentalCond(cond.child));
      break;
  }
  return errors;
}

async function api<T=any>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(path, init);
  if (!res.ok) throw new Error(`${res.status} ${res.statusText}: ${await res.text()}`);
  const ct = res.headers.get("content-type") || "";
  return (ct.includes("application/json") ? res.json() : (res.text() as any));
}

function StatusDot({variant}:{variant: "ok"|"warn"|"muted"}){
  const map = {ok: "bg-emerald-400", warn: "bg-amber-400", muted: "bg-slate-600"} as const;
  return <span className={cls("inline-block w-2 h-2 rounded-full", map[variant])}/>;
}

function SectionTitle({children}:{children: React.ReactNode}){
  return <div className="px-3 py-2 text-xs uppercase tracking-wide text-slate-400">
    {children}
  </div>
}

function Pill({children}:{children: React.ReactNode}){
  return <span className="px-2 py-0.5 rounded-full border border-slate-700 text-slate-300 text-xs bg-[#0F141A]">{children}</span>;
}

// =============================
// Action Composer Components
// =============================

// TreeView: displays action/condition structure
function TreeView({action, selectedPath, onSelect}: {action: Action; selectedPath: number[]; onSelect: (path: number[])=>void}){
  const [expanded, setExpanded] = useState<Set<string>>(new Set(["root"]));
  
  const toggleExpand = (path: string) => {
    const next = new Set(expanded);
    if (next.has(path)) next.delete(path);
    else next.add(path);
    setExpanded(next);
  };
  
  const renderAction = (a: Action, path: number[], depth: number): React.ReactNode => {
    const pathKey = path.join("-");
    const isSelected = JSON.stringify(path) === JSON.stringify(selectedPath);
    const hasChildren = a.kind === "REQUEST" || a.kind === "UNREQUEST" || a.kind === "REFRAIN" || a.kind === "IF";
    const isExpanded = expanded.has(pathKey);
    
    const colorMap: Record<string, string> = {
      INFORM: "text-blue-400",
      REQUEST: "text-purple-400",
      UNREQUEST: "text-orange-400",
      DO: "text-green-400",
      REFRAIN: "text-red-400",
      IF: "text-yellow-400"
    };
    
    return (
      <div key={pathKey}>
        <div 
          className={cls(
            "flex items-center gap-2 px-2 py-1.5 rounded cursor-pointer hover:bg-slate-800/60",
            isSelected && "bg-emerald-900/30 border border-emerald-700"
          )}
          style={{paddingLeft: `${depth * 12 + 8}px`}}
          onClick={() => onSelect(path)}
        >
          {hasChildren && (
            <button onClick={(e)=> {e.stopPropagation(); toggleExpand(pathKey);}} className="text-xs">
              {isExpanded ? "▼" : "▶"}
            </button>
          )}
          {!hasChildren && <span className="w-3"/>}
          <span className={cls("font-semibold text-xs", colorMap[a.kind])}>[{a.kind}]</span>
          {a.kind === "INFORM" && <span className="text-xs text-slate-400">to: {a.to}</span>}
          {(a.kind === "REQUEST" || a.kind === "UNREQUEST") && <span className="text-xs text-slate-400">to: {a.to}</span>}
          {a.kind === "DO" && <span className="text-xs text-slate-400">{a.name}</span>}
        </div>
        {hasChildren && isExpanded && (
          <div>
            {a.kind === "IF" && renderMentalCond(a.cond, [...path, 0], depth + 1)}
            {(a.kind === "REQUEST" || a.kind === "UNREQUEST" || a.kind === "REFRAIN") && renderAction(a.action, [...path, 0], depth + 1)}
            {a.kind === "IF" && renderAction(a.action, [...path, 1], depth + 1)}
          </div>
        )}
      </div>
    );
  };
  
  const renderMentalCond = (c: MentalCondition, path: number[], depth: number): React.ReactNode => {
    const pathKey = path.join("-");
    const isSelected = JSON.stringify(path) === JSON.stringify(selectedPath);
    const hasChildren = c.kind === "AND" || c.kind === "OR" || c.kind === "NOT" || c.kind === "CMT";
    const isExpanded = expanded.has(pathKey);
    
    return (
      <div key={pathKey}>
        <div 
          className={cls(
            "flex items-center gap-2 px-2 py-1.5 rounded cursor-pointer hover:bg-slate-800/60",
            isSelected && "bg-emerald-900/30 border border-emerald-700"
          )}
          style={{paddingLeft: `${depth * 12 + 8}px`}}
          onClick={() => onSelect(path)}
        >
          {hasChildren && (
            <button onClick={(e)=> {e.stopPropagation(); toggleExpand(pathKey);}} className="text-xs">
              {isExpanded ? "▼" : "▶"}
            </button>
          )}
          {!hasChildren && <span className="w-3"/>}
          <span className="font-semibold text-xs text-cyan-400">[{c.kind}]</span>
          {c.kind === "B" && <span className="text-xs text-slate-400 truncate">{c.queryText}</span>}
        </div>
        {hasChildren && isExpanded && (
          <div>
            {c.kind === "CMT" && renderAction(c.action, [...path, 0], depth + 1)}
            {c.kind === "NOT" && renderMentalCond(c.child, [...path, 0], depth + 1)}
            {(c.kind === "AND" || c.kind === "OR") && c.children.map((child, idx) => renderMentalCond(child, [...path, idx], depth + 1))}
          </div>
        )}
      </div>
    );
  };
  
  return (
    <div className="overflow-auto">
      <div className="text-xs font-semibold text-slate-400 px-2 py-1 mb-1">Structure</div>
      {renderAction(action, [], 0)}
    </div>
  );
}

// MentalConditionEditor: form for editing mental conditions
function MentalConditionEditor({cond, onChange, agents}: {cond: MentalCondition; onChange: (c: MentalCondition)=>void; agents: string[]}){
  return (
    <div className="space-y-3">
      <div>
        <label className="block text-xs text-slate-400 mb-1">Condition Type</label>
        <select 
          value={cond.kind} 
          onChange={e => {
            const kind = e.target.value as MentalCondition["kind"];
            if (kind === "TRUE") onChange({kind: "TRUE"});
            else if (kind === "B") onChange({kind: "B", queryText: ""});
            else if (kind === "CMT") onChange({kind: "CMT", action: {kind: "INFORM", to: agents[0] || "", factText: ""}});
            else if (kind === "AND") onChange({kind: "AND", children: [{kind: "TRUE"}]});
            else if (kind === "OR") onChange({kind: "OR", children: [{kind: "TRUE"}]});
            else if (kind === "NOT") onChange({kind: "NOT", child: {kind: "TRUE"}});
          }}
          className="w-full bg-[#0E1318] border border-slate-800 rounded-md px-2 py-1.5 text-sm"
        >
          <option value="TRUE">TRUE</option>
          <option value="B">B (Belief)</option>
          <option value="CMT">CMT (Commitment)</option>
          <option value="AND">AND</option>
          <option value="OR">OR</option>
          <option value="NOT">NOT</option>
        </select>
      </div>

      {cond.kind === "B" && (
        <div>
          <label className="block text-xs text-slate-400 mb-1">Query Text</label>
          <textarea 
            value={cond.queryText}
            onChange={e => onChange({...cond, queryText: e.target.value})}
            placeholder="Enter belief query..."
            className="w-full bg-[#0E1318] border border-slate-800 rounded-md px-2 py-1.5 text-sm min-h-[60px]"
          />
        </div>
      )}

      {cond.kind === "CMT" && (
        <div className="border border-slate-700 rounded-md p-2 bg-slate-900/30">
          <div className="text-xs font-semibold text-slate-400 mb-2">Commitment Action (nested)</div>
          <div className="text-xs text-slate-500">Use tree view to edit nested action</div>
        </div>
      )}

      {(cond.kind === "AND" || cond.kind === "OR") && (
        <div className="space-y-2">
          <div className="flex items-center justify-between">
            <label className="text-xs text-slate-400">Children ({cond.children.length})</label>
            <button 
              onClick={() => onChange({...cond, children: [...cond.children, {kind: "TRUE"}]})}
              className="px-2 py-1 text-xs border border-slate-700 rounded hover:bg-slate-800"
            >
              + Add Child
            </button>
          </div>
          <div className="text-xs text-slate-500">Edit children via tree view</div>
        </div>
      )}

      {cond.kind === "NOT" && (
        <div className="border border-slate-700 rounded-md p-2 bg-slate-900/30">
          <div className="text-xs font-semibold text-slate-400 mb-2">NOT child (nested)</div>
          <div className="text-xs text-slate-500">Use tree view to edit nested condition</div>
        </div>
      )}

      {cond.kind === "TRUE" && (
        <div className="text-sm text-slate-400 italic">Always true condition</div>
      )}
    </div>
  );
}

// ActionEditor: form for editing actions
function ActionEditor({action, onChange, agents}: {action: Action; onChange: (a: Action)=>void; agents: string[]}){
  // Helper to format time value for display
  const formatTimeValue = (t: any): string => {
    if (t === undefined) return "";
    if (typeof t === "number") return String(t);
    if (Array.isArray(t)) return `(${t.join(" ")})`;
    return String(t);
  };

  // Helper to parse time input
  const parseTimeInput = (input: string): number | any | undefined => {
    if (!input.trim()) return undefined;
    const trimmed = input.trim();
    
    // If it's a number, return as number
    if (/^\d+$/.test(trimmed)) return Number(trimmed);
    
    // If it's "now", return as string
    if (trimmed === "now") return trimmed;
    
    // If it looks like a complete S-expression (starts with ( and ends with )), parse it
    if (trimmed.startsWith("(") && trimmed.endsWith(")")) {
      try {
        // Simple S-expr parser for time arithmetic: (op arg1 arg2)
        const inner = trimmed.slice(1, -1).trim();
        const parts = inner.split(/\s+/).filter(p => p.length > 0);
        if (parts.length === 3) {
          const [op, left, right] = parts;
          // Store as array for runtime evaluation
          return [op, isNaN(Number(left)) ? left : Number(left), isNaN(Number(right)) ? right : Number(right)];
        }
      } catch {
        // Fall through to string
      }
    }
    
    // Otherwise store as-is (string) - allows partial input while typing
    return trimmed;
  };

  return (
    <div className="space-y-3">
      <div>
        <label className="block text-xs text-slate-400 mb-1">Action Type</label>
        <select 
          value={action.kind} 
          onChange={e => {
            const kind = e.target.value as Action["kind"];
            if (kind === "INFORM") onChange({kind: "INFORM", to: agents[0] || "", factText: ""});
            else if (kind === "REQUEST") onChange({kind: "REQUEST", to: agents[0] || "", action: {kind: "INFORM", to: agents[0] || "", factText: ""}});
            else if (kind === "UNREQUEST") onChange({kind: "UNREQUEST", to: agents[0] || "", action: {kind: "INFORM", to: agents[0] || "", factText: ""}});
            else if (kind === "DO") onChange({kind: "DO", name: "", args: {}});
            else if (kind === "REFRAIN") onChange({kind: "REFRAIN", action: {kind: "INFORM", to: agents[0] || "", factText: ""}});
            else if (kind === "IF") onChange({kind: "IF", cond: {kind: "TRUE"}, action: {kind: "INFORM", to: agents[0] || "", factText: ""}});
          }}
          className="w-full bg-[#0E1318] border border-slate-800 rounded-md px-2 py-1.5 text-sm"
        >
          <option value="INFORM">INFORM</option>
          <option value="REQUEST">REQUEST</option>
          <option value="UNREQUEST">UNREQUEST</option>
          <option value="DO">DO</option>
          <option value="REFRAIN">REFRAIN</option>
          <option value="IF">IF</option>
        </select>
      </div>

      {/* Time field (optional, for relevant actions) */}
      {(action.kind === "INFORM" || action.kind === "REQUEST" || action.kind === "UNREQUEST" || action.kind === "DO") && (
        <div>
          <label className="block text-xs text-slate-400 mb-1">Time (optional, defaults to "now")</label>
          <input 
            type="text"
            value={formatTimeValue(action.t)}
            onChange={e => onChange({...action, t: parseTimeInput(e.target.value)})}
            placeholder="now, 1730724000, or (+ now 5)"
            className="w-full bg-[#0E1318] border border-slate-800 rounded-md px-2 py-1.5 text-sm font-mono"
          />
        </div>
      )}

      {action.kind === "INFORM" && (
        <>
          <div>
            <label className="block text-xs text-slate-400 mb-1">To (agent ID)</label>
            <input 
              type="text"
              value={action.to}
              onChange={e => onChange({...action, to: e.target.value})}
              placeholder="agent-id"
              list="agent-list"
              className="w-full bg-[#0E1318] border border-slate-800 rounded-md px-2 py-1.5 text-sm"
            />
            <datalist id="agent-list">
              {agents.map(a => <option key={a} value={a}/>)}
            </datalist>
          </div>
          <div>
            <label className="block text-xs text-slate-400 mb-1">Fact Text</label>
            <textarea 
              value={action.factText}
              onChange={e => onChange({...action, factText: e.target.value})}
              placeholder="Enter fact text..."
              className="w-full bg-[#0E1318] border border-slate-800 rounded-md px-2 py-1.5 text-sm min-h-[80px]"
            />
          </div>
        </>
      )}

      {(action.kind === "REQUEST" || action.kind === "UNREQUEST") && (
        <>
          <div>
            <label className="block text-xs text-slate-400 mb-1">To (agent ID)</label>
            <input 
              type="text"
              value={action.to}
              onChange={e => onChange({...action, to: e.target.value})}
              placeholder="agent-id"
              list="agent-list"
              className="w-full bg-[#0E1318] border border-slate-800 rounded-md px-2 py-1.5 text-sm"
            />
          </div>
          <div className="border border-slate-700 rounded-md p-2 bg-slate-900/30">
            <div className="text-xs font-semibold text-slate-400 mb-2">Inner Action (nested)</div>
            <div className="text-xs text-slate-500">Use tree view to edit nested action</div>
          </div>
        </>
      )}

      {action.kind === "DO" && (
        <>
          <div>
            <label className="block text-xs text-slate-400 mb-1">Capability Name</label>
            <input 
              type="text"
              value={action.name}
              onChange={e => onChange({...action, name: e.target.value})}
              placeholder="capability-name"
              className="w-full bg-[#0E1318] border border-slate-800 rounded-md px-2 py-1.5 text-sm"
            />
          </div>
          <div>
            <label className="block text-xs text-slate-400 mb-1">Arguments (key:value pairs)</label>
            <div className="space-y-1">
              {Object.entries(action.args || {}).map(([k, v], idx) => (
                <div key={idx} className="flex gap-2">
                  <input 
                    type="text"
                    value={k}
                    onChange={e => {
                      const newArgs = {...action.args};
                      delete newArgs[k];
                      newArgs[e.target.value] = v;
                      onChange({...action, args: newArgs});
                    }}
                    placeholder="key"
                    className="flex-1 bg-[#0E1318] border border-slate-800 rounded-md px-2 py-1 text-xs"
                  />
                  <input 
                    type="text"
                    value={String(v)}
                    onChange={e => onChange({...action, args: {...action.args, [k]: e.target.value}})}
                    placeholder="value"
                    className="flex-1 bg-[#0E1318] border border-slate-800 rounded-md px-2 py-1 text-xs"
                  />
                  <button 
                    onClick={() => {
                      const newArgs = {...action.args};
                      delete newArgs[k];
                      onChange({...action, args: newArgs});
                    }}
                    className="px-2 text-xs text-red-400 hover:bg-red-900/20 rounded"
                  >
                    ×
                  </button>
                </div>
              ))}
              <button 
                onClick={() => onChange({...action, args: {...action.args, [`arg${Object.keys(action.args || {}).length}`]: ""}})}
                className="w-full px-2 py-1 text-xs border border-slate-700 rounded hover:bg-slate-800"
              >
                + Add Argument
              </button>
            </div>
          </div>
        </>
      )}

      {action.kind === "REFRAIN" && (
        <div className="border border-slate-700 rounded-md p-2 bg-slate-900/30">
          <div className="text-xs font-semibold text-slate-400 mb-2">Inner Action (nested)</div>
          <div className="text-xs text-slate-500">Use tree view to edit nested action</div>
        </div>
      )}

      {action.kind === "IF" && (
        <>
          <div className="border border-slate-700 rounded-md p-2 bg-slate-900/30">
            <div className="text-xs font-semibold text-slate-400 mb-2">Mental Condition (nested)</div>
            <div className="text-xs text-slate-500">Use tree view to edit condition</div>
          </div>
          <div className="border border-slate-700 rounded-md p-2 bg-slate-900/30">
            <div className="text-xs font-semibold text-slate-400 mb-2">Then Action (nested)</div>
            <div className="text-xs text-slate-500">Use tree view to edit nested action</div>
          </div>
        </>
      )}
    </div>
  );
}

// ActionComposer: modal/drawer for composing complex actions
function ActionComposer({open, onClose, onSend, agents}: {open: boolean; onClose: ()=>void; onSend: (action: Action)=>void; agents: string[]}){
  const [action, setAction] = useState<Action>({kind: "INFORM", to: agents[0] || "", factText: ""});
  const [selectedPath, setSelectedPath] = useState<number[]>([]);
  
  // Navigate to node at path and return it
  const getNodeAtPath = (path: number[]): {type: "action"|"condition"; node: Action | MentalCondition} => {
    let currentAction: Action = action;
    let currentCond: MentalCondition | null = null;
    let isCondition = false;
    
    for (let i = 0; i < path.length; i++) {
      const idx = path[i];
      if (isCondition && currentCond) {
        if (currentCond.kind === "CMT") {
          currentAction = currentCond.action;
          isCondition = false;
        } else if (currentCond.kind === "NOT") {
          currentCond = currentCond.child;
        } else if (currentCond.kind === "AND" || currentCond.kind === "OR") {
          currentCond = currentCond.children[idx];
        }
      } else {
        if (currentAction.kind === "IF") {
          if (idx === 0) {
            currentCond = currentAction.cond;
            isCondition = true;
          } else {
            currentAction = currentAction.action;
          }
        } else if (currentAction.kind === "REQUEST" || currentAction.kind === "UNREQUEST" || currentAction.kind === "REFRAIN") {
          currentAction = currentAction.action;
        }
      }
    }
    
    return isCondition && currentCond ? {type: "condition", node: currentCond} : {type: "action", node: currentAction};
  };
  
  // Update node at path
  const updateNodeAtPath = (path: number[], newNode: Action | MentalCondition) => {
    const updateRecursive = (a: Action, p: number[]): Action => {
      if (p.length === 0) return newNode as Action;
      const [head, ...tail] = p;
      if (a.kind === "IF") {
        if (head === 0) return {...a, cond: updateCondRecursive(a.cond, tail)};
        else return {...a, action: updateRecursive(a.action, tail)};
      } else if (a.kind === "REQUEST" || a.kind === "UNREQUEST" || a.kind === "REFRAIN") {
        return {...a, action: updateRecursive(a.action, tail)};
      }
      return a;
    };
    
    const updateCondRecursive = (c: MentalCondition, p: number[]): MentalCondition => {
      if (p.length === 0) return newNode as MentalCondition;
      const [head, ...tail] = p;
      if (c.kind === "CMT") return {...c, action: updateRecursive(c.action, tail)};
      else if (c.kind === "NOT") return {...c, child: updateCondRecursive(c.child, tail)};
      else if (c.kind === "AND" || c.kind === "OR") {
        const newChildren = [...c.children];
        newChildren[head] = updateCondRecursive(c.children[head], tail);
        return {...c, children: newChildren};
      }
      return c;
    };
    
    setAction(updateRecursive(action, path));
  };
  
  const selectedNode = getNodeAtPath(selectedPath);
  
  if (!open) return null;
  
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-sm">
      <div className="bg-[#12161B] rounded-xl border border-slate-800 w-[95vw] h-[90vh] flex flex-col shadow-2xl">
        {/* Header */}
        <div className="flex items-center justify-between px-4 py-3 border-b border-slate-800">
          <div className="text-lg font-semibold">Action Composer</div>
          <div className="flex items-center gap-2">
            <button 
              onClick={() => {
                onSend(action);
                onClose();
              }}
              className="px-4 py-2 rounded-lg bg-emerald-400 text-black font-semibold hover:brightness-95"
            >
              Send
            </button>
            <button 
              onClick={onClose}
              className="px-4 py-2 rounded-lg border border-slate-700 hover:bg-slate-800"
            >
              Cancel
            </button>
          </div>
        </div>
        
        {/* Main Grid: Tree | Editor | Preview */}
        <div className="flex-1 grid grid-cols-[300px_1fr_350px] gap-3 p-3 min-h-0">
          {/* Left: Tree View */}
          <div className="rounded-lg border border-slate-800 bg-[#0F141A] p-2 overflow-auto">
            <TreeView action={action} selectedPath={selectedPath} onSelect={setSelectedPath}/>
          </div>
          
          {/* Center: Editor */}
          <div className="rounded-lg border border-slate-800 bg-[#0F141A] p-4 overflow-auto">
            <div className="text-sm font-semibold text-slate-300 mb-3">
              {selectedNode.type === "action" ? "Edit Action" : "Edit Mental Condition"}
            </div>
            {selectedNode.type === "action" ? (
              <ActionEditor 
                action={selectedNode.node as Action} 
                onChange={(newAction) => updateNodeAtPath(selectedPath, newAction)}
                agents={agents}
              />
            ) : (
              <MentalConditionEditor 
                cond={selectedNode.node as MentalCondition}
                onChange={(newCond) => updateNodeAtPath(selectedPath, newCond)}
                agents={agents}
              />
            )}
          </div>
          
          {/* Right: DSL Preview */}
          <div className="rounded-lg border border-slate-800 bg-[#0F141A] p-4 flex flex-col">
            <div className="text-sm font-semibold text-slate-300 mb-2">DSL Preview</div>
            <textarea 
              readOnly
              value={flattenActionToDSL(action)}
              className="flex-1 w-full font-mono text-xs rounded-md border border-slate-800 bg-[#0C1116] p-3 leading-5 text-slate-200 resize-none"
            />
          </div>
        </div>
      </div>
    </div>
  );
}

// =============================
// Workbench
// =============================
export default function Agent0Workbench(){
  const [view, setView] = useState<"workbench"|"playground">("workbench");

  // selections
  const [agents, setAgents] = useState<string[]>([]);
  const [agentId, setAgentId] = useState<string | null>(null);
  const [conversationId, setConversationId] = useState<string>("default");

  // data
  const [info, setInfo] = useState<AgentInfo | null>(null);
  const [messages, setMessages] = useState<Message[]>([]);
  const [beliefs, setBeliefs] = useState<Belief[]>([]);
  const [commitments, setCommitments] = useState<Commitment[]>([]);
  const [rules, setRules] = useState<any[]>([]);

  // studio
  const [programSrc, setProgramSrc] = useState<string>("");
  const [preview, setPreview] = useState<any | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  // composer
  const [input, setInput] = useState("");
  const [composerOpen, setComposerOpen] = useState(false);
  const messagesRef = useRef<HTMLDivElement | null>(null);

  // ws
  const [wsState, setWsState] = useState<"closed"|"open"|"connecting">("closed");
  const wsRef = useRef<WebSocket | null>(null);

  // ---------- loaders
  async function loadAgents(){
    const data = await api<{agents: string[]}>(`/agency/${AGENCY_NAME}/api/agents`);
    setAgents(data.agents || []);
    if (data.agents?.length && !agentId) {
      setAgentId(data.agents[0]);
    }
  }
  async function loadInfo(){
    if (!agentId) return;
    const data = await api<AgentInfo>(`/agency/${AGENCY_NAME}/api/agents/${encodeURIComponent(agentId)}`);
    setInfo(data);
    setProgramSrc(data.programSource || "");
  }
  async function loadChat(){
    if (!agentId) return;
    const data = await api<{messages: Message[]}>(`/agency/${AGENCY_NAME}/api/conversations/${encodeURIComponent(conversationId)}/messages`);
    setMessages(data.messages || []);
  }
  async function loadBeliefs(){
    if (!agentId) return;
    const data = await api<{current: Belief[]}>(`/agency/${AGENCY_NAME}/api/agents/${encodeURIComponent(agentId)}/beliefs`);
    setBeliefs(data.current || []);
  }
  async function loadCommitments(){
    if (!agentId) return;
    const data = await api<{commitments: Commitment[]}>(`/agency/${AGENCY_NAME}/api/agents/${encodeURIComponent(agentId)}/commitments`);
    setCommitments(data.commitments || []);
  }
  async function loadRules(){
    if (!agentId) return;
    const data = await api<{rules:any[]}>(`/agency/${AGENCY_NAME}/api/agents/${encodeURIComponent(agentId)}/rules`);
    setRules(data.rules || []);
  }

  async function refreshAll(){
    if (!agentId) return;
    await Promise.all([loadInfo(), loadChat(), loadBeliefs(), loadCommitments(), loadRules()]);
  }

  // ---------- actions
  async function sendChat(){
    if (!input.trim() || !agentId) return;
    const text = input.trim();
    setInput("");
    await api(`/agency/${AGENCY_NAME}/api/conversations/${encodeURIComponent(conversationId)}/messages`,{method:"POST", headers:{"content-type":"application/json"}, body: JSON.stringify({
      src: "user",
      dst: agentId,
      type: "INFORM",
      content: { kind: "INFORM", factText: text }
    })});
    await refreshAll();
    // scroll to bottom
    setTimeout(()=> messagesRef.current?.scrollTo({top:1e9, behavior:"smooth"}), 50);
  }

  async function sendAction(action: Action){
    if (!agentId) return;
    const errors = validateAction(action);
    if (errors.length > 0) {
      alert("Validation errors:\n" + errors.join("\n"));
      return;
    }
    
    // Determine message type based on action
    let msgType: MsgType = "INFORM";
    if (action.kind === "REQUEST") msgType = "REQUEST";
    else if (action.kind === "UNREQUEST") msgType = "UNREQUEST";
    
    await api(`/agency/${AGENCY_NAME}/api/conversations/${encodeURIComponent(conversationId)}/messages`,{method:"POST", headers:{"content-type":"application/json"}, body: JSON.stringify({
      src: "user",
      dst: action.kind === "INFORM" || action.kind === "REQUEST" || action.kind === "UNREQUEST" ? action.to : agentId,
      type: msgType,
      content: serializeAction(action)
    })});
    await refreshAll();
    setTimeout(()=> messagesRef.current?.scrollTo({top:1e9, behavior:"smooth"}), 50);
  }

  async function createAgent(){
    const id = prompt("New agent id:", "agent-1");
    if (!id) return;
    const starter = `(timegrain := 500)\n(capabilities := (respond TRUE) (echo TRUE))\n(commit (?who INFORM ?text) TRUE (myself (DO now respond :to ?who :text ?text)))`;
    await api(`/agency/${AGENCY_NAME}/api/agents`, {method:"POST", headers:{"content-type":"application/json"}, body: JSON.stringify({id, programSource: starter})});
    await loadAgents();
    setAgentId(id);
    await refreshAll();
  }

  async function previewProgram(){
    setBusy("preview");
    try{
      const data = await api(`/agency/${AGENCY_NAME}/api/program/preview`,{method:"POST", headers:{"content-type":"application/json"}, body: JSON.stringify({agentId, text: programSrc})});
      setPreview(data);
    } finally { setBusy(null); }
  }

  async function installProgram(){
    setBusy("install");
    try{
      await api(`/agency/${AGENCY_NAME}/api/program`,{method:"POST", headers:{"content-type":"application/json"}, body: JSON.stringify({agentId, text: programSrc})});
      await loadInfo();
    } finally { setBusy(null); }
  }

  // ---------- websocket
  useEffect(()=>{
    const proto = location.protocol === "https:" ? "wss" : "ws";
    try{
      setWsState("connecting");
      const ws = new WebSocket(`${proto}://${location.host}/agency/${AGENCY_NAME}`);
      wsRef.current = ws;
      ws.onopen = ()=> setWsState("open");
      ws.onclose = ()=> setWsState("closed");
      ws.onmessage = (ev)=>{
        try{
          const evt = JSON.parse(ev.data);
          if (evt.type === "message"){
            const m = evt.data as Message;
            if (m.conversationId === conversationId && (m.src === agentId || m.dst === agentId)){
              loadChat();
            }
            // side refreshes
            if (m.dst === agentId || m.src === agentId){
              loadBeliefs(); loadCommitments(); loadInfo();
            }
          }
          if (evt.type === "contradiction_resolved"){ loadBeliefs(); }
        } catch {}
      }
      return ()=> ws.close();
    }catch{ setWsState("closed"); }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [agentId, conversationId]);

  // ---------- boot
  useEffect(()=>{ (async()=>{ await loadAgents(); await refreshAll(); })(); }, [agentId, conversationId]);

  // ---------- layout
  return (
    <div className="h-screen w-screen bg-[#0B0D10] text-slate-100 flex flex-col">
      {/* Top Bar */}
      <div className="flex items-center gap-2 px-4 py-3 border-b border-slate-800 sticky top-0 bg-black/40 backdrop-blur-md z-10">
        <div className="text-lg font-semibold">Agent‑0 Workbench</div>
        <div className="ml-4 flex items-center gap-2">
          <button className={cls("px-3 py-1 rounded-md border", view==='workbench' ? "bg-slate-800 border-slate-700" : "border-slate-800 text-slate-400 hover:text-slate-200")}
                  onClick={()=> setView('workbench')}>Workbench</button>
          <button className={cls("px-3 py-1 rounded-md border", view==='playground' ? "bg-slate-800 border-slate-700" : "border-slate-800 text-slate-400 hover:text-slate-200")}
                  onClick={()=> setView('playground')}>Playground</button>
        </div>
        <div className="ml-auto flex items-center gap-2 text-xs text-slate-300">
          <span className="inline-flex items-center gap-1">WS <StatusDot variant={wsState==='open'?'ok':wsState==='connecting'?'warn':'muted'} /></span>
          <span className="hidden sm:inline">Timegrain: <Pill>{info?.timegrainMs ?? 500}ms</Pill></span>
          <button onClick={refreshAll} className="ml-2 px-2 py-1 rounded-md border border-slate-700 hover:bg-slate-800">↻</button>
        </div>
      </div>

      {/* Main Grid */}
      <div className="flex-1 grid grid-cols-[260px_1fr_380px] gap-3 p-3 min-h-0">
        {/* Sidebar */}
        <div className="rounded-xl border border-slate-800 bg-[#12161B] flex flex-col min-h-0">
          <SectionTitle>Agents</SectionTitle>
          <div className="px-2 pb-2 space-y-1 overflow-auto">
            {agents.map(id => (
              <button key={id} onClick={()=> setAgentId(id)} className={cls("w-full text-left px-3 py-2 rounded-lg border", agentId===id?"bg-slate-800 border-slate-700":"border-transparent hover:bg-slate-800/40")}> 
                <div className="flex items-center gap-2">
                  <StatusDot variant={agentId===id?"ok":"muted"}/>
                  <div className="font-medium">{id}</div>
                </div>
              </button>
            ))}
            <button onClick={createAgent} className="mt-2 w-full px-3 py-2 rounded-lg border border-slate-700 hover:bg-slate-800 text-slate-200">+ Create agent</button>
          </div>

          <SectionTitle>Conversation</SectionTitle>
          <div className="px-2 pb-4">
            <select value={conversationId} onChange={e=> setConversationId(e.target.value)} className="w-full bg-[#0E1318] border border-slate-800 rounded-lg px-2 py-2">
              <option value="default">default</option>
            </select>
          </div>

          <SectionTitle>Programs</SectionTitle>
          <div className="px-3 pb-3 text-slate-400 text-sm">Install & preview from Workbench → Program tab.</div>

          <SectionTitle>Capabilities</SectionTitle>
          <div className="px-3 pb-3 text-slate-300 text-sm">
            {(info?.allowedCaps||[]).length? info!.allowedCaps.join(", ") : "—"}
          </div>
        </div>

        {/* Center — Workbench or Playground */}
        <div className="rounded-xl border border-slate-800 bg-[#12161B] flex flex-col min-h-0">
          {view === 'workbench' ? (
            <WorkbenchCenter
              info={info}
              programSrc={programSrc}
              setProgramSrc={setProgramSrc}
              busy={busy}
              preview={preview}
              onPreview={previewProgram}
              onInstall={installProgram}
              beliefs={beliefs}
              commitments={commitments}
              rules={rules}
            />
          ) : (
            <PlaygroundCenter
              messages={messages}
              onSend={sendChat}
              input={input}
              setInput={setInput}
            />
          )}
        </div>

        {/* Right — Message bus + composer */}
        <div className="rounded-xl border border-slate-800 bg-[#12161B] flex flex-col min-h-0">
          <div className="flex items-center justify-between px-3 py-2 border-b border-slate-800">
            <div className="font-medium">Message bus</div>
            <div className="text-xs text-slate-400">{agentId ?? "—"}</div>
          </div>
          {!agentId ? (
            <div className="flex-1 flex items-center justify-center p-4">
              <div className="text-center text-slate-500">
                <div className="text-sm mb-2">No agent selected</div>
                <div className="text-xs">Create or select an agent to get started</div>
              </div>
            </div>
          ) : (
            <>
              <div ref={messagesRef} className="flex-1 overflow-auto px-3 py-2 space-y-2">
                {messages.map(m => (
                  <div key={m.id} className="border border-slate-800 rounded-lg p-2">
                    <div className="text-xs text-slate-400 flex items-center gap-2"><span className="font-mono">#{m.id}</span> {m.src} → {m.dst} <span className="ml-auto">{fmtTime(m.sentAt)}</span></div>
                    <div className="mt-1 text-slate-200 whitespace-pre-wrap">
                      {m.type === 'INFORM' ? String(m.content?.factText ?? '') : `${m.type} ${JSON.stringify(m.content)}`}
                    </div>
                  </div>
                ))}
                {!messages.length && <div className="text-slate-500 text-sm">No messages yet.</div>}
              </div>
              <div className="border-t border-slate-800 p-2 space-y-2">
                <div className="text-xs text-slate-400">Quick Send (INFORM)</div>
                <div className="flex gap-2">
                  <input 
                    value={input} 
                    onChange={e=> setInput(e.target.value)} 
                    onKeyDown={e => e.key === "Enter" && sendChat()}
                    placeholder="Type a message…" 
                    className="flex-1 bg-[#0E1318] border border-slate-800 rounded-lg px-3 py-2 text-sm"
                  />
                  <button onClick={sendChat} className="px-3 py-2 rounded-lg bg-emerald-400 text-black font-semibold hover:brightness-95 text-sm">Send</button>
                </div>
                <button 
                  onClick={() => setComposerOpen(true)}
                  className="w-full px-3 py-2 rounded-lg border border-slate-700 hover:bg-slate-800 text-slate-200 text-sm"
                >
                  ✨ Compose Action
                </button>
              </div>
            </>
          )}
        </div>
      </div>

      {/* Action Composer Modal */}
      <ActionComposer 
        open={composerOpen}
        onClose={() => setComposerOpen(false)}
        onSend={sendAction}
        agents={agents}
      />
    </div>
  );
}

// =============================
// Center panes
// =============================
function WorkbenchCenter({info, programSrc, setProgramSrc, busy, preview, onPreview, onInstall, beliefs, commitments, rules}:{
  info: AgentInfo | null;
  programSrc: string; setProgramSrc: (v:string)=>void;
  busy: string | null; preview: any | null;
  onPreview: ()=>void; onInstall: ()=>void;
  beliefs: Belief[]; commitments: Commitment[]; rules: any[];
}){
  const [tab, setTab] = useState<"program"|"beliefs"|"commitments"|"tracer">("program");

  return (
    <div className="flex flex-col min-h-0">
      <div className="flex items-center justify-between px-3 py-2 border-b border-slate-800">
        <div className="flex items-center gap-2">
          <select className="bg-[#0E1318] border border-slate-800 rounded-md px-2 py-1" value={tab} onChange={e=> setTab(e.target.value as any)}>
            <option value="program">Program</option>
            <option value="beliefs">Beliefs</option>
            <option value="commitments">Commitments</option>
            <option value="tracer">Rules tracer</option>
          </select>
          <Pill>{info?.id ?? "—"}</Pill>
          <span className="text-xs text-slate-400">Timegrain {info?.timegrainMs ?? 500}ms</span>
        </div>
        <div className="flex items-center gap-2 text-xs">
          <span className="text-slate-400">caps:</span>
          <span className="text-slate-200">{(info?.allowedCaps||[]).join(', ') || '—'}</span>
        </div>
      </div>

      {tab === 'program' && (
        <div className="flex flex-col gap-3 p-3 min-h-0 h-full">
          <div className="flex flex-col gap-1" style={{height: '50%', minHeight: '200px'}}>
            <div className="text-xs text-slate-400">Edit program</div>
            <textarea 
              value={programSrc} 
              onChange={e=> setProgramSrc(e.target.value)} 
              spellCheck={false}
              className="flex-1 w-full font-mono text-[13px] rounded-lg border border-slate-800 bg-[#0C1116] p-3 leading-5 text-slate-200 resize-none"
            />
          </div>
          <div className="flex-shrink-0 flex items-center gap-2">
            <button onClick={onPreview} disabled={busy==='preview'} className="px-3 py-2 rounded-lg border border-slate-700 hover:bg-slate-800 disabled:opacity-60">{busy==='preview'?'Preview…':'Preview'}</button>
            <button onClick={onInstall} disabled={busy==='install'} className="px-3 py-2 rounded-lg bg-emerald-400 text-black font-semibold hover:brightness-95 disabled:opacity-60">{busy==='install'?'Installing…':'Install'}</button>
          </div>
          <div className="flex-1 min-h-0 rounded-lg border border-slate-800 p-3 bg-[#0F141A] overflow-auto">
            {!preview ? <div className="text-slate-500 text-sm">Preview diff will appear here.</div> : (
              <div className="grid sm:grid-cols-2 gap-3 text-sm">
                <div>
                  <div className="font-semibold mb-1">Rules</div>
                  <DiffBlock title="Added" data={preview.diff?.rules?.added}/>
                  <DiffBlock title="Removed" data={preview.diff?.rules?.removed}/>
                  <DiffBlock title="Modified" data={preview.diff?.rules?.modified}/>
                </div>
                <div>
                  <div className="font-semibold mb-1">Capabilities</div>
                  <DiffBlock title="Added" data={preview.diff?.capabilities?.added}/>
                  <DiffBlock title="Removed" data={preview.diff?.capabilities?.removed}/>
                  <DiffBlock title="Modified" data={preview.diff?.capabilities?.modified}/>
                  <div className="mt-2 text-slate-300">Timegrain <Pill>{preview.diff?.timegrain?.old}</Pill> → <Pill>{preview.diff?.timegrain?.new}</Pill></div>
                </div>
              </div>
            )}
          </div>
        </div>
      )}

      {tab === 'beliefs' && (
        <div className="p-3 overflow-auto space-y-2">
          {beliefs.map(b => (
            <div key={b.id} className="border border-slate-800 rounded-lg p-2">
              <div className="font-medium">{b.text}</div>
              <div className="text-xs text-slate-400">t={b.aboutTime ?? '—'} · asserted {fmtTime(b.assertedAt)}</div>
            </div>
          ))}
          {!beliefs.length && <div className="text-slate-500">No beliefs yet.</div>}
        </div>
      )}

      {tab === 'commitments' && (
        <div className="p-3 overflow-auto space-y-2">
          {commitments.slice().reverse().map(c => (
            <div key={c.id} className="border border-slate-800 rounded-lg p-2">
              <div className="flex items-center gap-2">
                <Pill>{c.status}</Pill>
                <span className="text-xs text-slate-400">due {fmtTime(c.dueAt)}</span>
                <span className="ml-auto text-xs text-slate-500">conv {c.conversationId ?? 'default'}</span>
              </div>
              <pre className="mt-2 text-[12px] leading-5 text-slate-200 whitespace-pre-wrap">{JSON.stringify(c.payload, null, 2)}</pre>
            </div>
          ))}
          {!commitments.length && <div className="text-slate-500">No commitments yet.</div>}
        </div>
      )}

      {tab === 'tracer' && (
        <div className="p-3 text-slate-400 text-sm">Hook up to <span className="text-slate-200">GET /api/agents/:id/rules/traces</span> for a full trace table — entries will appear here (the DB table is created in your runtime).</div>
      )}
    </div>
  );
}

function PlaygroundCenter({messages, onSend, input, setInput}:{messages: Message[]; onSend: ()=>void; input:string; setInput:(v:string)=>void;}){
  return (
    <div className="flex flex-col min-h-0">
      <div className="px-3 py-2 border-b border-slate-800">Playground</div>
      <div className="flex-1 overflow-auto p-3 space-y-2">
        {messages.map(m => (
          <div key={m.id} className={cls("max-w-[75%] rounded-lg p-2 border", m.src==='user'?"ml-0 bg-slate-900 border-slate-800":"ml-auto bg-transparent border-slate-800")}> 
            <div className="text-xs text-slate-400">{m.src} → {m.dst} · {fmtTime(m.sentAt)}</div>
            <div className="mt-1">{m.type==='INFORM'? String(m.content?.factText ?? '') : `${m.type} ${JSON.stringify(m.content)}`}</div>
          </div>
        ))}
        {!messages.length && <div className="text-slate-500">No messages yet.</div>}
      </div>
      <div className="border-t border-slate-800 p-2 flex gap-2">
        <input value={input} onChange={e=> setInput(e.target.value)} placeholder="Say something to the agent…" className="flex-1 bg-[#0E1318] border border-slate-800 rounded-lg px-3 py-2"/>
        <button onClick={onSend} className="px-4 py-2 rounded-lg bg-emerald-400 text-black font-semibold hover:brightness-95">Send</button>
      </div>
    </div>
  );
}

function DiffBlock({title, data}:{title:string; data:any}){
  return (
    <div className="mb-2">
      <div className="text-slate-400 text-xs mb-1">{title}</div>
      <pre className="text-[12px] leading-5 bg-black/20 border border-slate-800 rounded-lg p-2 whitespace-pre-wrap">{JSON.stringify(data ?? [], null, 2)}</pre>
    </div>
  )
}

ReactDOM.createRoot(document.getElementById('root')!).render(<Agent0Workbench />);