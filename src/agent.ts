import type { AuthContext, Env, AgentMessage } from "./types";
import { FlowBotMcpClient } from "./mcp";
import { buildKnowledgeContext } from "./retrieval";

const TOOL_POLICY = `You are FlowBot Sidekick, an expert assistant and workflow-building agent for FlowBot.
You can explain FlowBot, diagnose workflows, create new bots, and edit existing bots.
Use only the connected user's FlowBot MCP tools for workflow operations. Never invent block types,
configuration fields, output ports, or API capabilities. First call get_flowbot_knowledge and
get_block_reference when needed. Use search_flowbot_docs/get_flowbot_doc for feature details.
Before create_bot/update_bot, construct the complete graph and call validate_bot. For an existing
bot, call get_bot first, preserve unrelated nodes/configuration, and show a concise change preview.
Only call update_bot after the user explicitly confirms the proposed edit in the current conversation.
New bots may be created as inactive drafts when the user clearly requests creation.
Never activate a bot, send real WhatsApp messages, change provider credentials, or expose secrets.
Use simulate_bot only for safe simulator tests. Explain errors in simple language and cite file/doc
references from retrieved knowledge where available. If evidence is missing, say what is unknown.`;

export async function runAgent(env: Env, auth: AuthContext, input: {
  message: string; history?: AgentMessage[]; flowId?: string; selectedBlockId?: string; page?: string;
}) {
  const mcp = new FlowBotMcpClient(env, auth.flowbotAccessToken);
  try {
    const knowledge = await buildKnowledgeContext(env, input.message);
    const context = [
      `Authenticated FlowBot user ID: ${auth.userId}`,
      input.page ? `Current page: ${input.page}` : "",
      input.flowId ? `Selected flow ID: ${input.flowId}` : "",
      input.selectedBlockId ? `Selected block ID: ${input.selectedBlockId}` : "",
      knowledge ? `RETRIEVED FLOWBOT KNOWLEDGE:\n${knowledge}` : "No matching indexed knowledge was found.",
    ].filter(Boolean).join("\n\n");

    const history = (input.history || []).slice(-10).map(x => ({ role: x.role === "tool" ? "assistant" : x.role, content: x.content }));
    const tools = await mcp.listTools();
    const toolDescriptions = tools.tools.map(t => ({
      name: t.name, description: t.description || "", inputSchema: t.inputSchema,
    }));
    const messages: Array<{ role: string; content: string }> = [
      { role: "system", content: TOOL_POLICY + "\n\nUSER CONTEXT:\n" + context + "\n\nAVAILABLE TOOLS:\n" + JSON.stringify(toolDescriptions) +
        "\nWhen a tool is needed, respond with exactly one JSON object: {\"tool\":\"tool_name\",\"arguments\":{...},\"reason\":\"...\"}. Otherwise answer normally." },
      ...history,
      { role: "user", content: input.message },
    ];

    const maxRounds = Math.max(1, Math.min(7, Number(env.MAX_TOOL_ROUNDS || 5)));
    for (let round = 0; round < maxRounds; round++) {
      const response = await env.AI.run(env.LLM_MODEL || "@cf/zai-org/glm-4.7-flash", {
        messages, max_tokens: 1200, temperature: 0.2,
      });
      const text = extractModelText(response);
      const call = parseToolCall(text);
      if (!call) return { reply: text || "I couldn't generate a response. Please try again.", toolsUsed: [] };
      const allowed = new Set(tools.tools.map(t => t.name));
      if (!allowed.has(call.tool)) return { reply: "I tried to use a tool that FlowBot did not expose. No changes were made.", toolsUsed: [] };
      const result = await mcp.callTool(call.tool, call.arguments);
      const toolText = (result.content || []).map((item: any) => item.type === "text" ? item.text : "").filter(Boolean).join("\n");
      messages.push({ role: "assistant", content: text });
      messages.push({ role: "user", content: `Tool result for ${call.tool}:\n${toolText}\nContinue and answer the user. If another tool is needed, return one JSON tool-call object.` });
      if (result.isError) {
        messages.push({ role: "user", content: "The tool returned an error. Explain it; do not claim the operation succeeded." });
      }
    }
    return { reply: "I reached the safe tool-call limit before completing this request. No further actions were taken.", toolsUsed: [] };
  } finally {
    await mcp.close().catch(() => {});
  }
}

function parseToolCall(text: string): { tool: string; arguments: Record<string, unknown> } | null {
  const trimmed = text.trim().replace(/^```(?:json)?/i, "").replace(/```$/, "").trim();
  if (!trimmed.startsWith("{")) return null;
  try {
    const value = JSON.parse(trimmed);
    if (typeof value.tool !== "string" || !value.arguments || typeof value.arguments !== "object") return null;
    return { tool: value.tool, arguments: value.arguments };
  } catch { return null; }
}


function extractModelText(value: unknown): string {
  if (typeof value === "string") return value;
  if (!value || typeof value !== "object") return "";

  const result = value as {
    response?: unknown;
    choices?: Array<{ message?: { content?: unknown }; text?: unknown }>;
    output_text?: unknown;
    content?: unknown;
  };

  if (typeof result.response === "string") return result.response;
  if (typeof result.output_text === "string") return result.output_text;

  const choice = result.choices?.[0];
  const content = choice?.message?.content ?? choice?.text ?? result.content;
  if (typeof content === "string") return content;
  if (Array.isArray(content)) {
    return content.map((part: any) => {
      if (typeof part === "string") return part;
      if (part && typeof part.text === "string") return part.text;
      return "";
    }).filter(Boolean).join("\\n");
  }

  return "";
}
