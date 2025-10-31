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
    console.log(messages);
    expect(messages.length).toBeGreaterThanOrEqual(2);
    const last = messages[messages.length - 1];
    expect(last.type).toBe('INFORM');
    expect(last.src).toBe('assistant');
    expect(last.content?.factText).toBe('a');
  });
});
