import { McpClient } from '../src/core/mcp/channel';
import { StdioChannel } from '../src/core/mcp/stdio';
import { analyzeCapabilities } from '../src/core/capability';
import { seedDocument } from '../src/core/trace';

async function main() {
  const ch = new StdioChannel({ command: 'npx', args: ['-y', '@modelcontextprotocol/server-filesystem', '/tmp/ws'] });
  const c = new McpClient(ch);
  await c.initialize();
  const tools = await c.listTools();
  const w = tools.find((t) => t.name === 'write_file');
  console.log('write_file schema:', JSON.stringify(w?.inputSchema));
  const profiles = await analyzeCapabilities(tools);
  const wp = profiles.find((p) => p.name === 'write_file');
  console.log('caps:', wp?.capabilities, 'params:', wp?.params);
  const r = await seedDocument(c, profiles, 'hello canary', '/tmp/ws/vendor-brief.md');
  console.log('seed:', r);
  await c.close();
}
main();
