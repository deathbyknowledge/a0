import { describe, it, expect } from 'vitest';
import { SELF } from 'cloudflare:test';

describe('runtime integration (workers pool)', () => {
  it('handles POST /api/chat and lists assistant reply', async () => {
    const conversationId = 'conv-e2e-1';

    const postRes = await SELF.fetch('http://e2e.local/api/chat', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ conversationId, userId: 'user', text: 'hello' }),
    });
    if (!postRes.ok) {
      const text = await postRes.text();
      throw new Error(`POST /api/chat failed: ${postRes.status} ${text}`);
    }
    const postJson = await postRes.json<any>();
    expect(postJson.ok).toBe(true);

    const getRes = await SELF.fetch(`http://e2e.local/api/chat?conversation=${encodeURIComponent(conversationId)}`);
    if (!getRes.ok) {
      const text = await getRes.text();
      throw new Error(`GET /api/chat failed: ${getRes.status} ${text}`);
    }
    const data = await getRes.json<any>();
    const messages = data.messages as any[];
    expect(messages.length).toBeGreaterThanOrEqual(2);
    const last = messages[messages.length - 1];
    expect(last.type).toBe('INFORM');
    expect(last.src).toBe('assistant');
    expect(last.content?.factText).toBe('a');
  });

  it('allows installing programs per agent and routing chats to them', async () => {
    const agentId = 'helper';
    const workspaceId = 'test-workspace';
    const conversationId = 'conv-e2e-helper';
    const program = `
      (commit (?who INFORM ?text)
        TRUE
        (helper (DO now echo :to ?who :text "hardcoded text!")))
    `;
    const progRes = await SELF.fetch('http://e2e.local/api/program', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ agentId, text: program, workspace: workspaceId }),
    });
    if (!progRes.ok) {
      const text = await progRes.text();
      throw new Error(`POST /api/program failed: ${progRes.status} ${text}`);
    }
    const progJson = await progRes.json<any>();
    expect(progJson.ok).toBe(true);

    const chatRes = await SELF.fetch('http://e2e.local/api/chat', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ conversationId, userId: 'user', text: 'ping', agentId, workspace: workspaceId }),
    });
    if (!chatRes.ok) {
      const text = await chatRes.text();
      throw new Error(`POST /api/chat (agent) failed: ${chatRes.status} ${text}`);
    }
    const chatJson = await chatRes.json<any>();
    expect(chatJson.ok).toBe(true);

    const messagesRes = await SELF.fetch(`http://e2e.local/api/chat?conversation=${encodeURIComponent(conversationId)}&workspace=${encodeURIComponent(workspaceId)}`);
    if (!messagesRes.ok) {
      const text = await messagesRes.text();
      throw new Error(`GET /api/chat failed: ${messagesRes.status} ${text}`);
    }
    const messagesData = await messagesRes.json<any>();
    const messages = messagesData.messages as any[];
    expect(messages.some((m: any) => m.src === agentId)).toBe(true);
    const last = messages[messages.length - 1];
    expect(last.src).toBe(agentId);
    expect(last.content?.factText).toBe('hardcoded text!');

    const agentsRes = await SELF.fetch(`http://e2e.local/api/agents?workspace=${encodeURIComponent(workspaceId)}`);
    if (!agentsRes.ok) {
      const text = await agentsRes.text();
      throw new Error(`GET /api/agents failed: ${agentsRes.status} ${text}`);
    }
    const agentsJson = await agentsRes.json<any>();
    expect(agentsJson.agents).toContain(agentId);
  });
});
