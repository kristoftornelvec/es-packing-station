'use strict';
const { app } = require('@azure/functions');
const { CosmosClient } = require('@azure/cosmos');
const crypto = require('node:crypto');
const { processCompletedOrder } = require('../dhlService');

let cosmos;
const container = () => (cosmos ||= new CosmosClient(process.env.COSMOS_CONNECTION_STRING)).database('packing_db').container('orders');
const reply = (status, jsonBody) => ({ status, jsonBody });
const now = () => new Date().toISOString();
const EDIT_LEASE_MS = 300000;
const editLocked = d => !!(d.edit_lock?.expires_at_utc && Date.parse(d.edit_lock.expires_at_utc) > Date.now());
const editOwner = (d,u,p) => editLocked(d) && d.edit_lock.user_id === u.userId && d.edit_lock.packer_id === p.id;
function validateEdit(body) {
 const required = ['recipient_name','shipping_address_1','shipping_postcode','shipping_city','shipping_country'];
 const allowed = [...required,'recipient_phone','customer_note'];
 const f = body.fields;
 if (!f || typeof f !== 'object' || Array.isArray(f) || Object.keys(f).some(k => !allowed.includes(k))) return 'INVALID_FIELDS';
 for (const k of allowed) if (typeof f[k] !== 'string' || f[k].length > (k === 'customer_note' ? 3000 : 300) || (required.includes(k) && !f[k].trim())) return `INVALID_${k}`;
 if (!/^[A-Za-z]{2}$/.test(f.shipping_country.trim())) return 'INVALID_COUNTRY';
 if (!Array.isArray(body.items) || !body.items.length || body.items.length > 500) return 'INVALID_ITEMS';
 const ids = new Set();
 for (const it of body.items) {
  if (!it || !it.line_uid || typeof it.line_uid !== 'string' || ids.has(it.line_uid)) return 'INVALID_LINE_UID';
  ids.add(it.line_uid);
  if (typeof it.product_name !== 'string' || !it.product_name.trim() || it.product_name.length > 300 || typeof it.sku !== 'string' || it.sku.length > 100) return 'INVALID_PRODUCT';
  if (!Number.isSafeInteger(it.quantity_to_pack) || it.quantity_to_pack < 1 || it.quantity_to_pack > 10000 || typeof it.requires_weight !== 'boolean') return 'INVALID_ITEM';
 }
 return null;
}


