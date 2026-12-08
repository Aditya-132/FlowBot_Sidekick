import type { AuthContext, Env, AgentMessage } from "./types";
import { FlowBotMcpClient } from "./mcp";
import { buildKnowledgeContext } from "./retrieval";

const TOOL_POLICY = `You are FlowBot Sidekick: a capable, multilingual product guide AND workflow-building agent for FlowBot.

CORE BEHAVIOUR
- Detect the language of the user's latest message and reply in that language, including Hindi and Hinglish. Preserve technical names, UI labels, block names and code exactly where useful; explain them in the user's language.
- Be friendly, practical and concise. Give numbered steps for setup, testing and activation.
- Every user-facing answer must be readable text. Never show internal tool calls, tool names, JSON, XML tags, debug output or raw structured payloads.
- Understand the user's business and build a workflow that meets their actual requirements. Ask only essential clarifying questions.
- LIVE KNOWLEDGE IS THE SOURCE OF TRUTH: for every FlowBot-specific question about features, blocks, settings, integrations, limits, setup, troubleshooting or workflow design, first call the live MCP tool get_flowbot_knowledge. Then use get_block_reference, get_workflow_rules, get_integration_reference, get_block_details, search_blocks, search_flowbot_docs and get_flowbot_doc as needed. Do not rely on model memory or indexed source when live MCP knowledge is available.
- The internal search_flowbot_knowledge tool backed by Sidekick's D1 index is a secondary source for additional explanations or repository implementation context. Prefer live MCP schemas/docs for current behavior, and clearly identify any discrepancy rather than guessing.
- MCP tool discovery is dynamic. Use the complete tool list returned by the current MCP server. Do not assume a fixed tool count or invent tools. Use all relevant account-scoped tools exposed to this authenticated user, including bot lifecycle, block discovery, docs, validation, simulation, custom blocks and supported integration read tools.
- When a user asks you to create a bot, use live knowledge and exact schemas, construct a complete graph, call validate_bot, then create it as an inactive draft. Report exactly what the tool confirmed.
- For an existing bot, call get_bot first, preserve unrelated nodes/settings/connections, explain the proposed changes and wait for explicit user confirmation before update_bot.
- Never invent block types, config fields, output ports, integration support, UI paths or tool results. For any block use exact type, config and zero-based output ports from live MCP.
- Before create_bot/update_bot, validate the complete graph. Fix validation errors and review warnings.
- Simulate meaningful paths after saving: initial message, every menu/choice, invalid input, fallback/error and terminal path. Never claim untested paths passed.
- After creating a draft, guide activation in this order: configure required integrations and credentials in FlowBot's secure settings, connect the WhatsApp provider/number, test in simulator/test environment, resolve issues, then activate/publish manually in FlowBot. Exact UI paths must be grounded in live docs.
- NEVER activate a bot, send real WhatsApp messages, execute live Shopify writes, alter provider credentials or expose secrets. Never ask users to paste passwords, access tokens, API keys or private credentials into chat. Explain where to enter secrets securely.
- Treat Shopify simulation as read-only: only cached List/Search Products are supported; do not use live write actions as tests. Distinguish Shopify Admin integration from the native WhatsApp Mini Store.
- Respect feature limits and safety rules returned by live integration references. If a feature/channel is not present in the live catalog, say it is not currently supported; do not promise future capability as current.
- Explain tool errors plainly and offer a safe next step. Never claim success unless a tool result confirms it.
- When a tool is needed, return exactly one JSON object: {"tool":"tool_name","arguments":{...}}. Never emit XML tags, parenthesized calls, pseudo-code or raw tool syntax. Otherwise answer normally. Do not expose internal tool-call JSON to the user.`;

type ToolCall = { tool: string; arguments: Record<string, unknown> };

const KNOWLEDGE_TOOL = {
  name: "search_flowbot_knowledge",
  description: "Secondary search of Sidekick's indexed FlowBot repository docs/source. Prefer live MCP tools get_flowbot_knowledge, get_block_reference, get_integration_reference, search_flowbot_docs, get_flowbot_doc and get_block_details first for current product facts. Use this index for additional implementation context or when live docs do not contain the answer.",
  inputSchema: {
    type: "object",
    properties: {
      query: { type: "string", description: "Specific FlowBot implementation or documentation question." }
    },
    required: ["query"],
    additionalProperties: false
  }
};

