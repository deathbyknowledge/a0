import { createRuntime } from "../../../src/index";
import { env } from "cloudflare:workers";
import { parseAgent0Text } from "../../../src/dsl";
import { actionKey, actionCancelKey } from "../../../src/utils";
import type { Message } from "../../../src/types";
import type { Agent as AgentType } from "../../../src/agent";
import mcp from "./mcp.a0";
import user from "./user.a0";

const promptTemplate = `You are {{AGENT_NAME}}, an agent that operates in an AGENT-0-style runtime.
Your entire job is to update/act from your mental state using ONLY the AGENT-0 actions listed below.
Never write explanations, thoughts, or prose. Output is ONLY AGENT-0 actions, one per line, ending with: (DO now noop).

=== Time & Clock ===
- now := {{NOW_ISO}}  ; current epoch time in seconds
- timegrain := {{TIMEGRAIN_SECONDS}}  ; execution window is (now - timegrain, now]
- You may schedule future actions using:
  - Literal epoch times: 1730724005
  - "now" for immediate execution
  - Time arithmetic: (+ now 5), (- now 10), (+ 1730724000 100)

=== Mental State (read-only snapshot for this step) ===
BELIEFS:
{{BELIEFS_BLOCK}}
; Atomic, time-stamped facts you currently believe true.

COMMITMENTS:
{{COMMITMENTS_BLOCK}}
; Each entry is an obligation of the form: you owe (ACTION) to (AGENT) at time T (optionally under IF mental conditions).

CAPABILITIES (private actions → tools):
{{CAPABILITIES_BLOCK}}
; Each item: (DO t {{PRIVATE_ACTION}}(args...)) is allowed iff its preconditions (a mental condition) hold at t.
; Special default capability: (DO t noop) is always allowed; use (DO now noop) to end your output each step.

AGENTS & PUBLIC CAPABILITIES DIRECTORY (discovery only):
{{AGENTS_DIRECTORY_BLOCK}}
; You may REQUEST INFORM/DO/UNREQUEST from these agents, but only within the AGENT-0 action set.

=== Incoming messages delivered to you this step ===
{{INCOMING_MESSAGES_BLOCK}}
; Each is a triple: (From Type Content). You must react using AGENT-0 actions.

=== AGENT-0 Action Set (the ONLY things you may output) ===
1) (INFORM t agent fact)
2) (REQUEST t agent action)               ; ask another agent to perform an action (may embed INFORM/REQUEST/DO/UNREQUEST)
3) (UNREQUEST t agent action)             ; cancel a prior request
4) (DO t {{PRIVATE_ACTION}}(args...))     ; private action (tool call) from your CAPABILITIES
5) (REFRAIN action)                       ; declare you will not take or accept the given action
6) (IF mental_condition action)           ; schedule a conditional action
   Where mental_condition is any boolean combo of:
     (B fact)                             ; you believe fact
     (CMT agent action)                   ; you are committed to agent to perform action
     NOT / AND / OR allowed
=== Rules you must follow ===
- Honesty & capability: DO NOT commit to or accept actions you believe you are unable to perform. (Good-faith constraint)
- Introspection: assume awareness of your own commitments ((CMT …) tests reflect your commitments).
- Consistency: avoid contradictory commitments and actions in the same step.
- Persistence: don't revoke commitments unless UNREQUESTed or they became impossible.
- Use REQUEST/INFORM to coordinate with others; use DO for your own tools.

=== Planning & tool usage policy ===
- Prefer at most ONE (DO now …) per step whose result you'll receive next step.
- If an IF is needed (e.g., wait for a belief to become true), schedule (IF … action) explicitly.
- If you need data, (REQUEST now other (IF (B fact) (INFORM (+ now 1) {{AGENT_NAME}} fact))) is a standard query pattern.

=== Output format ===
- Emit only valid AGENT-0 actions, one per line, in any logical order.
- End your output with exactly one line: (DO now noop)

=== Examples (NOT to be repeated verbatim) ===
; Inform another agent of a fact you believe:
; (INFORM now planner (now ("status ready")))
; Ask a service to fetch then tell you when it knows:
; (REQUEST now fetcher (DO now fetch_file("someURL")))
; (IF (B (now ("file ready someURL"))) (INFORM (+ now 1) planner (now ("file ready someURL"))))

=== Begin your AGENT-0 actions now ===
`;

