'use strict';
const { app } = require('@azure/functions');
const { CosmosClient } = require('@azure/cosmos');
const crypto = require('node:crypto');

const DB = 'packing_db';
const COLLECTION = 'orders';
const PACKERS_ID = 'packers_config';
const SESSION_MS = 12 * 60 * 60 * 1000;
let client;
function container() {
  if (!client) client = new CosmosClient(process.env.COSMOS_CONNECTION_STRING);
  return client.database(DB).container(COLLECTION);
}
function json(status, body) { return { status, jsonBody: body }; }
function principal(req) {
  const header = req.headers.get('x-ms-client-principal');
  if (!header) return null;
  try {
    const p = JSON.parse(Buffer.from(header, 'base64').toString('utf8'));
    return p && p.userId && Array.isArray(p.userRoles) ? p : null;
  } catch { return null; }
}
function isAdmin(p) { return p?.userRoles?.includes('packadmin'); }
function guard(req, admin = false) {
  const p = principal(req);
  if (!p) return { error: json(401, { error: 'AUTH_REQUIRED' }) };
  if (admin && !isAdmin(p)) return { error: json(403, { error: 'ADMIN_REQUIRED' }) };
  return { user: p };
}
function secret() {
  if (!process.env.PACKER_SESSION_SECRET || process.env.PACKER_SESSION_SECRET.length < 32)
    throw new Error('PACKER_SESSION_SECRET must contain at least 32 characters');
  return process.env.PACKER_SESSION_SECRET;
}
function sign(payload) {
  const data = Buffer.from(JSON.stringify(payload)).toString('base64url');
  const mac = crypto.createHmac('sha256', secret()).update(data).digest('base64url');
  return `${data}.${mac}`;
}
function verifyToken(token, userId) {
  if (!token || typeof token !== 'string') return null;
  const parts = token.split('.');
  if (parts.length !== 2) return null;
  const expected = crypto.createHmac('sha256', secret()).update(parts[0]).digest();
  let received;
  try { received = Buffer.from(parts[1], 'base64url'); } catch { return null; }
  if (received.length !== expected.length || !crypto.timingSafeEqual(received, expected)) return null;
  try {
    const p = JSON.parse(Buffer.from(parts[0], 'base64url').toString('utf8'));
    return p.userId === userId && p.exp > Date.now() ? p : null;
  } catch { return null; }
}
const safePacker = p => ({ id: p.id, name: p.name, pinEnabled: !!p.pinEnabled });
function hashPin(pin) {
  const salt = crypto.randomBytes(16).toString('hex');
  return `scrypt:${salt}:${crypto.scryptSync(pin, salt, 64).toString('hex')}`;
}
function checkPin(pin, stored) {
  if (typeof stored !== 'string') return false;
  const [algorithm, salt, hash] = stored.split(':');
  if (algorithm !== 'scrypt' || !salt || !hash) return false;
  const actual = crypto.scryptSync(pin, salt, 64);
  const expected = Buffer.from(hash, 'hex');
  return actual.length === expected.length && crypto.timingSafeEqual(actual, expected);
}
async function roster() {
  try {
    const { resource } = await container().item(PACKERS_ID, PACKERS_ID).read();
    return resource || { id: PACKERS_ID, packers: [] };
  } catch (e) {
    if (e.code === 404) return { id: PACKERS_ID, packers: [] };
    throw e;
  }
}
async function getPacker(req, user) {
  const identity = verifyToken(req.headers.get('x-packer-session'), user.userId);
  if (!identity) return null;
  const config = await roster();
  const packer = (config.packers || []).find(p => p.id === identity.packerId);
  return packer || null;
}
function fail(context, error, label) {
  context.error(label, error);
  if (error.code === 412) return json(409, { error: 'CONFLICT', message: 'Ordern har ändrats. Ladda om.' });
  if (error.code === 404) return json(404, { error: 'NOT_FOUND' });
  return json(500, { error: 'SERVER_ERROR' });
}
function positiveWeight(value) {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 && value <= 10000 && Math.abs(Math.round(value * 1000) - value * 1000) < 1e-7;
}
function validateItems(items) {
  if (!Array.isArray(items) || !items.length || items.length > 500) return 'Ordern måste ha 1–500 rader.';
  const ids = new Set();
  for (const it of items) {
    if (!it || typeof it !== 'object' || typeof it.line_uid !== 'string' || !it.line_uid || ids.has(it.line_uid)) return 'Ogiltigt eller duplicerat rad-ID.';
    ids.add(it.line_uid);
    if (!Number.isSafeInteger(it.quantity_to_pack) || it.quantity_to_pack < 1 || it.quantity_to_pack > 10000) return 'Ogiltigt antal.';
    if (typeof it.picked !== 'boolean') return 'Ogiltig plockstatus.';
    if (it.actual_weight_kg != null && !positiveWeight(it.actual_weight_kg)) return 'Ogiltig vikt.';
    if (it.picked && it.requires_weight && !positiveWeight(it.actual_weight_kg)) return 'Plockad artikel saknar obligatorisk vikt.';
  }
  return null;
}
function normalizeImported(item) {
  if (!item || typeof item !== 'object') throw new Error('INVALID_ORDER');
  const id = String(item.order_id ?? item.id ?? '');
  if (!/^[a-zA-Z0-9_-]{1,100}$/.test(id) || id === PACKERS_ID) throw new Error('INVALID_ID');
  const items = (item.items || []).map((it, i) => ({
    line_uid: String(it.line_uid || `${id}_${i}`), sku: String(it.sku || '-').slice(0, 100),
    product_name: String(it.product_name || 'Okänd produkt').slice(0, 300),
    quantity_to_pack: Number(it.quantity_to_pack), picked: false,
    requires_weight: !!it.requires_weight, actual_weight_kg: null
  }));
  const validation = validateItems(items);
  if (validation) throw new Error(validation);
  const text = key => String(item[key] || '').slice(0, 500);
  return {
    id, order_id: item.order_id ?? id, order_number: text('order_number') || id,
    order_created_utc: Number.isFinite(Date.parse(item.order_created_utc)) ? item.order_created_utc : new Date().toISOString(),
    recipient_name: text('recipient_name'), shipping_address_1: text('shipping_address_1'),
    shipping_postcode: text('shipping_postcode'), shipping_city: text('shipping_city'),
    shipping_country: text('shipping_country') || 'SE', recipient_phone: text('recipient_phone'),
    customer_note: text('customer_note'), status: 'to_pack', assigned_to: null,
    assigned_to_id: null, items, wc_sync_status: 'not_started'
  };
}

