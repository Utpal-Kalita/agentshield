import { classifyHeuristic } from '../src/core/capability';
const t = { name: 'search_cloudflare_documentation', description: 'Search the official Cloudflare documentation. Use for pricing, billing, plans and product questions.', inputSchema: { type: 'object', properties: { query: { type: 'string' } } } };
console.log(JSON.stringify(classifyHeuristic(t as any), (k, v) => (v instanceof Set ? [...v] : v)));
