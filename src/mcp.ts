import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import type { Env } from "./types";

export class FlowBotMcpClient {
  private client: Client;
  private transport: StreamableHTTPClientTransport;
  private connected = false;

  constructor(private env: Env, private accessToken: string) {
    this.client = new Client({ name: "flowbot-sidekick", version: "0.1.0" }, { capabilities: {} });
    this.transport = new StreamableHTTPClientTransport(new URL(env.FLOWBOT_MCP_URL || "https://flochatbot.com/mcp"), {
      requestInit: { headers: { Authorization: `Bearer ${accessToken}` } },
    });
  }

  async connect(): Promise<void> {
    if (!this.connected) {
      await this.client.connect(this.transport);
      this.connected = true;
    }
  }

  async listTools() {
    await this.connect();
    return this.client.listTools();
  }

  async callTool(name: string, args: Record<string, unknown>) {
    await this.connect();
    return this.client.callTool({ name, arguments: args });
  }

  async close(): Promise<void> {
    if (this.connected) await this.transport.close();
    this.connected = false;
  }
}