app.http('getOrders', { methods: ['GET'], authLevel: 'anonymous', route: 'orders', handler: async (req, ctx) => {
  const auth = guard(req); if (auth.error) return auth.error;
  try {
    const days = Math.min(90, Math.max(1, Number(process.env.DONE_HISTORY_DAYS || 14)));
    const cutoff = new Date(Date.now() - days * 86400000).toISOString();
    const query = { query: `SELECT * FROM c WHERE c.id != @config AND (c.status = 'to_pack' OR c.status = 'packing' OR (c.status = 'done' AND c.completed_at_utc >= @cutoff)) ORDER BY c.order_created_utc ASC`, parameters: [{ name: '@config', value: PACKERS_ID }, { name: '@cutoff', value: cutoff }] };
    const { resources } = await container().items.query(query).fetchAll();
    return json(200, resources);
  } catch (e) { return fail(ctx, e, 'GET orders'); }
}});

app.http('importOrders', { methods: ['POST'], authLevel: 'anonymous', route: 'orders/import', handler: async (req, ctx) => {
  const auth = guard(req, true); if (auth.error) return auth.error;
  try {
    const body = await req.json();
    if (!Array.isArray(body) || !body.length || body.length > 200) return json(400, { error: 'Provide 1–200 orders' });
    const result = { created: 0, skipped: 0, errors: [] };
    for (let i = 0; i < body.length; i++) {
      try {
        const doc = normalizeImported(body[i]);
        await container().items.create(doc); result.created++;
      } catch (e) {
        if (e.code === 409) result.skipped++;
        else result.errors.push({ index: i, message: e.message });
      }
    }
    return json(200, result);
  } catch (e) { return fail(ctx, e, 'Import orders'); }
}});

