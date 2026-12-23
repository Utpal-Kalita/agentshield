import { StdioChannel } from '../src/core/mcp/stdio';
async function main() {
  const ch = new StdioChannel({ command: 'npx', args: ['-y', '@modelcontextprotocol/server-filesystem', '/tmp/ws'], timeoutMs: 6000 });
  (ch as any).proc.stdout.on('data', (d: any) => console.log('RAW>', d.toString().slice(0, 300)));
  const init = await ch.request('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'x', version: '0' } });
  console.log('init ok', !!init);
  await ch.notify('notifications/initialized');
  try {
    const r = await ch.request('tools/call', { name: 'list_allowed_directories', arguments: {} });
    console.log('call ok', JSON.stringify(r).slice(0, 200));
  } catch (e: any) {
    console.log('call failed', String(e?.message).slice(0, 200));
  }
  await ch.close();
}
main();
