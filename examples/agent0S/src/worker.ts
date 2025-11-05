import { createRuntime } from "../../../src/index";
import mcp from "./mcp.a0";

const { handler, Runtime } = createRuntime({
  capabilities: [
    {
      name: "echo",
      exec: async (agent, args) => {
        const to = args?.to ?? "user";
        const text = String(args?.text ?? "");

        // Send INFORM message back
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
  agents: [
    {
      id: "MCP",
      programSource: mcp,
    },
  ],
  // No LLM needed for echo bot
});

export default { fetch: handler };
export { Runtime };