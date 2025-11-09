import type { AgencyDO } from "./agency";
import type { AgentDO } from "./agent_do";

export type MessageType = "INFORM" | "REQUEST" | "UNREQUEST";
export type Truth = "T" | "F" | "U";

/* =========================
 * Domain: messages, beliefs, actions, commitments
 * ========================= */

export interface InformContent {
  kind: "INFORM";
  factText: string;
  factAboutTime?: number;
  polarity?: "pos" | "neg";
}

export interface RequestContent {
  kind: "REQUEST";
  action: Action;
}

export interface UnrequestContent {
  kind: "UNREQUEST";
  action: Action;
}

export interface Message {
  id: number;
  type: MessageType;
  src: string;
  dst: string;
  aboutTime?: number;
  sentAt: number;
  conversationId: string;
  content: InformContent | RequestContent | UnrequestContent;
}

// Actions (speech & private)
export type Action =
  | InformAction
  | RequestAction
  | UnrequestAction
  | DoAction
  | IfAction
  | RefrainAction;

export interface InformAction {
  kind: "INFORM";
  to: string;
  factText: string;
  t?: number;
}
export interface RequestAction {
  kind: "REQUEST";
  to: string;
  action: Action;
  t?: number;
}
export interface UnrequestAction {
  kind: "UNREQUEST";
  to: string;
  action: Action;
  t?: number;
}
export interface DoAction {
  kind: "DO";
  name: string;
  args?: any;
  t?: number;
}
export interface IfAction {
  kind: "IF";
  cond: MentalCondition;
  action: Action;
  t?: number;
}
export interface RefrainAction {
  kind: "REFRAIN";
  action: Action;
  t?: number;
}

export type MentalCondition =
  | { kind: "B"; queryText: string; aboutTime?: number }
  | { kind: "CMT"; action: Action }
  | { kind: "AND"; children: MentalCondition[] }
  | { kind: "OR"; children: MentalCondition[] }
  | { kind: "NOT"; child: MentalCondition }
  | { kind: "TRUE" };

export interface Belief {
  id: string;
  text: string;
  aboutTime?: number;
  assertedAt: number;
  polarity?: "pos" | "neg";
  confidence?: number;
  current: boolean;
  source?: string;
  agentId: string;
}

export type CommitmentStatus = "pending" | "executing" | "executed" | "canceled" | "failed";

export interface Commitment {
  id: string;
  toAgentId: string;
  payload: Action;
  actionKey: string;
  actionCancelKey: string;
  dueAt: number;
  status: CommitmentStatus;
  createdAt: number;
  updatedAt: number;
  causeMsgId?: number;
  conversationId?: string;
}

export type RuntimeEnv = Env & {
  AGENCY: DurableObjectNamespace<AgencyDO>;
  AGENTS: DurableObjectNamespace<AgentDO>;
}

export interface AgentProfile {
  timegrainMs: number;
  allowedCaps: string[];
  capPreconds: Record<string, MentalCondition | undefined>;
  programSource: string | null;
}