// Stockholm midnight expressed in UTC (handles DST using Intl rather than assuming a fixed offset).
function stockholmDayStartUtc() {
  const d = new Date();
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/Stockholm', year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(d).map(p => [p.type, p.value]));
  const midday = new Date(`${parts.year}-${parts.month}-${parts.day}T12:00:00Z`);
  const tzName = new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/Stockholm', timeZoneName: 'shortOffset' }).formatToParts(midday).find(p => p.type === 'timeZoneName')?.value || 'GMT+1';
  const match = tzName.match(/GMT([+-])(\d{1,2})(?::(\d{2}))?/);
  const minutes = match ? (match[1] === '+' ? 1 : -1) * (Number(match[2]) * 60 + Number(match[3] || 0)) : 60;
  return new Date(Date.UTC(Number(parts.year), Number(parts.month) - 1, Number(parts.day)) - minutes * 60000).toISOString();
}
function principal(req) {
  try { const h = req.headers.get('x-ms-client-principal'); if (!h) return null; const p = JSON.parse(Buffer.from(h, 'base64').toString('utf8')); return p.userId && Array.isArray(p.userRoles) ? p : null; } catch { return null; }
}
const admin = p => p?.userRoles?.includes('packadmin');
function auth(req, adminOnly = false) { const p = principal(req); if (!p) return { error: reply(401, { error: 'AUTH_REQUIRED' }) }; if (adminOnly && !admin(p)) return { error: reply(403, { error: 'ADMIN_REQUIRED' }) }; return { user: p }; }
function secret() { const s = process.env.PACKER_SESSION_SECRET; if (!s || s.length < 32) throw Error('PACKER_SESSION_SECRET must be configured (32+ characters)'); return s; }
function token(payload) { const data = Buffer.from(JSON.stringify(payload)).toString('base64url'); return `${data}.${crypto.createHmac('sha256', secret()).update(data).digest('base64url')}`; }
function decodeToken(t, userId) {
  if (typeof t !== 'string') return null;
  const [data, signature, extra] = t.split('.'); if (!data || !signature || extra) return null;
  const expected = crypto.createHmac('sha256', secret()).update(data).digest();
  let received; try { received = Buffer.from(signature, 'base64url'); } catch { return null; }
  if (expected.length !== received.length || !crypto.timingSafeEqual(expected, received)) return null;
  try { const p = JSON.parse(Buffer.from(data, 'base64url').toString('utf8')); return p.userId === userId && p.exp > Date.now() ? p : null; } catch { return null; }
}
const safe = p => ({ id: p.id, name: p.name, pinEnabled: !!p.pinEnabled });
const hash = pin => { const salt = crypto.randomBytes(16).toString('hex'); return `scrypt:${salt}:${crypto.scryptSync(pin, salt, 64).toString('hex')}`; };
function verifyPin(pin, encoded) {
  const [alg, salt, digest] = String(encoded || '').split(':'); if (alg !== 'scrypt' || !salt || !digest) return false;
  const actual = crypto.scryptSync(pin, salt, 64), expected = Buffer.from(digest, 'hex');
  return actual.length === expected.length && crypto.timingSafeEqual(actual, expected);
}
async function roster() { try { return (await container().item('packers_config', 'packers_config').read()).resource || { id: 'packers_config', packers: [] }; } catch (e) { if (e.code === 404) return { id: 'packers_config', packers: [] }; throw e; } }
async function packerSession(req, user) { const session = decodeToken(req.headers.get('x-packer-session'), user.userId); if (!session) return null; return (await roster()).packers?.find(p => p.id === session.packerId) || null; }
function failure(ctx, e, label) { ctx.error(label, e); if (e.code === 412 || e.code === 409) return reply(409, { error: 'CONFLICT' }); if (e.code === 404) return reply(404, { error: 'NOT_FOUND' }); return reply(500, { error: 'SERVER_ERROR' }); }
const lineId = (orderId, it, index) => String(it.line_uid || it.id || `${orderId}_${index}`);
const quantity = it => Number(it.quantity_to_pack);
const validWeight = n => typeof n === 'number' && Number.isFinite(n) && n > 0 && n <= 10000 && Math.abs(n * 1000 - Math.round(n * 1000)) < 1e-7;
function validateItems(items) {
  if (!Array.isArray(items) || !items.length || items.length > 500) return 'INVALID_ITEMS';
  const ids = new Set();
  for (const it of items) {
    if (!it || typeof it.line_uid !== 'string' || !it.line_uid || ids.has(it.line_uid)) return 'INVALID_LINE_UID';
    ids.add(it.line_uid);
    if (!Number.isSafeInteger(quantity(it)) || quantity(it) < 1 || quantity(it) > 10000) return 'INVALID_QUANTITY';
    if (typeof it.picked !== 'boolean') return 'INVALID_PICKED';
    if (it.actual_weight_kg != null && !validWeight(it.actual_weight_kg)) return 'INVALID_WEIGHT';
    if (it.picked && it.requires_weight && !validWeight(it.actual_weight_kg)) return 'MISSING_WEIGHT';
  }
  return null;
}
function normalizeLines(doc) { return { ...doc, items: (doc.items || []).map((it, i) => ({ ...it, line_uid: lineId(doc.id, it, i), picked: !!(it.picked ?? it.done), quantity_to_pack: Number(it.quantity_to_pack) })) }; }
function importDoc(raw) {
  const id = String(raw?.order_id ?? raw?.id ?? ''); if (!/^[\w-]{1,100}$/.test(id) || id === 'packers_config') throw Error('INVALID_ID');
  const items = (raw.items || []).map((it, i) => ({ line_uid: String(it.line_uid || `${id}_${i}`), sku: String(it.sku || '-').slice(0,100), product_name: String(it.product_name || 'Okänd produkt').slice(0,300), quantity_to_pack: Number(it.quantity_to_pack), picked: false, requires_weight: !!it.requires_weight, actual_weight_kg: null }));
  const invalid = validateItems(items); if (invalid) throw Error(invalid);
  const text = key => String(raw[key] || '').slice(0, 500);
  return { id, order_id: raw.order_id ?? id, order_number: text('order_number') || id, order_created_utc: raw.order_created_utc && !Number.isNaN(Date.parse(raw.order_created_utc)) ? raw.order_created_utc : now(), recipient_name: text('recipient_name'), shipping_address_1: text('shipping_address_1'), shipping_postcode: text('shipping_postcode'), shipping_city: text('shipping_city'), shipping_country: text('shipping_country') || 'SE', recipient_phone: text('recipient_phone'), customer_note: text('customer_note'), status: 'to_pack', assigned_to: null, assigned_to_id: null, items, wc_sync_status: 'not_started' };
}

// Main queue: only orders completed since today's Stockholm midnight; older completed orders are in Admin Historik.
app.http('getOrders', { methods: ['GET'], authLevel: 'anonymous', route: 'orders', handler: async (req, ctx) => {
  const a = auth(req); if (a.error) return a.error;
  try {
    const cutoff = stockholmDayStartUtc();
    const { resources } = await container().items.query({ query: `SELECT * FROM c WHERE c.id != 'packers_config' AND c.id != 'packing_overview_lanes' AND (c.status = 'to_pack' OR c.status = 'packing' OR (c.status = 'done' AND c.completed_at_utc >= @cutoff)) ORDER BY c.order_created_utc ASC`, parameters: [{ name: '@cutoff', value: cutoff }] }).fetchAll();
    return reply(200, resources.map(normalizeLines));
  } catch (e) { return failure(ctx, e, 'getOrders'); }
}});

