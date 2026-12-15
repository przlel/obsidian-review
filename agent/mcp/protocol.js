// MCP protocol layer (JSON-RPC 2.0), independent of the transport.
const SUPPORTED_VERSIONS = ['2025-06-18', '2025-03-26', '2024-11-05'];

class ToolError extends Error {}

function ok(id, result) { return { jsonrpc: '2.0', id, result }; }
function fail(id, code, message) { return { jsonrpc: '2.0', id, error: { code, message } }; }

// createServer({ name, version, tools, ctx }) -> { handle(msg) -> response | null | Promise }.
// Throws on two tools with the same name.
function createServer({ name, version, tools, ctx }) {
  const byName = new Map();
  for (const t of tools || []) {
    if (byName.has(t.name)) throw new Error(`duplicate tool name: ${t.name}`);
    byName.set(t.name, t);
  }

  async function callTool(params) {
    const tool = byName.get(params && params.name);
    if (!tool) return { error: [-32602, 'Unknown tool: ' + (params && params.name)] };
    try {
      const text = await tool.run((params && params.arguments) || {}, ctx);
      return { result: { content: [{ type: 'text', text: String(text) }] } };
    } catch (e) {
      if (!(e instanceof ToolError)) console.error(e && e.stack || e);
      return { result: { content: [{ type: 'text', text: (e && e.message) || String(e) }], isError: true } };
    }
  }

  async function handle(msg) {
    if (!msg || typeof msg !== 'object' || Array.isArray(msg) || typeof msg.method !== 'string') {
      return fail(msg && msg.id !== undefined ? msg.id : null, -32600, 'Invalid request');
    }
    const isNotification = msg.id === undefined || msg.id === null;
    const id = isNotification ? null : msg.id;
    if (isNotification) return null;
    switch (msg.method) {
      case 'initialize': {
        const asked = msg.params && msg.params.protocolVersion;
        return ok(id, {
          protocolVersion: SUPPORTED_VERSIONS.includes(asked) ? asked : SUPPORTED_VERSIONS[0],
          capabilities: { tools: {} },
          serverInfo: { name, version },
        });
      }
      case 'ping': return ok(id, {});
      case 'tools/list':
        return ok(id, { tools: [...byName.values()].map(t => ({ name: t.name, description: t.description, inputSchema: t.inputSchema })) });
      case 'tools/call': {
        const r = await callTool(msg.params);
        return r.error ? fail(id, r.error[0], r.error[1]) : ok(id, r.result);
      }
      default: return fail(id, -32601, 'Method not found: ' + msg.method);
    }
  }

  return { handle };
}

module.exports = { createServer, ToolError, SUPPORTED_VERSIONS };
