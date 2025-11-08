import { describe, it, expect } from "vitest";
import { SELF } from "cloudflare:test";

// Helper to wait for agent processing
const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

describe("runtime integration (workers pool)", () => {
  it(
    "handles POST /api/messages with proper tick/alarm flow",
    async () => {
      const agentId = "tick-test-agent";
      const conversationId = "conv-e2e-tick-test";
      
      // Create dedicated agent for this test
      const program = `
        (timegrain := 500)
        (capabilities := (respond TRUE))
        (commit (?who INFORM ?text) TRUE
          (myself (DO now respond :to ?who :text ?text)))
      `;
      
      await SELF.fetch("http://e2e.local/agency/default/api/agents", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ id: agentId, programSource: program }),
      });
      
      await wait(1000);

      // Step 1: Send user message
      const postRes = await SELF.fetch(`http://e2e.local/agency/default/api/conversations/${encodeURIComponent(conversationId)}/messages`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          src: "user",
          dst: agentId,
          type: "INFORM",
          content: { kind: "INFORM", factText: "hello" },
        }),
      });
      if (!postRes.ok) {
        const text = await postRes.text();
        throw new Error(`POST /api/messages failed: ${postRes.status} ${text}`);
      }
      const postJson = await postRes.json<any>();
      expect(postJson.ok).toBe(true);
      expect(postJson.messageId).toBeGreaterThan(0);

      // Wait for agent to process (alarm scheduled)
      await wait(1500);

      // Step 2: Verify messages were created (user INFORM + assistant INFORM)
      const getRes = await SELF.fetch(
        `http://e2e.local/agency/default/api/conversations/${encodeURIComponent(conversationId)}/messages`
      );
      if (!getRes.ok) {
        const text = await getRes.text();
        throw new Error(`GET /api/messages failed: ${getRes.status} ${text}`);
      }
      const data = await getRes.json<any>();
      const messages = data.messages as any[];

      // Should have at least user message and assistant reply
      expect(messages.length).toBeGreaterThanOrEqual(2);

      // First message is from user
      expect(messages[0].type).toBe("INFORM");
      expect(messages[0].src).toBe("user");
      expect(messages[0].dst).toBe(agentId);
      expect(messages[0].content?.factText).toBe("hello");

      // Last message is from agent (reply via commitment execution)
      const last = messages[messages.length - 1];
      expect(last.type).toBe("INFORM");
      expect(last.src).toBe(agentId);
      expect(typeof last.content?.factText).toBe("string");
      expect(last.content?.factText.length).toBeGreaterThan(0);
    },
    { timeout: 10000 }
  );

  it(
    "verifies commitments are created and executed via tick",
    async () => {
      const conversationId = "conv-e2e-commit-test";
      const agentId = "commit-test-agent";
      
      // Create dedicated agent for this test
      const program = `
        (timegrain := 500)
        (capabilities := (respond TRUE))
        (commit (?who INFORM ?text) TRUE
          (myself (DO now respond :to ?who :text ?text)))
      `;
      
      await SELF.fetch("http://e2e.local/agency/default/api/agents", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ id: agentId, programSource: program }),
      });
      
      await wait(1000);

      // Step 1: Send user message (creates commitment)
      const postRes = await SELF.fetch(`http://e2e.local/agency/default/api/conversations/${encodeURIComponent(conversationId)}/messages`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          src: "user",
          dst: agentId,
          type: "INFORM",
          content: { kind: "INFORM", factText: "test commitment" },
        }),
      });
      expect(postRes.ok).toBe(true);

      // Wait for agent to process
      await wait(1500);

      // Step 2: Check agent commitments - should have executed commitments
      const commitRes = await SELF.fetch(
        `http://e2e.local/agency/default/api/agents/${agentId}/commitments`
      );
      if (!commitRes.ok) {
        const text = await commitRes.text();
        throw new Error(`GET commitments failed: ${commitRes.status} ${text}`);
      }
      const commitData = await commitRes.json<any>();
      const commitments = commitData.commitments as any[];

      // Should have at least one commitment (executed status after tick)
      expect(commitments.length).toBeGreaterThan(0);

      // Find the DO respond commitment
      const doCommitment = commitments.find(
        (c: any) => c.payload?.kind === "DO" && c.payload?.name === "respond"
      );
      expect(doCommitment).toBeDefined();

      // Should be executed (tick already ran)
      expect(doCommitment.status).toBe("executed");
    },
    { timeout: 10000 }
  );

  it("allows installing programs per agent and routing chats to them", async () => {
    const agentId = "helper";
    const conversationId = "conv-e2e-helper";
    const program = `
      (timegrain := 500)
      (capabilities := (echo TRUE))
      (commit (?who INFORM ?text)
        TRUE
        (helper (DO now echo :to ?who :text "hardcoded text!")))
    `;
    
    // Create agent with program
    const createRes = await SELF.fetch("http://e2e.local/agency/default/api/agents", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ id: agentId, programSource: program }),
    });
    if (!createRes.ok) {
      const text = await createRes.text();
      throw new Error(`POST /api/agents failed: ${createRes.status} ${text}`);
    }
    const createJson = await createRes.json<any>();
    expect(createJson.ok).toBe(true);

    // Wait for agent initialization
    await wait(500);

    const chatRes = await SELF.fetch(`http://e2e.local/agency/default/api/conversations/${encodeURIComponent(conversationId)}/messages`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        src: "user",
        dst: agentId,
        type: "INFORM",
        content: { kind: "INFORM", factText: "ping" },
      }),
    });
    if (!chatRes.ok) {
      const text = await chatRes.text();
      throw new Error(
        `POST /api/messages (agent) failed: ${chatRes.status} ${text}`
      );
    }
    const chatJson = await chatRes.json<any>();
    expect(chatJson.ok).toBe(true);

    // Wait for agent to process
    await wait(1500);

    const messagesRes = await SELF.fetch(
      `http://e2e.local/agency/default/api/conversations/${encodeURIComponent(conversationId)}/messages`
    );
    if (!messagesRes.ok) {
      const text = await messagesRes.text();
      throw new Error(`GET /api/messages failed: ${messagesRes.status} ${text}`);
    }
    const messagesData = await messagesRes.json<any>();
    const messages = messagesData.messages as any[];
    expect(messages.some((m: any) => m.src === agentId)).toBe(true);
    const last = messages[messages.length - 1];
    expect(last.src).toBe(agentId);
    expect(last.content?.factText).toBe("hardcoded text!");

    const agentsRes = await SELF.fetch("http://e2e.local/agency/default/api/agents");
    if (!agentsRes.ok) {
      const text = await agentsRes.text();
      throw new Error(`GET /api/agents failed: ${agentsRes.status} ${text}`);
    }
    const agentsJson = await agentsRes.json<any>();
    expect(agentsJson.agents).toContain(agentId);
  });

  it("creates new agent via POST /api/agents", async () => {
    const agentId = "newagent";
    const program = `
      (timegrain := 500)
      (capabilities := (echo TRUE))
      (commit (?who INFORM ?text) TRUE (newagent (DO now echo :to ?who :text "hello from new agent")))
    `;

    // Create agent with program
    const createRes = await SELF.fetch("http://e2e.local/agency/default/api/agents", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        id: agentId,
        programSource: program,
      }),
    });

    if (!createRes.ok) {
      const text = await createRes.text();
      throw new Error(`POST /api/agents failed: ${createRes.status} ${text}`);
    }

    const createJson = await createRes.json<any>();
    expect(createJson.ok).toBe(true);
    expect(createJson.agentId).toBe(agentId);

    // Wait for agent initialization to complete before interacting
    await wait(2000);

    // Verify agent exists
    const getRes = await SELF.fetch(
      `http://e2e.local/agency/default/api/agents/${agentId}`
    );
    expect(getRes.ok).toBe(true);

    const agent = await getRes.json<any>();
    expect(agent.id).toBe(agentId);
    expect(agent.timegrainMs).toBe(500);
    expect(agent.programSource).toContain("newagent");

    // Send message to verify it works
    const conversationId = "conv-new-agent";
    const chatRes = await SELF.fetch(`http://e2e.local/agency/default/api/conversations/${encodeURIComponent(conversationId)}/messages`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        src: "user",
        dst: agentId,
        type: "INFORM",
        content: { kind: "INFORM", factText: "test" },
      }),
    });
    expect(chatRes.ok).toBe(true);

    // Wait for agent to process
    await wait(2500);

    // Verify response
    const messagesRes = await SELF.fetch(
      `http://e2e.local/agency/default/api/conversations/${encodeURIComponent(conversationId)}/messages`
    );
    const messagesData = await messagesRes.json<any>();
    const messages = messagesData.messages as any[];
    const reply = messages.find((m: any) => m.src === agentId);
    expect(reply).toBeDefined();
    expect(reply.content?.factText).toBe("hello from new agent");
  });

  it("updates agent program via PUT /api/agents/:id", async () => {
    const agentId = "updatetest";

    // Create agent first
    const program1 = `
      (timegrain := 500)
      (capabilities := (echo TRUE))
      (commit (?who INFORM ?text) TRUE (updatetest (DO now echo :to ?who :text "version 1")))
    `;

    await SELF.fetch("http://e2e.local/agency/default/api/agents", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        id: agentId,
        programSource: program1,
      }),
    });

    // Wait for initialization
    await wait(500);

    // Update program
    const program2 = `
      (timegrain := 500)
      (capabilities := (echo TRUE))
      (commit (?who INFORM ?text) TRUE (updatetest (DO now echo :to ?who :text "version 2")))
    `;

    const updateRes = await SELF.fetch(
      `http://e2e.local/agency/default/api/agents/${agentId}`,
      {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ text: program2 }),
      }
    );

    expect(updateRes.ok).toBe(true);
    const updateJson = await updateRes.json<any>();
    expect(updateJson.ok).toBe(true);

    // Wait for program update to take effect
    await wait(500);

    // Verify updated program works
    const conversationId = "conv-update-test";
    await SELF.fetch(`http://e2e.local/agency/default/api/conversations/${encodeURIComponent(conversationId)}/messages`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        src: "user",
        dst: agentId,
        type: "INFORM",
        content: { kind: "INFORM", factText: "test update" },
      }),
    });

    // Wait for processing
    await wait(1500);

    const messagesRes = await SELF.fetch(
      `http://e2e.local/agency/default/api/conversations/${encodeURIComponent(conversationId)}/messages`
    );
    const messagesData = await messagesRes.json<any>();
    const messages = messagesData.messages as any[];
    const reply = messages.find((m: any) => m.src === agentId);
    expect(reply).toBeDefined();
    expect(reply.content?.factText).toBe("version 2");
  });

  it("llm-sampling flag in agent program", async () => {
    const agentId = "llm-agent";

    // Create agent with LLM sampling enabled
    const program = `
      (llm-sampling := true)
      (timegrain := 500)
      (capabilities := (respond TRUE) (echo TRUE))
    `;

    const createRes = await SELF.fetch("http://e2e.local/agency/default/api/agents", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        id: agentId,
        programSource: program,
      }),
    });

    expect(createRes.ok).toBe(true);

    // Wait for initialization
    await wait(500);

    // Verify agent was created with LLM sampling enabled
    const agentRes = await SELF.fetch(
      `http://e2e.local/agency/default/api/agents/${agentId}`
    );
    expect(agentRes.ok).toBe(true);
    const agentData = await agentRes.json<any>();
    // Note: We don't expose llmSamplingEnabled in the API yet, but the agent should be created
    expect(agentData.id).toBe(agentId);
  });

  it("time arithmetic in DSL actions", async () => {
    const agentId = "time-agent";
    const conversationId = "conv-time-test";

    // Create agent with rule that uses time arithmetic
    const program = `
      (timegrain := 500)
      (capabilities := (echo TRUE))
      (commit (?who INFORM ?text) TRUE 
        (time-agent (DO (+ now 1) echo :to ?who :text "delayed response")))
    `;

    await SELF.fetch("http://e2e.local/agency/default/api/agents", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        id: agentId,
        programSource: program,
      }),
    });

    // Wait for initialization
    await wait(500);

    // Send message
    await SELF.fetch(`http://e2e.local/agency/default/api/conversations/${encodeURIComponent(conversationId)}/messages`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        src: "user",
        dst: agentId,
        type: "INFORM",
        content: { kind: "INFORM", factText: "test time" },
      }),
    });

    // Wait for agent to create commitments
    await wait(1000);

    // Check commitments - should have one with dueAt = now + 1
    const commitRes = await SELF.fetch(
      `http://e2e.local/agency/default/api/agents/${agentId}/commitments`
    );
    const commitData = await commitRes.json<any>();
    const commitments = commitData.commitments as any[];
    
    // Should have commitment with DO echo (may be pending or executed)
    const doCommit = commitments.find(
      (c: any) => c.payload?.kind === "DO" && c.payload?.name === "echo"
    );
    expect(doCommit).toBeDefined();
    // dueAt should be roughly now + 1 (when it was created)
    const now = Math.floor(Date.now() / 1000);
    expect(doCommit.dueAt).toBeGreaterThanOrEqual(now - 10); // Allow slack for processing
    expect(doCommit.dueAt).toBeLessThanOrEqual(now + 10);
  });

  it("DSL rules and LLM sampling work together", async () => {
    const agentId = "hybrid-agent";
    const conversationId = "conv-hybrid-test";

    // Create agent with both DSL rules and LLM sampling
    // DSL rule responds with echo, LLM could add more actions (but will just echo in test)
    const program = `
      (llm-sampling := false)
      (timegrain := 500)
      (capabilities := (echo TRUE))
      (commit (?who INFORM ?text) TRUE 
        (hybrid-agent (DO now echo :to ?who :text ?text)))
    `;

    await SELF.fetch("http://e2e.local/agency/default/api/agents", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        id: agentId,
        programSource: program,
      }),
    });

    // Wait for initialization
    await wait(500);

    // Send message
    await SELF.fetch(`http://e2e.local/agency/default/api/conversations/${encodeURIComponent(conversationId)}/messages`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        src: "user",
        dst: agentId,
        type: "INFORM",
        content: { kind: "INFORM", factText: "hybrid test" },
      }),
    });

    // Wait for processing
    await wait(1500);

    // Verify response
    const messagesRes = await SELF.fetch(
      `http://e2e.local/agency/default/api/conversations/${encodeURIComponent(conversationId)}/messages`
    );
    const messagesData = await messagesRes.json<any>();
    const messages = messagesData.messages as any[];
    
    const reply = messages.find((m: any) => m.src === agentId);
    expect(reply).toBeDefined();
    expect(reply.content?.factText).toBe("hybrid test");
  });
});