// History is admin-only, paged using a continuation token to avoid unbounded fetchAll and huge RU costs.
app.http('getOrderHistory', { methods: ['GET'], authLevel: 'anonymous', route: 'orders/history', handler: async (req, ctx) => {
  const a = auth(req, true); if (a.error) return a.error;
  try {
    const cutoff = stockholmDayStartUtc();
    const size = Math.min(100, Math.max(1, Number(req.query.get('pageSize') || 50)));
    const continuation = req.query.get('continuation') || undefined;
    const iterator = container().items.query({ query: `SELECT * FROM c WHERE c.status = 'done' AND (NOT IS_DEFINED(c.completed_at_utc) OR c.completed_at_utc < @cutoff) ORDER BY c.completed_at_utc DESC`, parameters: [{ name: '@cutoff', value: cutoff }] }, { maxItemCount: size, continuationToken: continuation });
    const page = await iterator.fetchNext();
    return reply(200, { orders: (page.resources || []).map(normalizeLines), continuation: page.continuationToken || null });
  } catch (e) { return failure(ctx, e, 'getOrderHistory'); }
}});

app.http('importOrders', { methods: ['POST'], authLevel: 'anonymous', route: 'orders/import', handler: async (req, ctx) => {
  const a = auth(req, true); if (a.error) return a.error;
  try {
    const body = await req.json(); if (!Array.isArray(body) || !body.length || body.length > 200) return reply(400, { error: 'INVALID_IMPORT' });
    const result = { created: 0, skipped: 0, errors: [] };
    for (let i = 0; i < body.length; i++) try { await container().items.create(importDoc(body[i])); result.created++; } catch (e) { if (e.code === 409) result.skipped++; else result.errors.push({ index: i, message: e.message }); }
    return reply(200, result);
  } catch (e) { return failure(ctx, e, 'importOrders'); }
}});