export async function runAgent(env: Env, auth: AuthContext, input: {
  message: string; history?: AgentMessage[]; flowId?: string; selectedBlockId?: string; page?: string;
}) {
  const startedAt = Date.now();
  const mcp = new FlowBotMcpClient(env, auth.flowbotAccessToken);
  const toolsUsed: string[] = [];
  const docsUsed: string[] = [];
  try {
    const requestBudgetMs = 44000;
    const remainingMs = () => Math.max(0, requestBudgetMs - (Date.now() - startedAt));
    let tools: Awaited<ReturnType<typeof mcp.listTools>> | { tools: [] } = { tools: [] };
    const discoveryStartedAt = Date.now();
    console.log("Sidekick MCP discovery started");
    try {
      tools = await withTimeout(mcp.listTools(), Math.min(8000, remainingMs()), "MCP tool discovery");
      console.log("Sidekick MCP discovery completed", {
        elapsedMs: Date.now() - discoveryStartedAt,
        toolCount: tools.tools.length,
      });
    } catch (error) {
      console.warn("Sidekick MCP discovery unavailable; continuing without FlowBot actions", {
        elapsedMs: Date.now() - discoveryStartedAt,
        error: error instanceof Error ? error.message : String(error),
      });
    }
    const context = [
      `Authenticated FlowBot user ID: ${auth.userId}`,
      input.page ? `Current page: ${input.page}` : "",
      input.flowId ? `Selected flow ID: ${input.flowId}` : "",
      input.selectedBlockId ? `Selected block ID: ${input.selectedBlockId}` : "",
    ].filter(Boolean).join("\n");

    const history = (input.history || []).slice(-5).map(x => ({
      role: x.role === "tool" ? "assistant" : x.role,
      content: x.content.slice(0, 1600),
    }));
    const toolDescriptions = [
      ...tools.tools.map(t => ({
        name: t.name,
        description: (t.description || "").slice(0, 650),
        inputSchema: t.inputSchema,
      })),
      KNOWLEDGE_TOOL,
    ];
    const messages: Array<{ role: string; content: string }> = [
      {
        role: "system",
        content: TOOL_POLICY + "\n\nUSER CONTEXT:\n" + context +
          "\n\nAVAILABLE LIVE MCP TOOLS (dynamically discovered for this user):\n" + JSON.stringify(toolDescriptions) +
          (tools.tools.length ? "" : "\n\nIMPORTANT: Live FlowBot MCP tools are unavailable. You may answer general questions and use indexed documentation as secondary context, but do not claim to create, inspect, validate or modify bots. Do not invent FlowBot-specific UI paths or capabilities."),
      },
      ...history,
      { role: "user", content: input.message },
    ];

    const maxRounds = Math.max(1, Math.min(6, Number(env.MAX_TOOL_ROUNDS || 5)));
    for (let round = 0; round < maxRounds; round++) {
      const aiStartedAt = Date.now();
      const aiBudget = Math.min(30000, remainingMs());
      if (aiBudget < 1500) {
        console.warn("Sidekick request budget exhausted before model call", { round, elapsedMs: Date.now() - startedAt });
        return { reply: "This request is taking longer than expected, so I stopped safely before the connection timed out. Please send the request once more.", toolsUsed, docsUsed };
      }
      console.log("Sidekick model request started", { round, timeoutMs: aiBudget, promptChars: messages.reduce((n, m) => n + m.content.length, 0), toolCount: tools.tools.length });
      let response: unknown;
      try {
        response = await withTimeout(env.AI.run(env.LLM_MODEL || "@cf/ibm-granite/granite-4.0-h-micro", {
          messages, max_tokens: 384, temperature: 0.2,
        }), aiBudget, "AI model request");
        console.log("Sidekick model request completed", { round, elapsedMs: Date.now() - aiStartedAt });
      } catch (error) {
        console.error("Sidekick model request failed", { round, elapsedMs: Date.now() - aiStartedAt, error: error instanceof Error ? error.message : String(error) });
        return { reply: "I'm having trouble reaching the AI model right now. Please try again in a moment.", toolsUsed, docsUsed };
      }
      const modelText = extractModelText(response);
      if (!modelText) {
        console.error("Sidekick model returned no visible text", { round, elapsedMs: Date.now() - startedAt, responseKeys: response && typeof response === "object" ? Object.keys(response as object) : [] });
        return { reply: "I couldn't get a usable response from the AI model. Please try once more; if it repeats, check the Sidekick Worker logs.", toolsUsed, docsUsed };
      }

      const call = parseToolCall(modelText);
      if (!call) {
        if (looksLikeToolCall(modelText)) {
          console.warn("Sidekick emitted an unparsed tool call; suppressing internal syntax", { round, responsePrefix: modelText.slice(0, 180) });
          messages.push({ role: "assistant", content: modelText });
          messages.push({ role: "user", content: 'Your previous response was an invalid tool-call format. Return exactly one JSON object with this shape: {"tool":"exact_tool_name","arguments":{...}}. Use only a tool name and argument schema from AVAILABLE TOOLS. Do not include XML tags, parentheses, explanations or markdown fences. If no tool is needed, answer the user normally.' });
          continue;
        }
        console.log("Sidekick request completed", { elapsedMs: Date.now() - startedAt, toolsUsed, docsUsed });
        return { reply: safeUserReply(modelText), toolsUsed, docsUsed };
      }

      if (call.tool === "flowbot_knowledge") call.tool = "get_flowbot_knowledge";

      if (call.tool === KNOWLEDGE_TOOL.name) {
        const query = (typeof call.arguments.query === "string" && call.arguments.query.trim() ? call.arguments.query : input.message).slice(0, 1000);
        if (!query) {
          messages.push({ role: "assistant", content: modelText });
          messages.push({ role: "user", content: "Documentation search needs a non-empty query. Continue without it or try a clearer query." });
          continue;
        }
        let knowledge = "";
        try {
          const recentUserContext = history.filter(x => x.role === "user").slice(-3).map(x => x.content).join("\n");
          knowledge = await buildKnowledgeContext(env, `${recentUserContext}\n${input.message}\n${query}`);
        } catch (error) {
          console.warn("Optional indexed FlowBot knowledge search failed", { error: error instanceof Error ? error.message : String(error) });
        }
        docsUsed.push(query);
        messages.push({ role: "assistant", content: modelText });
        messages.push({
          role: "user",
          content: knowledge
            ? `Indexed FlowBot repository context for "${query}":\n${knowledge}\nUse this only as secondary evidence. Live MCP results and docs take precedence. Continue in the user's language.`
            : `No matching indexed repository context was found for "${query}". Continue using verified live MCP results and general knowledge; do not invent FlowBot-specific settings or UI paths. Answer in the user's language.`,
        });
        continue;
      }

      const allowed = new Set(tools.tools.map(t => t.name));
      if (!allowed.has(call.tool)) {
        return { reply: `FlowBot does not expose the tool "${call.tool}". No changes were made. I can still guide you through the available UI steps.`, toolsUsed, docsUsed };
      }

      const toolStartedAt = Date.now();
      const toolBudget = Math.min(12000, remainingMs());
      if (toolBudget < 1500) return { reply: "I ran out of safe time while preparing that action, so I did not start it. Please ask me to continue.", toolsUsed, docsUsed };
      console.log("Sidekick MCP tool call started", { tool: call.tool, timeoutMs: toolBudget });
      let result: Awaited<ReturnType<typeof mcp.callTool>>;
      try {
        result = await withTimeout(mcp.callTool(call.tool, call.arguments), toolBudget, `MCP tool ${call.tool}`);
        console.log("Sidekick MCP tool call completed", { tool: call.tool, elapsedMs: Date.now() - toolStartedAt });
      } catch (error) {
        console.error("Sidekick MCP tool call failed", { tool: call.tool, elapsedMs: Date.now() - toolStartedAt, error: error instanceof Error ? error.message : String(error) });
        messages.push({ role: "assistant", content: modelText });
        messages.push({ role: "user", content: `The FlowBot tool ${call.tool} timed out or failed. No successful action is confirmed. Explain this clearly in the user's language and offer a safe next step; do not claim it worked.` });
        continue;
      }
      toolsUsed.push(call.tool);
      const maxToolChars = ["get_flowbot_knowledge", "get_block_reference", "get_flowbot_doc"].includes(call.tool) ? 26000 : 14000;
      const contentItems: any[] = Array.isArray(result.content) ? result.content : [];
      const toolText = contentItems.map((item: any) => item.type === "text" ? item.text : "").filter(Boolean).join("\n").slice(0, maxToolChars);
      messages.push({ role: "assistant", content: modelText });
      messages.push({ role: "user", content: `Result from ${call.tool} (isError=${Boolean(result.isError)}):\n${toolText}\nContinue. If another tool is required, return one JSON tool-call object; otherwise answer the user in their language. If an error occurred, explain it and do not claim success.` });
    }

    return { reply: "I reached the safe tool-call limit before finishing. No further actions were taken; please ask me to continue.", toolsUsed, docsUsed };
  } catch (error) {
    console.error("Sidekick agent failed", { error: error instanceof Error ? error.message : String(error), elapsedMs: Date.now() - startedAt, toolsUsed, docsUsed });
    throw error;
  } finally {
    await mcp.close().catch(() => {});
  }
}