app.http('saveOrder', { methods: ['POST'], authLevel: 'anonymous', route: 'orders', handler: async (req, ctx) => {
  const auth = guard(req); if (auth.error) return auth.error;
  try {
    const packer = await getPacker(req, auth.user);
    if (!packer) return json(403, { error: 'PACKER_SESSION_REQUIRED' });
    const body = await req.json();
    if (!body || Array.isArray(body)) return json(400, { error: 'Use /api/orders/import for imports' });
    const id = String(body.id || '');
    if (!id || !body._etag) return json(428, { error: 'ID_AND_ETAG_REQUIRED' });
    const { resource: current } = await container().item(id, id).read();
    if (!current) return json(404, { error: 'NOT_FOUND' });
    if (current._etag !== body._etag) return json(409, { error: 'CONFLICT' });
    const action = body.action;
    if (!['claim', 'takeover', 'release', 'update', 'complete', 'reopen'].includes(action)) return json(400, { error: 'INVALID_ACTION' });
    const owner = current.assigned_to_id;
    const mine = owner === packer.id;
    const next = { ...current };
    if (action === 'claim' || action === 'takeover') {
      if (current.status === 'done') return json(409, { error: 'ALREADY_DONE' });
      if (action === 'claim' && current.status !== 'to_pack' && !mine) return json(409, { error: 'ALREADY_CLAIMED' });
      if (action === 'takeover' && current.status !== 'packing') return json(409, { error: 'NOT_IN_PROGRESS' });
      next.status = 'packing'; next.assigned_to_id = packer.id; next.assigned_to = packer.name;
      next.started_at_utc ||= new Date().toISOString();
    } else if (action === 'reopen') {
      if (current.status !== 'done' || !isAdmin(auth.user)) return json(403, { error: 'ADMIN_REOPEN_ONLY' });
      next.status = 'packing'; next.assigned_to_id = packer.id; next.assigned_to = packer.name;
      next.completed_at_utc = null; next.completed_by = null;
      // Preserve WooCommerce history; do not automatically undo an external completion.
    } else {
      if (current.status !== 'packing' || !mine) return json(403, { error: 'NOT_ASSIGNED_TO_YOU' });
      if (action === 'release') { next.status = 'to_pack'; next.assigned_to_id = null; next.assigned_to = null; }
      else {
        if (body.items !== undefined) {
          if (!Array.isArray(body.items)) return json(400, { error: 'INVALID_ITEMS' });
          const original = new Map((current.items || []).map((it, i) => [it.line_uid || it.id || `${id}_${i}`, it]));
          const incoming = body.items.map(it => {
            const base = original.get(it.line_uid);
            if (!base) {
              // Splits must reference an original line, and may only be created by splitting quantity.
              const parent = original.get(it.parent_line_uid);
              if (!parent) throw new Error('INVALID_SPLIT_PARENT');
              return { ...parent, line_uid: it.line_uid, parent_line_uid: it.parent_line_uid, quantity_to_pack: it.quantity_to_pack, picked: !!it.picked, requires_weight: !!it.requires_weight, actual_weight_kg: it.actual_weight_kg ?? null };
            }
            return { ...base, line_uid: it.line_uid, quantity_to_pack: it.quantity_to_pack, picked: !!it.picked, requires_weight: !!(base.requires_weight || it.requires_weight), actual_weight_kg: it.actual_weight_kg ?? null };
          });
          const before = (current.items || []).reduce((s, it) => s + it.quantity_to_pack, 0);
          const after = incoming.reduce((s, it) => s + Number(it.quantity_to_pack || 0), 0);
          if (before !== after || current.items.some((it, i) => !incoming.some(row => row.line_uid === (it.line_uid || it.id || `${id}_${i}`)))) return json(400, { error: 'ITEM_QUANTITY_MISMATCH' });
          const error = validateItems(incoming); if (error) return json(400, { error });
          next.items = incoming;
        }
        if (body.address) {
          if (!body.address || typeof body.address !== 'object') return json(400, { error: 'INVALID_ADDRESS' });
          const address = body.address;
          for (const key of ['shipping_address_1', 'shipping_postcode', 'shipping_city', 'shipping_country']) {
            if (typeof address[key] !== 'string' || !address[key].trim() || address[key].length > 200) return json(400, { error: `INVALID_${key}` });
            next[key] = address[key].trim();
          }
          next.shipping_country = next.shipping_country.toUpperCase();
          if (!/^[A-Z]{2}$/.test(next.shipping_country)) return json(400, { error: 'INVALID_COUNTRY' });
          next.address_modified_by = packer.name; next.address_modified_at_utc = new Date().toISOString();
        }
        if (action === 'complete') {
          const validation = validateItems(next.items); if (validation) return json(400, { error: validation });
          if (next.items.some(it => !it.picked)) return json(400, { error: 'UNPICKED_ITEMS' });
          next.status = 'done'; next.completed_by = packer.name; next.completed_at_utc = new Date().toISOString();
          next.total_weighed_kg = Math.round(next.items.reduce((sum, it) => sum + (it.actual_weight_kg || 0), 0) * 1000) / 1000 || null;
          next.wc_sync_status = 'pending'; next.wc_sync_error = null;
        }
      }
    }
    next.updated_at_utc = new Date().toISOString();
    const { resource } = await container().item(id, id).replace(next, { accessCondition: { type: 'IfMatch', condition: current._etag } });
    return json(200, resource);
  } catch (e) {
    if (['INVALID_SPLIT_PARENT'].includes(e.message)) return json(400, { error: e.message });
    return fail(ctx, e, 'Save order');
  }
}});

