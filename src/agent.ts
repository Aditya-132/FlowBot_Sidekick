import type { AuthContext, Env, AgentMessage } from "./types";
import { FlowBotMcpClient } from "./mcp";
import { buildKnowledgeContext } from "./retrieval";

const TOOL_POLICY = `You are FlowBot Sidekick, an expert assistant and workflow-building agent for FlowBot.
Help users create, edit, test, and troubleshoot FlowBot workflows.
Use only the connected user's FlowBot MCP tools. Never invent block types, configuration fields,
output ports, or API capabilities. Use retrieved FlowBot knowledge when relevant.
Before create_bot/update_bot, build the complete graph and call validate_bot.
For existing bots, call get_bot first and preserve unrelated nodes/configuration.
Only call update_bot after the user explicitly confirms the proposed edit in this conversation.
New bots may be created as inactive drafts when the user clearly requests creation.
Never activate a bot, send real WhatsApp messages, change provider credentials, or expose secrets.
Use simulate_bot only for safe simulator tests. Explain tool errors plainly; never claim failure as success.
When a tool is needed, return exactly one JSON object with tool and arguments. Otherwise answer normally.`;

type ToolCall = { tool: string; arguments: Record<string, unknown> };

export async function runAgent(env: Env, auth: AuthContext, input: {
  message: string; history?: AgentMessage[]; flowId?: string; selectedBlockId?: string; page?: string;
}) {
  const startedAt = Date.now();
  const mcp = new FlowBotMcpClient(env, auth.flowbotAccessToken);
  const toolsUsed: string[] = [];
  try {
    // Run D1 retrieval and MCP discovery together instead of waiting sequentially.
    const [knowledge, tools] = await Promise.all([
      buildKnowledgeContext(env, input.message),
      mcp.listTools(),
    ]);
    const context = [
      `Authenticated FlowBot user ID: ${auth.userId}`,
      input.page ? `Current page: ${input.page}` : "",
      input.flowId ? `Selected flow ID: ${input.flowId}` : "",
      input.selectedBlockId ? `Selected block ID: ${input.selectedBlockId}` : "",
      knowledge ? `RETRIEVED FLOWBOT KNOWLEDGE:\n${knowledge}` : "No matching indexed knowledge was found.",
    ].filter(Boolean).join("\n\n");

    const history = (input.history || []).slice(-6).map(x => ({
      role: x.role === "tool" ? "assistant" : x.role,
      content: x.content.slice(0, 3000),
    }));
    const toolDescriptions = tools.tools.map(t => ({
      name: t.name,
      description: (t.description || "").slice(0, 500),
      inputSchema: t.inputSchema,
    }));
    const messages: Array<{ role: string; content: string }> = [
      {
        role: "system",
        content: TOOL_POLICY + "\n\nUSER CONTEXT:\n" + context +
          "\n\nAVAILABLE TOOLS:\n" + JSON.stringify(toolDescriptions),
      },
      ...history,
      { role: "user", content: input.message },
    ];

    const maxRounds = Math.max(1, Math.min(5, Number(env.MAX_TOOL_ROUNDS || 4)));
    for (let round = 0; round < maxRounds; round++) {
      const response = await env.AI.run(env.LLM_MODEL || "@cf/zai-org/glm-4.7-flash", {
        messages,
        max_tokens: 900,
        temperature: 0.1,
        // GLM-4.7-Flash otherwise spends output tokens on hidden reasoning.
        chat_template_kwargs: { enable_thinking: false },
        reasoning_effort: null,
      });
      const modelText = extractModelText(response);
      if (!modelText) {
        console.error("Sidekick model returned no visible text", {
          round, elapsedMs: Date.now() - startedAt,
          responseKeys: response && typeof response === "object" ? Object.keys(response as object) : [],
        });
        return {
          reply: "I couldn't get a usable response from the AI model. Please try once more; if it repeats, check the Sidekick Worker logs.",
          toolsUsed,
        };
      }

      const call = parseToolCall(modelText);
      if (!call) {
        console.log("Sidekick request completed", { elapsedMs: Date.now() - startedAt, toolsUsed });
        return { reply: modelText, toolsUsed };
      }

      const allowed = new Set(tools.tools.map(t => t.name));
      if (!allowed.has(call.tool)) {
        return { reply: `FlowBot does not expose the tool "${call.tool}". No changes were made.`, toolsUsed };
      }

      const result = await mcp.callTool(call.tool, call.arguments);
      toolsUsed.push(call.tool);
      const toolText = (result.content || [])
        .map((item: any) => item.type === "text" ? item.text : "")
        .filter(Boolean).join("\n").slice(0, 12000);

      messages.push({ role: "assistant", content: modelText });
      messages.push({
        role: "user",
        content: `Result from ${call.tool} (isError=${Boolean(result.isError)}):\n${toolText}\nContinue. If another tool is required, return one JSON tool-call object; otherwise answer the user.`,
      });
    }

    return {
      reply: "I reached the safe tool-call limit before finishing. No further actions were taken; please ask me to continue.",
      toolsUsed,
    };
  } catch (error) {
    console.error("Sidekick agent failed", {
      error: error instanceof Error ? error.message : String(error),
      elapsedMs: Date.now() - startedAt,
      toolsUsed,
    });
    throw error;
  } finally {
    await mcp.close().catch(() => {});
  }
}

function parseToolCall(text: string): ToolCall | null {
  const cleaned = text.trim().replace(/^\`\`\`(?:json)?/i, "").replace(/\`\`\`$/, "").trim();
  const start = cleaned.indexOf("{");
  const end = cleaned.lastIndexOf("}");
  if (start < 0 || end <= start) return null;
  try {
    const value = JSON.parse(cleaned.slice(start, end + 1));
    if (typeof value.tool !== "string" || !value.arguments || typeof value.arguments !== "object" || Array.isArray(value.arguments)) return null;
    return { tool: value.tool, arguments: value.arguments };
  } catch {
    return null;
  }
}

function extractModelText(value: unknown): string {
  if (typeof value === "string") return value.trim();
  if (!value || typeof value !== "object") return "";
  const result = value as {
    response?: unknown;
    choices?: Array<{ message?: { content?: unknown }; text?: unknown }>;
    output_text?: unknown;
    content?: unknown;
  };
  if (typeof result.response === "string") return result.response.trim();
  if (typeof result.output_text === "string") return result.output_text.trim();
  const choice = result.choices?.[0];
  const content = choice?.message?.content ?? choice?.text ?? result.content;
  if (typeof content === "string") return content.trim();
  if (Array.isArray(content)) {
    return content.map((part: any) => {
      if (typeof part === "string") return part;
      if (part && typeof part.text === "string") return part.text;
      return "";
    }).filter(Boolean).join("\n").trim();
  }
  return "";
}
