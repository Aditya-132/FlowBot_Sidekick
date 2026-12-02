import type { Env } from "./types";
import { authenticate, verifyGitHubSignature } from "./auth";
import { runAgent } from "./agent";
import { syncRepository } from "./github-sync";

const json = (data: unknown, status = 200) => new Response(JSON.stringify(data), {
  status, headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" },
});
const corsHeaders = {
  "access-control-allow-origin": "https://flochatbot.com",
  "access-control-allow-methods": "POST,GET,OPTIONS",
  "access-control-allow-headers": "authorization,content-type,x-github-event,x-hub-signature-256",
  "vary": "Origin",
};

export default {
  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    const url = new URL(request.url);
    if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: corsHeaders });
    if (url.pathname === "/health" && request.method === "GET") {
      const state = await env.DB.prepare("SELECT indexed_commit,last_success_at,last_error FROM sync_state WHERE id=1").first();
      return json({ ok: true, service: "flowbot-sidekick", knowledge: state }, 200);
    }

    if (url.pathname === "/webhooks/github" && request.method === "POST") {
      const raw = await request.text();
      const signature = request.headers.get("x-hub-signature-256") || "";
      if (!await verifyGitHubSignature(raw, signature, env.GITHUB_WEBHOOK_SECRET)) return json({ error: "Invalid webhook signature" }, 401);
      const event = request.headers.get("x-github-event");
      const payload = JSON.parse(raw);
      if (event !== "push" || payload.repository?.full_name !== "Aditya-132/flowbot" || payload.ref !== "refs/heads/main")
        return json({ ok: true, ignored: true });
      if (!payload.after || payload.deleted) return json({ ok: true, ignored: true });
      // Acknowledge GitHub immediately; run repository indexing after the response.
      ctx.waitUntil(
        syncRepository(env, payload.after).catch(async (error) => {
          const message = error instanceof Error ? error.message.slice(0, 500) : "unknown error";
          await env.DB.prepare("UPDATE sync_state SET last_error=? WHERE id=1").bind(message).run().catch(() => {});
        })
      );
      return json({ ok: true, queued: true, commit: payload.after }, 202);
    }

    if (url.pathname === "/v1/chat" && request.method === "POST") {
      const auth = await authenticate(request, env);
      if (!auth) return json({ error: "Unauthorized" }, 401);
      try {
        const body = await request.json() as {
          message?: string; history?: Array<{role:"user"|"assistant"|"tool";content:string}>;
          flowId?: string; selectedBlockId?: string; page?: string;
        };
        const message = String(body.message || "").trim();
        if (!message || message.length > 6000) return json({ error: "Message must contain 1-6000 characters." }, 400);
        const result = await runAgent(env, auth, {
          message, history: Array.isArray(body.history) ? body.history.slice(-10) : [],
          flowId: body.flowId, selectedBlockId: body.selectedBlockId, page: body.page,
        });
        const reply = typeof result.reply === "string" ? result.reply : "";
        const hasInternalSyntax = /<\\/?tool_call\\b|\\b(?:get_flowbot_knowledge|search_flowbot_knowledge|get_bot|create_bot|update_bot|validate_bot)\\s*\\(/i.test(reply);
        return json({
          ...result,
          reply: hasInternalSyntax
            ? "I couldn’t process that request correctly. Please try again in a moment."
            : reply.replace(/<\\/?tool_call\\b[^>]*>/gi, "").trim(),
        });
      } catch (error) {
        return json({ error: error instanceof Error ? error.message : "Agent request failed" }, 502);
      }
    }

    if (url.pathname === "/v1/knowledge/status" && request.method === "GET") {
      if (!await authenticate(request, env)) return json({ error: "Unauthorized" }, 401);
      const state = await env.DB.prepare("SELECT indexed_commit,last_success_at,last_error FROM sync_state WHERE id=1").first();
      const count = await env.DB.prepare("SELECT COUNT(*) AS count FROM knowledge_documents").first();
      return json({ ...state, indexedFiles: count?.count || 0 });
    }
    return json({ error: "Not found" }, 404);
  },
};
