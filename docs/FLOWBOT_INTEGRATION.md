# FlowBot Integration Contract

This document is the contract for the later UI/API work in the FlowBot repository. Do not implement the Sidekick UI here.

## Required Vercel gateway

The browser calls the existing FlowBot backend, not the Cloudflare Worker directly.

Suggested endpoint:
- `POST /api/sidekick/chat`

The FlowBot backend must:
1. Require the existing FlowBot session authentication.
2. Resolve the current user's own OAuth/MCP access token. The current MCP implementation scopes each token to one FlowBot account.
3. Create a short-lived HMAC assertion using the shared secret.
4. Forward message, bounded conversation history and safe editor context to the Worker.
5. Return the Worker response without exposing the delegated MCP token or service secret.

Assertion payload:
```json
{
  "sub": "<FlowBot user id>",
  "exp": 1893456000,
  "flowbotAccessToken": "<short-lived user-scoped fbo_ OAuth access token>"
}
```

Signature:
`base64url(JSON payload) + "." + base64url(HMAC-SHA256(secret, encodedPayload))`

Use a maximum assertion lifetime of 60 seconds. Prefer a nonce/request ID if replay protection is added. Never accept a user ID or MCP token from an untrusted browser field.

## Chat request

```json
{
  "message": "Build a lead qualification WhatsApp bot",
  "history": [{"role":"user","content":"..."}],
  "flowId": null,
  "selectedBlockId": null,
  "page": "builder"
}
```

## Future UI contract

FlowBot owns the floating Sidekick launcher and panel. It sends only necessary context: page, selected flow ID, selected block ID/type and execution ID. FlowBot owns workflow preview/approval UI. The agent must not bypass FlowBot's existing ownership checks.

## Required follow-up FlowBot work

- Implement an authenticated Vercel gateway to the Worker.
- Provide delegated user-scoped MCP access token resolution. If no reusable access token is available, add a narrowly scoped token exchange or backend-to-backend MCP authorization path; do not use a shared user token.
- Add Sidekick UI inside the existing FlowBot frontend.
- Add a sanitized execution-trace read tool/API for production Error Doctor.
- Add version-aware update/rollback semantics to MCP update_bot if not already guaranteed by the persistence layer.
