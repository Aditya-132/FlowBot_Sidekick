export interface Env {
  DB: D1Database;
  AI: Ai;
  SIDECAR_SERVICE_SECRET: string;
  GITHUB_WEBHOOK_SECRET: string;
  FLOWBOT_MCP_URL: string;
  LLM_MODEL?: string;
  EMBEDDING_MODEL?: string;
  MAX_TOOL_ROUNDS?: string;
  MAX_CONTEXT_CHARS?: string;
  GITHUB_REPOSITORY?: string;
}

export interface AuthContext {
  userId: string;
  flowbotAccessToken: string;
}

export interface RetrievedDocument {
  id: string;
  sourcePath: string;
  title: string;
  category: string;
  content: string;
  score: number;
}

export interface AgentMessage {
  role: "user" | "assistant" | "tool";
  content: string;
}
