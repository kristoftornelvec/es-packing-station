'use strict';
// Place this file in api/src/functions alongside orders.js.
// Only these two GET routes are anonymous. Do not expose /api/orders.
const { app } = require('@azure/functions');
const { CosmosClient } = require('@azure/cosmos');
const fs = require('node:fs');
const path = require('node:path');
let client;
const getContainer = () => (client ||= new CosmosClient(process.env.COSMOS_CONNECTION_STRING))
  .database('packing_db').container('orders');
function maskName(value) {
  const chars = Array.from(String(value ?? '').trim());
  const n = chars.length;
  if (!n) return '';
  if (n === 1) return '*';
  if (n === 2) return chars[0] + '*';
  if (n === 3) return chars[0] + '**';
  return chars.slice(0, 2).join('') + '*'.repeat(n - 3) + chars[n - 1];
}
function safeQuantity(value) {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? Math.min(999999, Math.floor(n)) : 0;
}
function stockholmMidnightUtc() {
  const now = new Date();
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Europe/Stockholm', year: 'numeric', month: '2-digit', day: '2-digit'
  }).formatToParts(now).map(p => [p.type, p.value]));
  const noon = new Date(`${parts.year}-${parts.month}-${parts.day}T12:00:00Z`);
  const offset = new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/Stockholm', timeZoneName: 'shortOffset' })
    .formatToParts(noon).find(p => p.type === 'timeZoneName')?.value || 'GMT+1';
  const m = offset.match(/GMT([+-])(\d{1,2})(?::(\d{2}))?/);
  const minutes = m ? (m[1] === '+' ? 1 : -1) * (Number(m[2]) * 60 + Number(m[3] || 0)) : 60;
  return new Date(Date.UTC(+parts.year, +parts.month - 1, +parts.day) - minutes * 60000).toISOString();
}
app.http('getPublicPackingOverview', {
  methods: ['GET'], authLevel: 'anonymous', route: 'public/packing-overview',
  handler: async (_req, context) => {
    try {
      const query = {
        query: `SELECT c.order_number, c.id, c.status, c.order_created_utc, c.completed_at_utc,
                 c.items, c.shipping, c.billing, c.customer, c.customer_name, c.first_name, c.last_name
                 FROM c WHERE c.id != 'packers_config'
                 AND (c.status IN ('to_pack','packing') OR
                      (c.status = 'done' AND c.completed_at_utc >= @cutoff))`,
        parameters: [{ name: '@cutoff', value: stockholmMidnightUtc() }]
      };
      const { resources } = await getContainer().items.query(query).fetchAll();
      const allowed = new Set(['to_pack', 'packing', 'done']);
      const orders = resources.filter(d => allowed.has(d.status)).map(d => {
        const lines = Array.isArray(d.items) ? d.items.filter(Boolean) : [];
        const units = lines.reduce((n, it) => n + safeQuantity(it.quantity_to_pack ?? it.quantity), 0);
        const pickedUnits = lines.filter(it => it.picked === true).reduce((n, it) => n + safeQuantity(it.quantity_to_pack ?? it.quantity), 0);
        const person = d.shipping || d.billing || d.customer || {};
        const full = String(d.customer_name || '').trim().split(/\s+/);
        const first = person.first_name ?? d.first_name ?? (full.length > 1 ? full[0] : '');
        const last = person.last_name ?? d.last_name ?? (full.length > 1 ? full.slice(1).join(' ') : '');
        return {
          customer_masked: [maskName(first), maskName(last)].filter(Boolean).join(' '),
          items: lines.map(it => ({
            name: String(it.name ?? it.product_name ?? it.title ?? 'Artikel').slice(0, 140),
            quantity: safeQuantity(it.quantity_to_pack ?? it.quantity),
            picked: it.picked === true
          })),
          order_number: String(d.order_number || d.id).slice(0, 50),
          status: d.status,
          total_lines: lines.length,
          picked_lines: lines.filter(it => it.picked === true).length,
          total_units: units,
          picked_units: pickedUnits,
          created_at_utc: d.order_created_utc || null,
          completed_at_utc: d.status === 'done' ? d.completed_at_utc || null : null,
          // No names, addresses, phones, notes, SKUs, product names, packer IDs or labels.
        };
      });
      orders.sort((a, b) => String(a.created_at_utc || '').localeCompare(String(b.created_at_utc || '')));
      const counts = { to_pack: 0, packing: 0, done: 0 };
      for (const o of orders) counts[o.status]++;
      return {
        status: 200,
        headers: { 'Cache-Control': 'no-store', 'Content-Type': 'application/json; charset=utf-8', 'X-Content-Type-Options': 'nosniff' },
        jsonBody: { updated_at_utc: new Date().toISOString(), summary: counts, orders }
      };
    } catch (err) {
      context.error('Public overview read failed', err);
      return { status: 503, headers: { 'Cache-Control': 'no-store' }, jsonBody: { error: 'OVERVIEW_UNAVAILABLE' } };
    }
  }
});
app.http('getPublicPackingPage', {
  methods: ['GET'], authLevel: 'anonymous', route: 'public/overview',
  handler: async () => ({
    status: 200,
    headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff',
      'Content-Security-Policy': "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; connect-src 'self'; img-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'self'" },
    body: fs.readFileSync(path.join(__dirname, 'public-overview.html'), 'utf8')
  })
});
