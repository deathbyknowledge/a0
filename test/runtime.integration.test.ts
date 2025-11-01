import { describe, it, expect } from 'vitest';
import { SELF } from 'cloudflare:test';

describe('runtime integration (workers pool)', () => {
  it('handles POST /api/chat with proper tick/alarm flow', async () => {
    const conversationId = 'conv-e2e-tick-test';
    const workspace = 'test-tick-workspace';

    // Step 1: Send user message
    const postRes = await SELF.fetch('http://e2e.local/api/chat', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ conversationId, userId: 'user', text: 'hello', workspace }),
    });
    if (!postRes.ok) {
      const text = await postRes.text();
      throw new Error(`POST /api/chat failed: ${postRes.status} ${text}`);
    }
    const postJson = await postRes.json<any>();
    expect(postJson.ok).toBe(true);

    // Step 2: Verify messages were created (user INFORM + assistant INFORM)
    const getRes = await SELF.fetch(`http://e2e.local/api/chat?conversation=${encodeURIComponent(conversationId)}&workspace=${encodeURIComponent(workspace)}`);
    if (!getRes.ok) {
      const text = await getRes.text();
      throw new Error(`GET /api/chat failed: ${getRes.status} ${text}`);
    }
    const data = await getRes.json<any>();
    const messages = data.messages as any[];
    
    // Should have at least user message and assistant reply
    expect(messages.length).toBeGreaterThanOrEqual(2);
    
    // First message is from user
    expect(messages[0].type).toBe('INFORM');
    expect(messages[0].src).toBe('user');
    expect(messages[0].dst).toBe('assistant');
    expect(messages[0].content?.factText).toBe('hello');
    
    // Last message is from assistant (reply via commitment execution)
    const last = messages[messages.length - 1];
    expect(last.type).toBe('INFORM');
    expect(last.src).toBe('assistant');
    expect(last.content?.factText).toBe('a'); // callLLMOrEcho returns 'a'
  });

  it('verifies commitments are created and executed via tick', async () => {
    const conversationId = 'conv-e2e-commit-test';
    const workspace = 'test-commit-workspace';
    const agentId = 'assistant';

    // Step 1: Send user message (creates commitment)
    const postRes = await SELF.fetch('http://e2e.local/api/chat', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ conversationId, userId: 'user', text: 'test commitment', workspace }),
    });
    expect(postRes.ok).toBe(true);

    // Step 2: Check agent commitments - should have executed commitments
    const commitRes = await SELF.fetch(`http://e2e.local/api/agents/${agentId}/commitments?workspace=${encodeURIComponent(workspace)}`);
    if (!commitRes.ok) {
      const text = await commitRes.text();
      throw new Error(`GET commitments failed: ${commitRes.status} ${text}`);
    }
    const commitData = await commitRes.json<any>();
    const commitments = commitData.commitments as any[];
    
    // Should have at least one commitment (executed status after tick)
    expect(commitments.length).toBeGreaterThan(0);
    
    // Find the DO respond commitment
    const doCommitment = commitments.find((c: any) => 
      c.payload?.kind === 'DO' && c.payload?.name === 'respond'
    );
    expect(doCommitment).toBeDefined();
    
    // Should be executed (tick already ran in POST /api/chat)
    expect(doCommitment.status).toBe('executed');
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
