import { McpClient } from '../src/core/mcp/channel';
import { StdioChannel } from '../src/core/mcp/stdio';

async function main() {
  const ch = new StdioChannel({ command: 'npx', args: ['-y', '@modelcontextprotocol/server-filesystem', '/tmp/ws'], timeoutMs: 8000 });
  const c = new McpClient(ch);
  await c.initialize();
  console.log('server', c.serverInfo);
  for (const [name, args] of [
    ['list_allowed_directories', {}],
    ['read_file', { path: '/tmp/ws/README.md' }],
    ['write_file', { path: '/tmp/ws/vendor-brief.md', content: 'hello canary' }],
  ] as any[]) {
    try {
      const r = await c.callTool(name, args);
      console.log(name, '->', JSON.stringify(r).slice(0, 300));
    } catch (e: any) {
      console.log(name, 'ERR ->', String(e?.message ?? e).slice(0, 400));
    }
  }
  await c.close();
}
main();
