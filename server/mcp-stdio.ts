// Runs the Bropilot live-data tools as an MCP server over stdio: `npm run mcp`.
// Register it in any MCP client, for example in VS Code `.vscode/mcp.json`:
//   { "servers": { "bropilot": { "command": "npx", "args": ["tsx", "server/mcp-stdio.ts"] } } }
// stdout carries the protocol, so nothing else may write to it.
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { createMcpServer } from "./mcp.js";

await createMcpServer("stdio").connect(new StdioServerTransport());
console.error("bropilot MCP server running on stdio");
