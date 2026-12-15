#!/usr/bin/env node
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { createMcpServer } from "./server.js";

async function main(): Promise<void> {
  const server = createMcpServer();
  const transport = new StdioServerTransport();
  await server.connect(transport);
}

main().catch((error: unknown) => {
  // Never use console.log or stdout here: stdout is reserved for JSON-RPC.
  console.error("t3-learnharness-mcp fatal error:", error);
  process.exit(1);
});
