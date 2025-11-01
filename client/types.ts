// Shared types for the workbench UI

export interface Agent {
  id: string;
  timegrainMs: number;
  programSource: string | null;
  allowedCaps: string[];
  unreadCount: number;
  pendingCommitments: number;
  nextAlarmDue?: number;
}

export interface Belief {
  id: string;
  text: string;
  aboutTime?: number;
  assertedAt: number;
  polarity?: 'pos' | 'neg';
  confidence?: number;
  current: boolean;
  source?: string;
  agentId: string;
}

export interface Commitment {
  id: string;
  toAgentId: string;
  payload: Action;
  actionHash: string;
  dueAt: number;
  status: 'pending' | 'executed' | 'canceled' | 'failed';
  createdAt: number;
  updatedAt: number;
  causeMsgId?: number;
}

export interface Message {
  id: number;
  type: 'INFORM' | 'REQUEST' | 'UNREQUEST';
  src: string;
  dst: string;
  aboutTime?: number;
  sentAt: number;
  conversationId: string;
  content: any;
}

export interface Action {
  kind: 'INFORM' | 'REQUEST' | 'UNREQUEST' | 'DO' | 'IF' | 'REFRAIN';
  [key: string]: any;
}

export interface MentalCondition {
  kind: 'B' | 'CMT' | 'AND' | 'OR' | 'NOT' | 'TRUE';
  [key: string]: any;
}

export interface Capability {
  name: string;
  precond?: MentalCondition;
}

export interface RuleTrace {
  id: string;
  agentId: string;
  ruleIndex: number;
  tickAt: number;
  msgcondMatches: string;
  mentalResult: 'T' | 'F' | 'U';
  mentalExplanation?: string;
  effectsCommitted: number;
  whyNotReason?: string;
}

export interface TimelineEvent {
  id: string | number;
  timestamp: number;
  eventType: 'message' | 'belief_event' | 'commitment_event';
  [key: string]: any;
}

export interface WebSocketEvent {
  type: 'message' | 'belief' | 'commitment' | 'pong';
  data?: any;
}

