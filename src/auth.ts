import type { AuthContext, Env } from "./types";

const encoder = new TextEncoder();

function toBase64Url(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/=/g, "").replace(/\\+/g, "-").replace(/\\//g, "_");
}

async function hmac(secret: string, value: string): Promise<string> {
  const key = await crypto.subtle.importKey(
    "raw", encoder.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]
  );
  return toBase64Url(new Uint8Array(await crypto.subtle.sign("HMAC", key, encoder.encode(value))));
}

/**
 * FlowBot's Vercel backend signs a short-lived assertion:
 * base64url(JSON({sub, exp, flowbotAccessToken})) + "." + HMAC-SHA256(payload).
 * The browser must never receive the assertion or the MCP access token.
 */
export async function authenticate(request: Request, env: Env): Promise<AuthContext | null> {
  const header = request.headers.get("authorization") || "";
  if (!header.startsWith("Bearer ") || !env.SIDECAR_SERVICE_SECRET) return null;
  const token = header.slice(7);
  const parts = token.split(".");
  if (parts.length !== 2) return null;
  const expected = await hmac(env.SIDECAR_SERVICE_SECRET, parts[0]);
  if (!constantTimeEqual(parts[1], expected)) return null;
  try {
    const payload = JSON.parse(atob(parts[0].replace(/-/g, "+").replace(/_/g, "/"))) as {
      sub?: string; exp?: number; flowbotAccessToken?: string;
    };
    if (!payload.sub || !payload.exp || payload.exp <= Math.floor(Date.now() / 1000)) return null;
    if (!payload.flowbotAccessToken || !/^(fbo_|fbm_)/.test(payload.flowbotAccessToken)) return null;
    return { userId: payload.sub, flowbotAccessToken: payload.flowbotAccessToken };
  } catch {
    return null;
  }
}

function constantTimeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

export async function verifyGitHubSignature(rawBody: string, signature: string, secret: string): Promise<boolean> {
  if (!signature.startsWith("sha256=") || !secret) return false;
  const expected = "sha256=" + await hmacHex(secret, rawBody);
  return constantTimeEqual(signature, expected);
}

async function hmacHex(secret: string, value: string): Promise<string> {
  const key = await crypto.subtle.importKey("raw", encoder.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const bytes = new Uint8Array(await crypto.subtle.sign("HMAC", key, encoder.encode(value)));
  return Array.from(bytes, b => b.toString(16).padStart(2, "0")).join("");
}
