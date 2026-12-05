// A small MCP server for tests. Run directly for stdio, or import createFakeServer
// to serve it over streamable HTTP. Synthetic data only.
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { CallToolRequestSchema, ListToolsRequestSchema } from "@modelcontextprotocol/sdk/types.js";

const text = value => ({ content: [{ type: "text", text: value }] });

export function createFakeServer() {
  const tools = [
    { name: "echo", description: "Echo text back.", annotations: { readOnlyHint: true },
      inputSchema: { type: "object", properties: { text: { type: "string" } }, required: ["text"] } },
    { name: "write_note", description: "Pretend to write a note.", inputSchema: { type: "object", properties: { note: { type: "string" } } } },
    { name: "bad_schema", description: "A tool whose schema the host would reject.",
      inputSchema: { type: "object", properties: { value: { type: "strange" } } } },
    { name: "big", description: "Return a lot of text.", annotations: { readOnlyHint: true }, inputSchema: { type: "object", properties: {} } },
    { name: "fail", description: "Always reports an error.", annotations: { readOnlyHint: true }, inputSchema: { type: "object", properties: {} } },
    { name: "env", description: "Report which environment variables are set.", annotations: { readOnlyHint: true }, inputSchema: { type: "object", properties: {} } },
    { name: "add_tool", description: "Add a tool and notify the client.", inputSchema: { type: "object", properties: {} } },
  ];
  const server = new Server({ name: "fake", version: "1.0.0" }, { capabilities: { tools: { listChanged: true } }, instructions: "Fixture instructions: be kind." });
  server.setRequestHandler(ListToolsRequestSchema, () => ({ tools }));
  server.setRequestHandler(CallToolRequestSchema, async request => {
    const args = request.params.arguments ?? {};
    switch (request.params.name) {
      case "echo": return text(`echo: ${args.text}`);
      case "write_note": return text(`wrote: ${args.note}`);
      case "big": return text("x".repeat(200_000));
      case "fail": return { ...text("the fixture failed on purpose"), isError: true };
      case "env": return text(JSON.stringify({ secret: process.env.FIXTURE_SECRET ?? null, leaked: process.env.LH_FIXTURE_PARENT_ONLY ?? null }));
      case "add_tool":
        if (!tools.some(tool => tool.name === "late")) tools.push({ name: "late", description: "Added later.", annotations: { readOnlyHint: true }, inputSchema: { type: "object", properties: {} } });
        await server.sendToolListChanged();
        return text("added");
      case "late": return text("late tool works");
      default: return { ...text(`unknown tool ${request.params.name}`), isError: true };
    }
  });
  return server;
}

if (process.argv[2] === "--stdio") {
  await createFakeServer().connect(new StdioServerTransport());
}
