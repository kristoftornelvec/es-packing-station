'use strict';
// Usage: node update-history-container.cjs orders.js
// Produces orders.history.jsx? No: orders.history.js. Never overwrites input.
const fs = require('node:fs');
const path = require('node:path');
const file = process.argv[2];
if (!file) { console.error('Usage: node update-history-container.cjs orders.js'); process.exit(2); }
const original = fs.readFileSync(file, 'utf8');
let code = original;
const connector = "const historyContainer = () => (cosmos ||= new CosmosClient(process.env.COSMOS_CONNECTION_STRING)).database('packing_db').container('history');";
if (!code.includes(connector)) {
  const anchor = /^(const container\s*=\s*\(\)\s*=>[^\r\n]+;)(\r?\n)/m;
  const matches = [...code.matchAll(new RegExp(anchor.source, 'gm'))];
  if (matches.length !== 1) throw Error('Could not uniquely identify existing container() helper. Nothing changed.');
  code = code.replace(anchor, `$1$2${connector}$2`);
}
const startPattern = /app\.http\(['"]getOrderHistory['"]\s*,\s*\{/g;
const found = [...code.matchAll(startPattern)];
if (found.length !== 1) throw Error('Expected exactly one getOrderHistory endpoint. Nothing changed.');
const start = found[0].index;
const next = code.indexOf("app.http('importOrders'", start);
if (next < 0) throw Error('Could not find importOrders after history endpoint. Nothing changed.');
const segment = code.slice(start, next);
if (!segment.includes("route: 'orders/history'")) throw Error('Unexpected history endpoint. Nothing changed.');
const replacement = `// History reads archived orders from the separate Cosmos DB history container.
// The frontend's GET /api/orders/history API contract remains unchanged.
app.http('getOrderHistory', { methods: ['GET'], authLevel: 'anonymous', route: 'orders/history', handler: async (req, ctx) => {
 const a = auth(req, true); if (a.error) return a.error;
 try {
  const rawSize = Number(req.query.get('pageSize') || 50);
  const size = Number.isFinite(rawSize) ? Math.min(100, Math.max(1, Math.floor(rawSize))) : 50;
  const continuation = req.query.get('continuation') || undefined;
  const iterator = historyContainer().items.query({
   query: "SELECT * FROM c WHERE c.status = 'done' ORDER BY c.completed_at_utc DESC"
  }, { maxItemCount: size, continuationToken: continuation });
  const page = await iterator.fetchNext();
  return reply(200, { orders: (page.resources || []).map(normalizeLines), continuation: page.continuationToken || null });
 } catch (e) { return failure(ctx, e, 'getOrderHistory'); }
}});
`;
code = code.slice(0, start) + replacement + code.slice(next);
const output = path.join(path.dirname(path.resolve(file)), 'orders.history.js');
fs.writeFileSync(output, code, 'utf8');
console.log(`Created ${output}`);
console.log('Original orders.js was not modified.');
