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
function maskName(v){const c=Array.from(String(v||'').trim()),n=c.length;if(!n)return '';if(n===1)return '*';if(n===2)return c[0]+'*';if(n===3)return c[0]+'**';return c.slice(0,2).join('')+'*'.repeat(n-3)+c[n-1];}
function safeQuantity(v){const n=Number(v);return Number.isFinite(n)&&n>0?Math.floor(n):0;}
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
      const query = {query: `SELECT c.id,c.order_number,c.status,c.assigned_to,c.recipient_name,c.items,c.order_created_utc FROM c WHERE c.status = 'packing' AND IS_DEFINED(c.assigned_to) AND NOT IS_NULL(c.assigned_to) AND (NOT IS_DEFINED(c.blocked) OR c.blocked = false)`};
        const {resources} = await getContainer().items.query(query).fetchAll();
        const orders = resources.filter(d=>String(d.assigned_to||'').trim()).map(d=>{
          const parts=String(d.recipient_name||'').trim().split(/\s+/).filter(Boolean);
          const first=parts.shift()||'', last=parts.join(' ');
          const lines=Array.isArray(d.items)?d.items.filter(Boolean):[];
          return {
            order_number:String(d.order_number||d.id).slice(0,50),
            packer:String(d.assigned_to).slice(0,80),
            customer_masked:[maskName(first),maskName(last)].filter(Boolean).join(' '),
            items:lines.map(it=>({name:String(it.product_name||it.name||'Artikel').slice(0,140),quantity:safeQuantity(it.quantity_to_pack??it.quantity),picked:it.picked===true})),
            total_lines:lines.length,picked_lines:lines.filter(it=>it.picked===true).length,
            total_units:lines.reduce((n,it)=>n+safeQuantity(it.quantity_to_pack??it.quantity),0),
            picked_units:lines.filter(it=>it.picked===true).reduce((n,it)=>n+safeQuantity(it.quantity_to_pack??it.quantity),0)
          };
        });
        orders.sort((a,b)=>a.packer.localeCompare(b.packer,'sv'));
        // Lane configuration is optional for rendering active orders.
        // If its lookup fails, keep the overview available and report a generic warning.
        let fixedLanes = [null,null,null,null,null];
        let laneConfigUnavailable = false;
        try {
          const result = await getContainer().item('packing_overview_lanes','packing_overview_lanes').read();
          const ids = result.resource?.lanes;
          if (Array.isArray(ids) && ids.some(Boolean)) {
            const rosterResult = await getContainer().item('packers_config','packers_config').read();
            const names = new Map((rosterResult.resource?.packers || []).map(p => [p.id, p.name]));
            fixedLanes = Array.from({length:5}, (_,i) => names.get(ids[i]) || null);
          }
        } catch (e) {
          // Do not make the public order overview unavailable because of lane settings.
          laneConfigUnavailable = true;
          context.warn('Public lane configuration unavailable', e?.code || e?.statusCode || e?.message);
        }
        const activePackers=[...new Set(orders.map(o=>o.packer))];
      return {
        status: 200,
        headers: { 'Cache-Control': 'no-store', 'Content-Type': 'application/json; charset=utf-8', 'X-Content-Type-Options': 'nosniff' },
        jsonBody: { updated_at_utc: new Date().toISOString(), active_packer_count: activePackers.length, fixed_lanes: fixedLanes, lane_config_unavailable: laneConfigUnavailable, orders }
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