app.http('saveOrder', { methods: ['POST'], authLevel: 'anonymous', route: 'orders', handler: async (req, ctx) => {
  const a = auth(req); if (a.error) return a.error;
  try {
    const p = await packerSession(req, a.user); if (!p) return reply(403, { error: 'PACKER_SESSION_REQUIRED' });
    const body = await req.json();
    if (!body || Array.isArray(body) || !body.id || !body._etag) return reply(428, { error: 'ID_AND_ETAG_REQUIRED' });
    const id = String(body.id);
    const { resource: stored } = await container().item(id, id).read();
    if (!stored) return reply(404, { error: 'NOT_FOUND' });
    if (stored._etag !== body._etag) return reply(409, { error: 'CONFLICT' });
    const current = normalizeLines(stored);
    const next = { ...current };
    const action = body.action;
    const mine = current.assigned_to_id === p.id;
    // A persistent administrative hold is independent of the short editing lease.
    if (action === 'block' || action === 'unblock') {
      if (!admin(a.user)) return reply(403, { error: 'ADMIN_REQUIRED' });
      if (action === 'block') {
        if (!['to_pack', 'packing'].includes(current.status)) return reply(409, { error: 'BLOCK_NOT_ALLOWED' });
        if (editLocked(current) && !editOwner(current, a.user, p)) return reply(423, { error: 'ORDER_EDIT_LOCKED' });
        const reason = body.reason;
        if (typeof reason !== 'string' || !reason.trim() || reason.trim().length > 500) return reply(400, { error: 'BLOCK_REASON_REQUIRED' });
        next.blocked = true;
        next.block_reason = reason.trim();
        next.blocked_at_utc = now();
        next.blocked_by = a.user.userId;
        next.edit_lock = null;
      } else {
        if (!current.blocked) return reply(409, { error: 'NOT_BLOCKED' });
        next.blocked = false;
        next.block_reason = null;
        next.unblocked_at_utc = now();
        next.unblocked_by = a.user.userId;
      }
    } else if (current.blocked && action !== 'edit_cancel') return reply(423, { error: 'ORDER_BLOCKED' });
    else 
    if (action === 'edit_start') {
      if (!['to_pack','packing'].includes(current.status) || (current.status === 'packing' && !mine)) return reply(409,{error:'EDIT_NOT_ALLOWED'});
      if (editLocked(current) && !editOwner(current,a.user,p)) return reply(423,{error:'ORDER_EDIT_LOCKED'});
      next.edit_lock = {user_id:a.user.userId,packer_id:p.id,packer_name:p.name,expires_at_utc:new Date(Date.now()+EDIT_LEASE_MS).toISOString()};
    } else if (action === 'edit_renew') {
      if (!editOwner(current,a.user,p)) return reply(423,{error:'EDIT_LOCK_EXPIRED'});
      next.edit_lock = {...current.edit_lock,expires_at_utc:new Date(Date.now()+EDIT_LEASE_MS).toISOString()};
    } else if (action === 'edit_cancel') {
      if (!editOwner(current,a.user,p)) return reply(423,{error:'EDIT_LOCK_EXPIRED'});
      next.edit_lock = null;
    } else if (action === 'edit_save') {
      if (!editOwner(current,a.user,p) || !['to_pack','packing'].includes(current.status)) return reply(423,{error:'EDIT_LOCK_EXPIRED'});
      const invalid = validateEdit(body); if (invalid) return reply(400,{error:invalid});
      const oldItems = new Map(current.items.map(it=>[it.line_uid,it]));
      next.items = body.items.map(it=>{
        const old = oldItems.get(it.line_uid);
        if (old?.picked && old.quantity_to_pack !== it.quantity_to_pack) throw Error('PICKED_QUANTITY_EDIT');
        return {...(old||{}),line_uid:it.line_uid,sku:it.sku.trim()||'-',product_name:it.product_name.trim(),quantity_to_pack:it.quantity_to_pack,requires_weight:it.requires_weight,picked:old?.picked??false,actual_weight_kg:old?.actual_weight_kg??null};
      });
      const itemError=validateItems(next.items); if(itemError) return reply(400,{error:itemError});
      for(const [k,v] of Object.entries(body.fields)) next[k]=v.trim();
      next.shipping_country=next.shipping_country.toUpperCase();
      next.edit_lock=null;
      next.last_modified_by=p.name;next.last_modified_by_id=p.id;next.last_modified_at_utc=now();next.last_modification_type='manual_order_edit';
      next.address_modified_by=p.name;next.address_modified_at_utc=now();
    } else if (editLocked(current)) return reply(423,{error:'ORDER_EDIT_LOCKED'});
    else
    if (action === 'claim' || action === 'takeover') {
      if (current.status === 'done') return reply(409, { error: 'ALREADY_DONE' });
      if (action === 'claim' && current.status !== 'to_pack' && !mine) return reply(409, { error: 'ALREADY_CLAIMED' });
      if (action === 'takeover' && current.status !== 'packing') return reply(409, { error: 'NOT_IN_PROGRESS' });
      next.status = 'packing'; next.assigned_to_id = p.id; next.assigned_to = p.name;
      next.started_at_utc ||= now();
    } else if (action === 'reopen') {
      if (!admin(a.user) || current.status !== 'done') return reply(403, { error: 'ADMIN_REOPEN_ONLY' });
      next.status = 'packing'; next.assigned_to_id = p.id; next.assigned_to = p.name; next.completed_at_utc = null; next.completed_by = null;
    } else {
      if (!['release', 'update', 'complete'].includes(action)) return reply(400, { error: 'INVALID_ACTION' });
      if (current.status !== 'packing' || !mine) return reply(403, { error: 'NOT_ASSIGNED_TO_YOU' });
      if (action === 'release') { next.status = 'to_pack'; next.assigned_to = null; next.assigned_to_id = null; }
      else {
        if (body.items !== undefined) {
          if (!Array.isArray(body.items)) return reply(400, { error: 'INVALID_ITEMS' });
          const originals = new Map(current.items.map(it => [it.line_uid, it]));
          const incoming = body.items.map(it => {
            const base = originals.get(it.line_uid);
            if (!base) {
              const parent = originals.get(it.parent_line_uid);
              if (!parent || !it.line_uid) throw Error('INVALID_SPLIT_PARENT');
              return { ...parent, line_uid: it.line_uid, parent_line_uid: it.parent_line_uid, quantity_to_pack: it.quantity_to_pack, picked: !!it.picked, requires_weight: !!(parent.requires_weight || it.requires_weight), actual_weight_kg: it.actual_weight_kg ?? null };
            }
            return { ...base, line_uid: it.line_uid, quantity_to_pack: it.quantity_to_pack, picked: !!it.picked, requires_weight: !!(base.requires_weight || it.requires_weight), actual_weight_kg: it.actual_weight_kg ?? null };
          });
          const before = current.items.reduce((sum, it) => sum + it.quantity_to_pack, 0);
          const after = incoming.reduce((sum, it) => sum + Number(it.quantity_to_pack || 0), 0);
          if (before !== after || current.items.some(it => !incoming.some(row => row.line_uid === it.line_uid))) return reply(400, { error: 'ITEM_QUANTITY_MISMATCH' });
          const error = validateItems(incoming); if (error) return reply(400, { error });
          next.items = incoming;
        }
        if (body.address !== undefined) {
          if (!body.address || typeof body.address !== 'object') return reply(400, { error: 'INVALID_ADDRESS' });
          for (const key of ['shipping_address_1','shipping_postcode','shipping_city','shipping_country']) {
            if (typeof body.address[key] !== 'string' || !body.address[key].trim() || body.address[key].length > 200) return reply(400, { error: `INVALID_${key}` });
            next[key] = body.address[key].trim();
          }
          next.shipping_country = next.shipping_country.toUpperCase();
          if (!/^[A-Z]{2}$/.test(next.shipping_country)) return reply(400, { error: 'INVALID_COUNTRY' });
          next.address_modified_by = p.name; next.address_modified_at_utc = now();
        }
        if (action === 'complete') {
          const error = validateItems(next.items); if (error) return reply(400, { error });
          if (next.items.some(it => !it.picked)) return reply(400, { error: 'UNPICKED_ITEMS' });
          next.status = 'done'; next.completed_by = p.name; next.completed_at_utc = now();
          if (!validWeight(body.total_weighed_kg)) return reply(400, { error: 'TOTAL_WEIGHT_REQUIRED' });
          next.total_weighed_kg = body.total_weighed_kg;
          next.wc_sync_status = 'processing'; next.wc_sync_started_at_utc = now(); next.wc_sync_error = null;
        }
      }
    }
    next.updated_at_utc = now();
    const { resource } = await container().item(id, id).replace(next, { accessCondition: { type: 'IfMatch', condition: stored._etag } });

    // Run Step 1 (DHL booking + PDF label) -> Step 2 (WooCommerce sync) immediately on 'complete'
    if (action === 'complete') {
      let currentDoc = resource;
      try {
        await processCompletedOrder(currentDoc, {
          dhlOptions: {
            ...(currentDoc.dhl_product_code ? { productCode: currentDoc.dhl_product_code } : {}),
            totalWeightKg: currentDoc.total_weighed_kg || undefined,
          },

          markCompleted: String(process.env.WC_DRY_RUN ?? 'true').toLowerCase() === 'false',
          onProgress: async (patch) => {
            currentDoc = { ...currentDoc, ...patch, updated_at_utc: now() };
            const replaced = await container().item(id, id).replace(currentDoc);
            currentDoc = replaced.resource;
          },
        });
      } catch (err) {
        ctx.error(`DHL/WooCommerce pipeline failed for order #${id}:`, err);
      }
      return reply(200, normalizeLines(currentDoc));
    }

    return reply(200, normalizeLines(resource));
  } catch (e) { if (e.message === 'PICKED_QUANTITY_EDIT') return reply(400,{error:e.message}); if (e.message === 'INVALID_SPLIT_PARENT') return reply(400, { error: e.message }); return failure(ctx, e, 'saveOrder'); }
}});