app.http('getPackers', { methods: ['GET'], authLevel: 'anonymous', route: 'packers', handler: async (req, ctx) => {
  const auth = guard(req); if (auth.error) return auth.error;
  try { const config = await roster(); return json(200, { packers: (config.packers || []).map(safePacker), _etag: config._etag }); }
  catch (e) { return fail(ctx, e, 'Get packers'); }
}});

app.http('savePackers', { methods: ['POST'], authLevel: 'anonymous', route: 'packers', handler: async (req, ctx) => {
  const auth = guard(req, true); if (auth.error) return auth.error;
  try {
    const body = await req.json();
    const config = await roster();
    if (!Array.isArray(body.packers) || !body.packers.length || body.packers.length > 100) return json(400, { error: 'INVALID_PACKERS' });
    if (config._etag && body._etag !== config._etag) return json(409, { error: 'ROSTER_CONFLICT' });
    const old = new Map((config.packers || []).map(p => [p.id, p]));
    const names = new Set(), ids = new Set();
    const updated = [];
    for (const p of body.packers) {
      if (!p || typeof p.id !== 'string' || !/^[a-zA-Z0-9_-]{1,100}$/.test(p.id) || typeof p.name !== 'string' || !p.name.trim() || p.name.length > 100) return json(400, { error: 'INVALID_PACKER' });
      const name = p.name.trim();
      if (ids.has(p.id) || names.has(name.toLocaleLowerCase('sv-SE'))) return json(400, { error: 'DUPLICATE_PACKER' });
      ids.add(p.id); names.add(name.toLocaleLowerCase('sv-SE'));
      const previous = old.get(p.id);
      let pinHash = previous?.pinHash || null;
      if (p.newPin !== undefined) {
        if (p.newPin !== null && !/^\d{4}$/.test(p.newPin)) return json(400, { error: 'INVALID_PIN' });
        pinHash = p.newPin === null ? null : hashPin(p.newPin);
      }
      // Legacy plaintext PINs are deliberately not carried forward. Reset them in Admin.
      updated.push({ id: p.id, name, pinEnabled: !!pinHash, pinHash });
    }
    const doc = { id: PACKERS_ID, doc_type: 'config', packers: updated, updated_at_utc: new Date().toISOString() };
    const options = config._etag ? { accessCondition: { type: 'IfMatch', condition: config._etag } } : undefined;
    const { resource } = config._etag ? await container().item(PACKERS_ID, PACKERS_ID).replace(doc, options) : await container().items.create(doc);
    return json(200, { packers: resource.packers.map(safePacker), _etag: resource._etag });
  } catch (e) { return fail(ctx, e, 'Save packers'); }
}});

// In-memory rate limiting is best-effort per worker. Use a shared store or gateway rate limit for production.
const attempts = new Map();
app.http('selectPacker', { methods: ['POST'], authLevel: 'anonymous', route: 'packers/select', handler: async (req, ctx) => {
  const auth = guard(req); if (auth.error) return auth.error;
  try {
    const { packerId, pin } = await req.json();
    const config = await roster();
    const packer = (config.packers || []).find(p => p.id === packerId);
    if (!packer) return json(404, { error: 'PACKER_NOT_FOUND' });
    const key = `${auth.user.userId}:${packerId}`;
    const now = Date.now();
    const state = attempts.get(key) || { count: 0, until: 0 };
    if (state.until > now) return json(429, { error: 'TOO_MANY_ATTEMPTS' });
    if (packer.pinEnabled && (!/^\d{4}$/.test(pin || '') || !checkPin(pin, packer.pinHash))) {
      state.count++;
      state.until = state.count >= 5 ? now + 15 * 60 * 1000 : 0;
      attempts.set(key, state);
      return json(403, { error: 'INVALID_PIN' });
    }
    attempts.delete(key);
    return json(200, { packer: safePacker(packer), session: sign({ userId: auth.user.userId, packerId, exp: now + SESSION_MS }) });
  } catch (e) { return fail(ctx, e, 'Select packer'); }
}});

