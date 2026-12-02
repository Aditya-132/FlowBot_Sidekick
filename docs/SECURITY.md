# Security Model

- Browser clients must call the FlowBot Vercel backend; never expose Sidekick service secrets or MCP bearer tokens.
- Each Worker request is bound to a FlowBot user by a short-lived HMAC assertion.
- The delegated MCP token must belong to the same FlowBot user and must be short-lived/revocable.
- FlowBot MCP enforces ownership for every bot operation. Sidekick must not treat an arbitrary bot ID as authorization.
- Workflow updates require an explicit confirmation in the current conversation and should be previewed by FlowBot UI.
- New bots are drafts. Sidekick must never activate a bot or send a real WhatsApp message.
- GitHub webhook requests are verified against the raw request body with HMAC-SHA256.
- GitHub indexing reads public source only and never executes repository code.
- Never log prompts containing credentials, MCP bearer tokens, or full private customer data.
- Apply request size, history size, tool iteration and response-size limits.
- The current worker CORS policy is intentionally limited to the FlowBot production origin; configure preview origins explicitly for development.