app.http('getPackers', { methods: ['GET'], authLevel: 'anonymous', route: 'packers', handler: async (req, ctx) => {
  const a = auth(req); if (a.error) return a.error;
  try { const config = await roster(); return reply(200, { packers: (config.packers || []).map(safe), _etag: config._etag }); }
  catch (e) { return failure(ctx, e, 'getPackers'); }
}});

app.http('savePackers', { methods: ['POST'], authLevel: 'anonymous', route: 'packers', handler: async (req, ctx) => {
  const a = auth(req, true); if (a.error) return a.error;
  try {
    const body = await req.json(), old = await roster();
    if (!Array.isArray(body.packers) || !body.packers.length || body.packers.length > 100) return reply(400, { error: 'INVALID_PACKERS' });
    if (old._etag && body._etag !== old._etag) return reply(409, { error: 'ROSTER_CONFLICT' });
    const oldMap = new Map((old.packers || []).map(p => [p.id, p]));
    const ids = new Set(), names = new Set(), packers = [];
    for (const p of body.packers) {
      if (!p || typeof p.id !== 'string' || !/^[\w-]{1,100}$/.test(p.id) || typeof p.name !== 'string' || !p.name.trim() || p.name.length > 100) return reply(400, { error: 'INVALID_PACKER' });
      const name = p.name.trim(); if (ids.has(p.id) || names.has(name.toLowerCase())) return reply(400, { error: 'DUPLICATE_PACKER' });
      ids.add(p.id); names.add(name.toLowerCase());
      let pinHash = oldMap.get(p.id)?.pinHash || null;
      if (p.newPin !== undefined) { if (p.newPin !== null && !/^\d{4}$/.test(p.newPin)) return reply(400, { error: 'INVALID_PIN' }); pinHash = p.newPin === null ? null : hash(p.newPin); }
      packers.push({ id: p.id, name, pinEnabled: !!pinHash, pinHash });
    }
    const doc = { id: 'packers_config', doc_type: 'config', packers, updated_at_utc: now() };
    const { resource } = old._etag ? await container().item('packers_config','packers_config').replace(doc, { accessCondition: { type: 'IfMatch', condition: old._etag } }) : await container().items.create(doc);
    return reply(200, { packers: resource.packers.map(safe), _etag: resource._etag });
  } catch (e) { return failure(ctx, e, 'savePackers'); }
}});

// Best effort local rate limiter. Use a shared limiter or gateway for multi-instance production deployments.
const attempts = new Map();
app.http('selectPacker', { methods: ['POST'], authLevel: 'anonymous', route: 'packers/select', handler: async (req, ctx) => {
  const a = auth(req); if (a.error) return a.error;
  try {
    const { packerId, pin } = await req.json();
    const p = (await roster()).packers?.find(row => row.id === packerId);
    if (!p) return reply(404, { error: 'PACKER_NOT_FOUND' });
    const key = `${a.user.userId}:${packerId}`, state = attempts.get(key) || { count: 0, until: 0 };
    if (state.until > Date.now()) return reply(429, { error: 'TOO_MANY_ATTEMPTS' });
    if (p.pinEnabled && (!/^\d{4}$/.test(pin || '') || !verifyPin(pin, p.pinHash))) {
      state.count++; state.until = state.count >= 5 ? Date.now() + 900000 : 0; attempts.set(key, state);
      return reply(403, { error: 'INVALID_PIN' });
    }
    attempts.delete(key);
    return reply(200, { packer: safe(p), session: token({ userId: a.user.userId, packerId, exp: Date.now() + 12 * 3600000 }) });
  } catch (e) { return failure(ctx, e, 'selectPacker'); }
}});