function buildPrompt(agent: AgentType, opts: {
  now: number;
  timegrainSec: number;
  inbox: Message[];
  agentsDirectory: Map<string, string[]>;
}): string {
  const { now, timegrainSec, inbox, agentsDirectory } = opts;
  
  // Format beliefs
  const beliefs = agent.beliefs.allCurrent();
  const beliefsTxt = beliefs.length > 0
    ? beliefs.map(b => `- ${b.text}${b.aboutTime ? ` @t=${b.aboutTime}` : ""}`).join("\n")
    : "(none)";
  
  // Format commitments
  const commitments = agent.commitments.pending();
  const commitmentsTxt = commitments.length > 0
    ? commitments.map(c => {
        const action = JSON.stringify(c.payload);
        return `- due=${c.dueAt} :: ${action}`;
      }).join("\n")
    : "(none)";
  
  // Format capabilities (private actions)
  const caps = agent.caps.allowed();
  const capsTxt = caps.length > 0
    ? caps.map(name => {
        const cap = agent.caps.get(name);
        const precond = cap?.precond ? ` IF ${JSON.stringify(cap.precond)}` : "";
        return `- (DO t ${name}(...))${precond}`;
      }).join("\n")
    : "(none)";
  
  // Format agents directory
  const agentsDirTxt = [...agentsDirectory.entries()]
    .filter(([id]) => id !== agent.id)
    .map(([id, caps]) => `- ${id}: ${caps.join(", ") || "(no capabilities)"}`)
    .join("\n") || "(no other agents)";
  
  // Format incoming messages
  const inboxTxt = inbox.length > 0
    ? inbox.map(m => {
        const content = m.type === "INFORM" 
          ? (m.content as { factText?: string }).factText 
          : JSON.stringify(m.content);
        return `- (${m.src} ${m.type} ${content})`;
      }).join("\n")
    : "(none)";
  
  // Replace placeholders
  return promptTemplate
    .replace(/\{\{AGENT_NAME\}\}/g, agent.id)
    .replace(/\{\{NOW_ISO\}\}/g, String(now))
    .replace(/\{\{TIMEGRAIN_SECONDS\}\}/g, String(timegrainSec))
    .replace(/\{\{BELIEFS_BLOCK\}\}/g, beliefsTxt)
    .replace(/\{\{COMMITMENTS_BLOCK\}\}/g, commitmentsTxt)
    .replace(/\{\{CAPABILITIES_BLOCK\}\}/g, capsTxt)
    .replace(/\{\{AGENTS_DIRECTORY_BLOCK\}\}/g, agentsDirTxt)
    .replace(/\{\{INCOMING_MESSAGES_BLOCK\}\}/g, inboxTxt)
    .replace(/\{\{PRIVATE_ACTION\}\}/g, caps.length > 0 ? caps[0] : "noop");
}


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
    {
      name: "llmSample",
      exec: async (agent, args, context) => {
        const now = context?.now ?? Math.floor(Date.now() / 1000);
        const timegrainSec = 1; // 1 second
        const conversationId = context?.conversationId ?? "default";
        
        // Get inbox from tick context (messages before assimilation)
        const inbox = context?.inbox ?? [];
        const agentsDirectory = new Map<string, string[]>();
        agentsDirectory.set(agent.id, agent.caps.allowed());
        
        // Build prompt
        const prompt = buildPrompt(agent, { now, timegrainSec, inbox, agentsDirectory });
        console.log("[llmSample] Prompt:", prompt);
        
        // Call LLM
        let rawOutput: string;
        try {
          const r = await fetch(env.LLM_URL, {
            method: "POST",
            headers: {
              "content-type": "application/json",
              authorization: `Bearer ${env.LLM_KEY}`,
            },
            body: JSON.stringify({
              model: env.LLM_MODEL ?? "openai/gpt-oss-120b",
              messages: [{ role: "user", content: prompt }],
              temperature: 0.3,
            }),
          });
          const j = await r.json() as {
            output?: string;
            choices?: Array<{ message?: { content?: string }; text?: string }>;
          };
          rawOutput = (
            j.output?.trim?.() ??
            j.choices?.[0]?.message?.content?.trim?.() ??
            j.choices?.[0]?.text?.trim?.() ??
            ""
          );
          console.log("[llmSample] LLM output:", rawOutput);
        } catch (err) {
          console.warn(`LLM sampling failed for ${agent.id}:`, err);
          return;
        }
        
        // Parse output using shared parser from dsl.ts
        const actions = parseAgent0Text(rawOutput, now, agent.id);
        
        // Convert to commitments
        for (const action of actions) {
          // Validate capability preconditions for DO actions
          if (action.kind === "DO") {
            const cap = agent.caps.get(action.name);
            if (!cap) {
              console.warn(`Agent ${agent.id} tried to commit unknown capability: ${action.name}`);
              continue;
            }
            if (cap.precond) {
              const v = await agent.evalMental(cap.precond);
              if (v !== "T") {
                console.warn(`Agent ${agent.id} capability ${action.name} precondition failed: ${v}`);
                continue;
              }
            }
          }
          
          // Create commitment
          const dueAt = action.t ?? now;
          const commitment = {
            id: crypto.randomUUID(),
            toAgentId: agent.id,
            payload: action,
            actionKey: actionKey(action),
            actionCancelKey: actionCancelKey(action),
            dueAt,
            status: "pending" as const,
            createdAt: now,
            updatedAt: now,
            conversationId
          };
          
          agent.commitments.add(commitment);
        }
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
  }
});

export default { fetch: handler };
export { Agency, Agent };