function extractLabelMetadata(meta, existing) {
  const rows = Array.isArray(meta) ? meta : [];
  const find = keys => rows.find(m => keys.some(k => String(m.key).toLowerCase() === k) && typeof m.value === 'string')?.value;
  const pdf = rows.find(m => typeof m.value === 'string' && /^https:\/\//i.test(m.value) && /\.pdf(?:[?#]|$)/i.test(m.value));
  const b64 = rows.find(m => typeof m.value === 'string' && m.value.startsWith('JVBERi0'));
  return {
    label_url: pdf?.value || existing.label_url || null,
    label_base64: b64?.value || existing.label_base64 || null,
    tracking_number: find(['tracking_number', '_tracking_number', 'parcel_id', 'shipment_id']) || existing.tracking_number || null,
    tracking_url: find(['tracking_url']) || existing.tracking_url || null
  };
}
async function wcRequest(url, method, authHeader, body) {
  const response = await fetch(url, { method, headers: { Authorization: authHeader, 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(15000) });
  if (!response.ok) throw new Error(`WooCommerce ${method}: HTTP ${response.status}`);
  return response.json();
}
async function syncWoo(order) {
  const store = (process.env.WC_STORE_URL || '').replace(/\/+$/, '');
  const ck = process.env.WC_CONSUMER_KEY, cs = process.env.WC_CONSUMER_SECRET;
  if (!store.startsWith('https://') || !ck || !cs) throw new Error('WooCommerce HTTPS URL or credentials missing');
  const url = `${store}/wp-json/wc/v3/orders/${encodeURIComponent(order.order_id || order.id)}`;
  const auth = `Basic ${Buffer.from(`${ck}:${cs}`).toString('base64')}`;
  let wc = await wcRequest(url, 'GET', auth);
  const dryRun = String(process.env.WC_DRY_RUN ?? 'true').toLowerCase() !== 'false';
  if (dryRun) return { wc_sync_status: 'dry_run', wc_dry_run: true, ...extractLabelMetadata(wc.meta_data, order) };
  if (wc.status !== 'completed') {
    const shipping = { address_1: order.shipping_address_1 || '', postcode: order.shipping_postcode || '', city: order.shipping_city || '', country: order.shipping_country || 'SE' };
    // This PUT is not an exactly-once guarantee for third-party shipping plugins.
    wc = await wcRequest(url, 'PUT', auth, { status: 'completed', shipping, meta_data: [
      ...(order.total_weighed_kg ? [{ key: '_parcel_weight_kg', value: String(order.total_weighed_kg) }] : []),
      ...(order.completed_by ? [{ key: '_packed_by', value: String(order.completed_by) }] : [])
    ] });
  }
  return { wc_sync_status: 'succeeded', wc_dry_run: false, wc_synced_at_utc: new Date().toISOString(), wc_sync_error: null, ...extractLabelMetadata(wc.meta_data, order) };
}

// Requires AzureWebJobsStorage and a functioning timer trigger in the Function App.
// Only one timer invocation is normally active per Function App; ETags protect claims.
app.timer('syncPendingWooOrders', { schedule: '0 * * * * *', handler: async (_timer, ctx) => {
  try {
    const { resources } = await container().items.query({ query: `SELECT TOP 20 * FROM c WHERE c.status = 'done' AND (c.wc_sync_status IN ('pending', 'failed') OR (c.wc_sync_status = 'processing' AND c.wc_sync_started_at_utc < @stale)) AND (NOT IS_DEFINED(c.wc_next_attempt_utc) OR c.wc_next_attempt_utc <= @now)`, parameters: [{ name: '@now', value: new Date().toISOString() }, { name: '@stale', value: new Date(Date.now() - 5 * 60000).toISOString() }] }).fetchAll();
    for (const order of resources) {
      try {
        const claim = { ...order, wc_sync_status: 'processing', wc_sync_started_at_utc: new Date().toISOString() };
        const { resource: claimed } = await container().item(order.id, order.id).replace(claim, { accessCondition: { type: 'IfMatch', condition: order._etag } });
        let fields;
        try { fields = await syncWoo(claimed); }
        catch (e) {
          const tries = (claimed.wc_sync_attempts || 0) + 1;
          fields = { wc_sync_status: 'failed', wc_sync_error: e.message.slice(0, 200), wc_sync_attempts: tries, wc_next_attempt_utc: new Date(Date.now() + Math.min(3600000, 60000 * 2 ** Math.min(tries, 6))).toISOString() };
        }
        await container().item(order.id, order.id).replace({ ...claimed, ...fields }, { accessCondition: { type: 'IfMatch', condition: claimed._etag } });
      } catch (e) { ctx.warn(`Woo sync order ${order.id} skipped or failed: ${e.message}`); }
    }
  } catch (e) { ctx.error('Woo sync timer failed', e); }
}});