// Validate stored session against the actual roster and Entra identity on every app startup.
app.http('getPackerSession', { methods: ['GET'], authLevel: 'anonymous', route: 'packers/session', handler: async (req, ctx) => {
  const a = auth(req); if (a.error) return a.error;
  try { const p = await packerSession(req, a.user); if (!p) return reply(403, { error: 'PACKER_SESSION_REQUIRED' }); return reply(200, { packer: safe(p) }); }
  catch (e) { return failure(ctx, e, 'getPackerSession'); }
}});

function labelMetadata(meta, existing) {
  const rows = Array.isArray(meta) ? meta : [];
  const find = names => rows.find(m => names.includes(String(m.key).toLowerCase()) && typeof m.value === 'string')?.value;
  const pdf = rows.find(m => typeof m.value === 'string' && /^https:\/\//.test(m.value) && /\.pdf(?:[?#]|$)/i.test(m.value));
  const b64 = rows.find(m => typeof m.value === 'string' && m.value.startsWith('JVBERi0'));
  return { label_url: pdf?.value || existing.label_url || null, label_base64: b64?.value || existing.label_base64 || null, tracking_number: find(['tracking_number','_tracking_number','parcel_id','shipment_id']) || existing.tracking_number || null, tracking_url: find(['tracking_url']) || existing.tracking_url || null };
}
async function wcRequest(url, method, authorization, body) {
  const res = await fetch(url, { method, headers: { Authorization: authorization, 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(15000) });
  if (!res.ok) throw Error(`WooCommerce ${method} HTTP ${res.status}`);
  return res.json();
}
async function syncWoo(order) {
  const store = (process.env.WC_STORE_URL || process.env.WC_BASE_URL || '').replace(/\/+$/, '');
  const ck = process.env.WC_CONSUMER_KEY, cs = process.env.WC_CONSUMER_SECRET;
  if (!store.startsWith('https://') || !ck || !cs) throw Error('WooCommerce HTTPS URL or credentials missing');
  const url = `${store}/wp-json/wc/v3/orders/${encodeURIComponent(order.order_id || order.id)}`;
  const authorization = `Basic ${Buffer.from(`${ck}:${cs}`).toString('base64')}`;
  let wc = await wcRequest(url, 'GET', authorization);
  if (String(process.env.WC_DRY_RUN ?? 'true').toLowerCase() !== 'false') return { wc_sync_status: 'dry_run', wc_dry_run: true, wc_sync_error: null, ...labelMetadata(wc.meta_data, order) };
  if (wc.status !== 'completed') {
    const shipping = { address_1: order.shipping_address_1 || '', postcode: order.shipping_postcode || '', city: order.shipping_city || '', country: order.shipping_country || 'SE' };
    wc = await wcRequest(url, 'PUT', authorization, { status: 'completed', shipping, meta_data: [
      ...(order.total_weighed_kg ? [{ key: '_parcel_weight_kg', value: String(order.total_weighed_kg) }] : []),
      ...(order.completed_by ? [{ key: '_packed_by', value: String(order.completed_by) }] : []),
      ...(order.tracking_number ? [{ key: 'tracking_number', value: String(order.tracking_number) }] : []),
    ] });
  }
  return { wc_sync_status: 'succeeded', wc_dry_run: false, wc_synced_at_utc: now(), wc_sync_error: null, ...labelMetadata(wc.meta_data, order) };
}
app.timer('syncPendingWooOrders', { schedule: '0 * * * * *', handler: async (_timer, ctx) => {
  try {
    const { resources } = await container().items.query({ query: `SELECT TOP 20 * FROM c WHERE c.status = 'done' AND (c.wc_sync_status IN ('pending','failed') OR (c.wc_sync_status = 'processing' AND c.wc_sync_started_at_utc < @stale)) AND (NOT IS_DEFINED(c.wc_next_attempt_utc) OR c.wc_next_attempt_utc <= @now)`, parameters: [{ name: '@now', value: now() }, { name: '@stale', value: new Date(Date.now() - 5 * 60000).toISOString() }] }).fetchAll();
    for (const order of resources) try {
      const claimed = (await container().item(order.id, order.id).replace({ ...order, wc_sync_status: 'processing', wc_sync_started_at_utc: now() }, { accessCondition: { type: 'IfMatch', condition: order._etag } })).resource;
      let fields;
      try { fields = await syncWoo(claimed); }
      catch (e) { const tries = (claimed.wc_sync_attempts || 0) + 1; fields = { wc_sync_status: 'failed', wc_sync_error: e.message.slice(0, 200), wc_sync_attempts: tries, wc_next_attempt_utc: new Date(Date.now() + Math.min(3600000, 60000 * 2 ** Math.min(tries, 6))).toISOString() }; }
      await container().item(order.id, order.id).replace({ ...claimed, ...fields }, { accessCondition: { type: 'IfMatch', condition: claimed._etag } });
    } catch (e) { ctx.warn(`Woo sync ${order.id}: ${e.message}`); }
  } catch (e) { ctx.error('Woo sync timer', e); }
}});

// Permanent public overview lane configuration. Never resets at midnight.
const LANES_ID = 'packing_overview_lanes';
async function laneConfig() {
  try {
    const result = await container().item(LANES_ID, LANES_ID).read();
    return result.resource || { id: LANES_ID, lanes: [null,null,null,null,null] };
  } catch (e) {
    if (Number(e.code ?? e.statusCode ?? e.status) === 404) return { id: LANES_ID, lanes: [null,null,null,null,null] };
    throw e;
  }
}
app.http('getPackingLanes', { methods: ['GET'], authLevel: 'anonymous', route: 'packing-lanes', handler: async (req, ctx) => {
  const a = auth(req); if (a.error) return a.error;
  try { const d = await laneConfig(); return reply(200, { lanes: d.lanes || [null,null,null,null,null], _etag: d._etag || null }); }
  catch (e) { return failure(ctx, e, 'getPackingLanes'); }
}});
app.http('savePackingLanes', { methods: ['POST'], authLevel: 'anonymous', route: 'packing-lanes', handler: async (req, ctx) => {
  const a = auth(req); if (a.error) return a.error;
  try {
    // Both packer and packadmin may assign lanes, but never manage PINs via this route.
    if (!a.user.userRoles.some(r => r === 'packer' || r === 'packadmin')) return reply(403, { error: 'ROLE_REQUIRED' });
    const body = await req.json();
    if (!Array.isArray(body.lanes) || body.lanes.length !== 5) return reply(400, { error: 'FIVE_LANES_REQUIRED' });
    const rosterDoc = await roster();
    const known = new Set((rosterDoc.packers || []).map(p => p.id));
    const lanes = body.lanes.map(id => id === '' || id == null ? null : id);
    if (lanes.some(id => id !== null && (typeof id !== 'string' || !known.has(id)))) return reply(400, { error: 'INVALID_PACKER' });
    const assigned = lanes.filter(Boolean);
    if (new Set(assigned).size !== assigned.length) return reply(400, { error: 'DUPLICATE_PACKER' });
    const old = await laneConfig();
    if ((old._etag || null) !== (body._etag || null)) return reply(409, { error: 'LANES_CONFLICT' });
    const doc = { id: LANES_ID, doc_type: 'config', lanes, updated_at_utc: now(), updated_by: a.user.userId };
    const resource = old._etag
      ? (await container().item(LANES_ID, LANES_ID).replace(doc, { accessCondition: { type: 'IfMatch', condition: old._etag } })).resource
      : (await container().items.create(doc)).resource;
    return reply(200, { lanes: resource.lanes, _etag: resource._etag });
  } catch (e) {
    ctx.error('savePackingLanes', e);
    const status = Number(e.code ?? e.statusCode ?? e.status);
    if (status === 409 || status === 412) return reply(409, { error: 'LANES_CONFLICT' });
    if (status === 400) return reply(400, { error: 'COSMOS_BAD_REQUEST' });
    if (status === 403) return reply(503, { error: 'COSMOS_ACCESS_DENIED' });
    return reply(500, { error: 'LANE_SAVE_FAILED', stage: 'COSMOS_WRITE', cosmos_status: Number.isFinite(status) ? status : null });
  }
}});


// Manual, one-way import: WooCommerce is read-only. No customer data is imported.
async function wooImportSnapshot(order) {
 const store = (process.env.WC_STORE_URL || process.env.WC_BASE_URL || '').replace(/\/+$/, '');
 const ck = process.env.WC_CONSUMER_KEY, cs = process.env.WC_CONSUMER_SECRET;
 if (!store.startsWith('https://') || !ck || !cs) throw Error('WOOCOMMERCE_NOT_CONFIGURED');
 const url = `${store}/wp-json/wc/v3/orders/${encodeURIComponent(order.order_id || order.id)}`;
 const wc = await wcRequest(url, 'GET', `Basic ${Buffer.from(`${ck}:${cs}`).toString('base64')}`);
 if (String(wc.id) !== String(order.order_id || order.id) || !Array.isArray(wc.line_items)) throw Error('INVALID_WOOCOMMERCE_ORDER');
 const lines = wc.line_items.map(x => ({ wc_line_item_id: Number(x.id), wc_product_id: Number(x.product_id || 0), wc_variation_id: Number(x.variation_id || 0), sku: String(x.sku || ''), product_name: String(x.name || ''), quantity_to_pack: Number(x.quantity) }));
 if (!lines.length || lines.length > 500 || lines.some(x => !Number.isSafeInteger(x.wc_line_item_id) || x.wc_line_item_id <= 0 || !x.product_name || !Number.isSafeInteger(x.quantity_to_pack) || x.quantity_to_pack < 1 || x.quantity_to_pack > 10000)) throw Error('INVALID_WOOCOMMERCE_LINES');
 if (new Set(lines.map(x => x.wc_line_item_id)).size !== lines.length) throw Error('DUPLICATE_WC_LINE_ID');
 const existing = normalizeLines(order).items;
 const used = new Set();
 const items = lines.map(x => {
   let candidates = existing.filter(y => !used.has(y.line_uid) && Number(y.wc_line_item_id) === x.wc_line_item_id);
   if (!candidates.length && x.sku) candidates = existing.filter(y => !used.has(y.line_uid) && !y.wc_line_item_id && String(y.sku || '') === x.sku);
   // Reject ambiguous legacy SKU matching rather than risk carrying picked state to wrong line.
   if (candidates.length > 1) throw Error('AMBIGUOUS_SKU_MATCH');
   const old = candidates[0];
   if (old) used.add(old.line_uid);
   const same = old && Number(old.quantity_to_pack) === x.quantity_to_pack && String(old.sku || '') === x.sku;
   return { ...(old || {}), ...x, line_uid: old?.line_uid || `wc-${x.wc_line_item_id}`, requires_weight: old?.requires_weight ?? false, picked: same ? !!old.picked : false, actual_weight_kg: same ? old.actual_weight_kg : null };
 });
 const changes = [
  ...items.filter(x => !existing.some(y => y.line_uid === x.line_uid)).map(x => ({ kind: 'added', name: x.product_name, before: 0, after: x.quantity_to_pack })),
  ...items.filter(x => existing.some(y => y.line_uid === x.line_uid && (Number(y.quantity_to_pack) !== x.quantity_to_pack || y.product_name !== x.product_name || String(y.sku || '') !== x.sku))).map(x => ({ kind: 'changed', name: x.product_name, before: existing.find(y => y.line_uid === x.line_uid).quantity_to_pack, after: x.quantity_to_pack })),
  ...existing.filter(y => !used.has(y.line_uid)).map(y => ({ kind: 'removed', name: y.product_name, before: y.quantity_to_pack, after: 0 }))
 ];
 const fingerprint = crypto.createHash('sha256').update(JSON.stringify(lines)).digest('hex');
 return { items, changes, fingerprint };
}
app.http('previewBlockedWooOrder', { methods: ['POST'], authLevel: 'anonymous', route: 'orders/woo-preview', handler: async (req, ctx) => {
 const a = auth(req, true); if (a.error) return a.error;
 try {
  if (!await packerSession(req, a.user)) return reply(403, { error: 'PACKER_SESSION_REQUIRED' });
  const body = await req.json(); if (!body?.id || !body?._etag) return reply(428, { error: 'ID_AND_ETAG_REQUIRED' });
  const { resource: order } = await container().item(String(body.id), String(body.id)).read();
  if (!order) return reply(404, { error: 'NOT_FOUND' });
  if (!order.blocked || !['to_pack','packing'].includes(order.status)) return reply(409, { error: 'BLOCKED_ACTIVE_ORDER_REQUIRED' });
  if (order._etag !== body._etag) return reply(409, { error: 'CONFLICT' });
  if (editLocked(order)) return reply(423, { error: 'ORDER_EDIT_LOCKED' });
  const snap = await wooImportSnapshot(order);
  return reply(200, { changes: snap.changes, fingerprint: snap.fingerprint, _etag: order._etag });
 } catch (e) { ctx.error('Woo preview failed', e); return reply(502, { error: 'WOO_PREVIEW_FAILED', detail: e.message }); }
}});
app.http('applyBlockedWooOrder', { methods: ['POST'], authLevel: 'anonymous', route: 'orders/woo-apply', handler: async (req, ctx) => {
 const a = auth(req, true); if (a.error) return a.error;
 try {
  if (!await packerSession(req, a.user)) return reply(403, { error: 'PACKER_SESSION_REQUIRED' });
  const body = await req.json(); if (!body?.id || !body?._etag || !/^[a-f0-9]{64}$/.test(body.fingerprint || '')) return reply(428, { error: 'PREVIEW_REQUIRED' });
  const id = String(body.id), { resource: order } = await container().item(id, id).read();
  if (!order) return reply(404, { error: 'NOT_FOUND' });
  if (!order.blocked || !['to_pack','packing'].includes(order.status)) return reply(409, { error: 'BLOCKED_ACTIVE_ORDER_REQUIRED' });
  if (order._etag !== body._etag) return reply(409, { error: 'CONFLICT' });
  if (editLocked(order)) return reply(423, { error: 'ORDER_EDIT_LOCKED' });
  const snap = await wooImportSnapshot(order);
  if (snap.fingerprint !== body.fingerprint) return reply(409, { error: 'WOOCOMMERCE_CHANGED_REPREVIEW' });
  if (!snap.changes.length) return reply(200, { ok: true, unchanged: true });
  const updated = { ...order, items: snap.items, woo_items_imported_at_utc: now(), woo_items_imported_by: a.user.userId };
  const { resource } = await container().item(id, id).replace(updated, { accessCondition: { type: 'IfMatch', condition: order._etag } });
  return reply(200, { ok: true, _etag: resource._etag, changes: snap.changes });
 } catch (e) { if (e.code === 412) return reply(409, { error: 'CONFLICT' }); ctx.error('Woo import failed', e); return reply(502, { error: 'WOO_IMPORT_FAILED', detail: e.message }); }
}});
