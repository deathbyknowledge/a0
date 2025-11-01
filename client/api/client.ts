import type {
  Agent,
  Belief,
  Commitment,
  Message,
  Capability,
  RuleTrace,
  TimelineEvent,
} from '../types';

const API_BASE = '/api';

// Get workspace from localStorage (set by WorkspaceContext)
function getWorkspace(): string {
  return localStorage.getItem('workspaceId') || 'default';
}

async function fetchJSON<T>(url: string, options?: RequestInit): Promise<T> {
  const response = await fetch(url, {
    ...options,
    headers: {
      'Content-Type': 'application/json',
      ...options?.headers,
    },
  });

  if (!response.ok) {
    const text = await response.text();
    throw new Error(`API Error (${response.status}): ${text}`);
  }

  return response.json();
}

export const api = {
  agents: {
    list: () =>
      fetchJSON<{ agents: string[] }>(`${API_BASE}/agents?workspace=${getWorkspace()}`),

    get: (id: string) =>
      fetchJSON<Agent>(`${API_BASE}/agents/${id}?workspace=${getWorkspace()}`),

    create: (data: { id: string; programSource: string }) =>
      fetchJSON<{ ok: boolean }>(`${API_BASE}/agents?workspace=${getWorkspace()}`, {
        method: 'POST',
        body: JSON.stringify({ ...data, workspace: getWorkspace() }),
      }),

    update: (id: string, data: { programSource: string }) =>
      fetchJSON<{ ok: boolean }>(`${API_BASE}/agents/${id}?workspace=${getWorkspace()}`, {
        method: 'PUT',
        body: JSON.stringify({ ...data, workspace: getWorkspace() }),
      }),
  },

  beliefs: {
    list: (agentId: string) =>
      fetchJSON<{ current: Belief[]; assimilationLog: any[] }>(
        `${API_BASE}/agents/${agentId}/beliefs?workspace=${getWorkspace()}`
      ),
  },

  commitments: {
    list: (agentId: string, status?: string) => {
      const params = new URLSearchParams({ workspace: getWorkspace() });
      if (status) params.set('status', status);
      return fetchJSON<{ commitments: Commitment[] }>(
        `${API_BASE}/agents/${agentId}/commitments?${params}`
      );
    },
  },

  rules: {
    list: (agentId: string) =>
      fetchJSON<{ rules: any[] }>(`${API_BASE}/agents/${agentId}/rules?workspace=${getWorkspace()}`),

    traces: (agentId: string, limit = 50) =>
      fetchJSON<{ traces: RuleTrace[] }>(
        `${API_BASE}/agents/${agentId}/rules/traces?limit=${limit}&workspace=${getWorkspace()}`
      ),
  },

  capabilities: {
    list: (agentId: string) =>
      fetchJSON<{ capabilities: Capability[] }>(
        `${API_BASE}/agents/${agentId}/capabilities?workspace=${getWorkspace()}`
      ),
  },

  chat: {
    send: (data: {
      conversationId: string;
      userId: string;
      text: string;
      agentId?: string;
    }) =>
      fetchJSON<{ ok: boolean }>(`${API_BASE}/chat`, {
        method: 'POST',
        body: JSON.stringify({ ...data, workspace: getWorkspace() }),
      }),

    list: (conversationId: string) =>
      fetchJSON<{ messages: Message[] }>(
        `${API_BASE}/chat?conversation=${encodeURIComponent(conversationId)}&workspace=${getWorkspace()}`
      ),
  },

  timeline: {
    list: (params?: { agent?: string; from?: number; to?: number }) => {
      const searchParams = new URLSearchParams({ workspace: getWorkspace() });
      if (params?.agent) searchParams.set('agent', params.agent);
      if (params?.from !== undefined) searchParams.set('from', params.from.toString());
      if (params?.to !== undefined) searchParams.set('to', params.to.toString());
      return fetchJSON<{ events: TimelineEvent[] }>(
        `${API_BASE}/timeline?${searchParams}`
      );
    },
  },

  program: {
    install: (data: { agentId: string; text: string }) =>
      fetchJSON<{ ok: boolean }>(`${API_BASE}/program`, {
        method: 'POST',
        body: JSON.stringify({ ...data, workspace: getWorkspace() }),
      }),

    preview: (data: { agentId: string; text: string }) =>
      fetchJSON<{ diff: any; newSpec: any; currentSpec?: any }>(`${API_BASE}/program/preview`, {
        method: 'POST',
        body: JSON.stringify({ ...data, workspace: getWorkspace() }),
      }),
  },

  dryRun: {
    check: (data: { agentId: string; action: any }) =>
      fetchJSON<{
        wouldCommit: boolean;
        reason: string;
        capableResult?: 'T' | 'F' | 'U';
        conflicts?: any[];
        actionHash?: string;
      }>(`${API_BASE}/dry-run`, {
        method: 'POST',
        body: JSON.stringify({ ...data, workspace: getWorkspace() }),
      }),
  },

  oracle: {
    getConfig: () =>
      fetchJSON<{ config: any }>(`${API_BASE}/oracle/config?workspace=${getWorkspace()}`),

    updateConfig: (config: any) =>
      fetchJSON<{ ok: boolean; config: any }>(`${API_BASE}/oracle/config?workspace=${getWorkspace()}`, {
        method: 'PUT',
        body: JSON.stringify({ config }),
      }),

    getLogs: (params?: { agent?: string; operation?: string; verdict?: string; limit?: number; offset?: number }) => {
      const searchParams = new URLSearchParams({ workspace: getWorkspace() });
      if (params?.agent) searchParams.set('agent', params.agent);
      if (params?.operation) searchParams.set('operation', params.operation);
      if (params?.verdict) searchParams.set('verdict', params.verdict);
      if (params?.limit) searchParams.set('limit', params.limit.toString());
      if (params?.offset) searchParams.set('offset', params.offset.toString());
      return fetchJSON<{ logs: any[] }>(`${API_BASE}/oracle/logs?${searchParams}`);
    },
  },

  contradictions: {
    list: (agentId?: string) => {
      const searchParams = new URLSearchParams({ workspace: getWorkspace() });
      if (agentId) searchParams.set('agent', agentId);
      return fetchJSON<{ queue: any[] }>(`${API_BASE}/contradictions?${searchParams}`);
    },

    resolve: (id: string, resolution: string, preview = false) =>
      fetchJSON<{ ok?: boolean; deltas: any; newBelief?: any; conflictingBelief?: any }>(
        `${API_BASE}/contradictions/${id}/resolve?workspace=${getWorkspace()}`,
        {
          method: 'POST',
          body: JSON.stringify({ resolution, preview }),
        }
      ),
  },
};

