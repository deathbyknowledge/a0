/**
 * Test Worker for Integration Tests
 *
 * Creates a runtime with test-specific capabilities.
 * Integration tests use this to validate the public API.
 */

import { createRuntime } from "../src/index";

const { handler, Agency, Agent } = createRuntime({
  // Echo sampler for tests - returns the prompt as-is
  llmSampler: async (prompt: string) => prompt,
  capabilities: [
    {
      name: "respond",
      exec: async (agent, args) => {
        const to = args?.to ?? "user";
        const userText = String(args?.text ?? "");
        const conversationId =
          (agent as any).currentConversationId ?? "default";

        // In tests, just echo back the text
        agent.bus.send({
          type: "INFORM",
          src: agent.id,
          dst: to,
          conversationId,
          content: { kind: "INFORM", factText: userText },
        });
      },
    },
    {
      name: "echo",
      exec: async (agent, args) => {
        const to = args?.to ?? "user";
        const text = String(args?.text ?? "");
        const conversationId =
          (agent as any).currentConversationId ?? "default";

        agent.bus.send({
          type: "INFORM",
          src: agent.id,
          dst: to,
          conversationId,
          content: { kind: "INFORM", factText: text },
        });
      },
    },
  ],
  // Create default assistant agent for integration tests
  agents: [
    {
      id: "assistant",
      programSource: `
        (timegrain := 500)
        (capabilities := (respond TRUE) (echo TRUE))
        (commit (?who INFORM ?text) TRUE
          (myself (DO now respond :to ?who :text ?text)))
      `,
    },
  ],
});

// Export both default handler and RuntimeDO
export default { fetch: handler } ;
export { Agency, Agent };
