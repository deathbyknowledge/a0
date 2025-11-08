import { createRuntime } from "../../../src/index";
import { env } from "cloudflare:workers";
import mcp from "./mcp.a0";
import user from "./user.a0";

export const notifyUser = async (message: string) => {
  if (!env.QUORRA_DISCORD_TOKEN || !env.DISCORD_USER_ID) return;

  // Send a DM to the hardcoded user ID via Discord API
  const response = await fetch(
    `https://discord.com/api/v10/users/@me/channels`,
    {
      method: "POST",
      headers: {
        Authorization: `Bot ${env.QUORRA_DISCORD_TOKEN}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        recipient_id: env.DISCORD_USER_ID,
      }),
    }
  );

  if (!response.ok) {
    console.log("failed");
    throw new Error("Failed to create DM channel");
  }

  const channelData: any = await response.json();
  const channelId = channelData.id;

  // Send the message to the DM channel
  let read = 0;
  const max = 1800;
  while (read < message.length) {
    const messageResponse = await fetch(
      `https://discord.com/api/v10/channels/${channelId}/messages`,
      {
        method: "POST",
        headers: {
          Authorization: `Bot ${env.QUORRA_DISCORD_TOKEN}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          content: message.slice(read, read + max),
        }),
      }
    );

    if (!messageResponse.ok) {
      console.error("Failed to send message", messageResponse.statusText);
      console.error(await messageResponse.text());
      break;
    }
    read += max;
  }
};

const { handler, Agency, Agent } = createRuntime({
  capabilities: [
    {
      name: "sendUser",
      exec: async (agent, args) => {
        const from = args?.from ?? "unknown";
        const text = String(args?.text ?? "");

        const conversationId =
          (agent as any).currentConversationId ?? "default";

        const message = `[FROM: ${from} | CONV: ${conversationId}]\n${text}`;
        await notifyUser(message);
      },
    },
    {
      name: "echo",
      exec: async (agent, args) => {
        const to = args?.to ?? "unknown";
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
  agents: [
    {
      id: "MCP",
      programSource: mcp,
    },
    {
      id: "user",
      programSource: user,
    },
  ],
  oracle: {
    url: env.LLM_URL,
    apiKey: env.LLM_KEY,
    model: 'openai/gpt-oss-20b'
  },
  llm: {
    url: env.LLM_URL,
    apiKey: env.LLM_KEY,
    model: 'openai/gpt-oss-120b'
  }
});

export default { fetch: handler };
export { Agency, Agent };