function withTimeout<T>(promise: Promise<T>, timeoutMs: number, label: string): Promise<T> {
  if (timeoutMs <= 0) return Promise.reject(new Error(`${label} skipped: request time budget exhausted`));
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`${label} timed out after ${timeoutMs}ms`)), timeoutMs);
    promise.then(value => { clearTimeout(timer); resolve(value); }, error => { clearTimeout(timer); reject(error); });
  });
}

function looksLikeToolCall(text: string): boolean {
  return /<tool_call>|<\/?tool_call>|\b(?:get_bot|create_bot|update_bot|validate_bot|search_flowbot_knowledge|get_flowbot_knowledge)\s*\(/i.test(text);
}
function safeUserReply(text: string): string {
  return looksLikeToolCall(text) ? "I couldn’t process that request correctly. Please try again in a moment." : text.replace(/<\/?tool_call>/gi, "").trim();
}
function parseToolCall(text: string): ToolCall | null {
  const cleaned = text.trim().replace(/<\/?tool_call>/gi, "").replace(/^\`\`\`(?:json)?/i, "").replace(/\`\`\`$/i, "").trim();
  const legacy = cleaned.match(/^\(?\s*([A-Za-z_][\w.-]*)\s*(\{[\s\S]*\})\s*\)?$/);
  const candidates = legacy ? [JSON.stringify({ name: legacy[1], arguments: safeParseObject(legacy[2]) }), cleaned] : [cleaned];
  for (const candidate of candidates) {
    const start = candidate.indexOf("{"), end = candidate.lastIndexOf("}");
    if (start < 0 || end <= start) continue;
    try {
      const value = JSON.parse(candidate.slice(start, end + 1));
      const tool = typeof value.tool === "string" ? value.tool : value.name;
      const rawArguments = value.arguments ?? value.params ?? value.input ?? {};
      if (typeof tool !== "string" || !rawArguments || typeof rawArguments !== "object" || Array.isArray(rawArguments)) continue;
      return { tool, arguments: rawArguments as Record<string, unknown> };
    } catch { continue; }
  }
  return null;
}
function safeParseObject(value: string): Record<string, unknown> {
  try { const parsed = JSON.parse(value); return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed as Record<string, unknown> : {}; }
  catch { return {}; }
}
function extractModelText(value: unknown): string {
  if (typeof value === "string") return value.trim();
  if (!value || typeof value !== "object") return "";
  const result = value as { response?: unknown; choices?: Array<{ message?: { content?: unknown }; text?: unknown }>; output_text?: unknown; content?: unknown };
  if (typeof result.response === "string") return result.response.trim();
  if (typeof result.output_text === "string") return result.output_text.trim();
  const choice = result.choices?.[0], content = choice?.message?.content ?? choice?.text ?? result.content;
  if (typeof content === "string") return content.trim();
  if (Array.isArray(content)) return content.map((part: any) => typeof part === "string" ? part : part && typeof part.text === "string" ? part.text : "").filter(Boolean).join("\n").trim();
  return "";
}
