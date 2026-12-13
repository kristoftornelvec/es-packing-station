const { app } = require('@azure/functions');
const { CosmosClient } = require('@azure/cosmos');
const { processCompletedOrder } = require('../dhlService');

// ==============================================================================
// COSMOS DB CONNECTION (Matches your existing env var names or standard defaults)
// ==============================================================================
const connStr =
  process.env.COSMOS_CONNECTION_STRING ||
  process.env.Es_packing_station_CosmosDB ||
  process.env.COSMOS_DB_CONNECTION_STRING ||
  '';

const dbName = process.env.COSMOS_DB_NAME || 'packing_db';
const ordersContainerName = process.env.COSMOS_ORDERS_CONTAINER || 'orders';
const historyContainerName = process.env.COSMOS_HISTORY_CONTAINER || 'history';
const packersContainerName = process.env.COSMOS_PACKERS_CONTAINER || 'packers';

let dbClient = null;
function getContainers() {
  if (!connStr) {
    throw new Error('Missing COSMOS_CONNECTION_STRING environment variable.');
  }
  if (!dbClient) {
    const client = new CosmosClient(connStr);
    dbClient = client.database(dbName);
  }
  return {
    ordersContainer: dbClient.container(ordersContainerName),
    historyContainer: dbClient.container(historyContainerName),
    packersContainer: dbClient.container(packersContainerName),
  };
}

// ==============================================================================
// HELPER: RESOLVE ACTIVE PACKER FROM x-packer-session HEADER
// ==============================================================================
async function resolvePacker(request, packersContainer) {
  const sessionHeader = request.headers.get('x-packer-session') || '';
  if (!sessionHeader) return null;

  // Supports both plain packer ID session tokens or JSON/base64 session payloads
  try {
    const decoded = JSON.parse(Buffer.from(sessionHeader, 'base64').toString('utf8'));
    if (decoded?.id && decoded?.name) return decoded;
  } catch {
    // Fallback: look up packer in roster or return session identifier
  }

  try {
    const { resources } = await packersContainer.items
      .query('SELECT * FROM c')
      .fetchAll();
    const roster = resources.flatMap((r) => (Array.isArray(r.packers) ? r.packers : [r]));
    const found = roster.find(
      (p) => p.id === sessionHeader || p.session === sessionHeader
    );
    if (found) return { id: found.id, name: found.name };
  } catch {
    // Ignore if packers container isn't queried this way
  }

  return { id: sessionHeader, name: sessionHeader };
}

// ==============================================================================
// 1. GET & POST /api/orders
// ==============================================================================
app.http('orders', {
  methods: ['GET', 'POST'],
  authLevel: 'anonymous',
  route: 'orders',
  handler: async (request, context) => {
    try {
      const { ordersContainer, packersContainer } = getContainers();

      // --- GET /api/orders: Return all active orders (to_pack, packing, done) ---
      if (request.method === 'GET') {
        const { resources } = await ordersContainer.items
          .query('SELECT * FROM c WHERE IS_DEFINED(c.order_id)')
          .fetchAll();
        return {
          status: 200,
          jsonBody: resources,
        };
      }

      // --- POST /api/orders: Mutate order state ---
      const body = await request.json();
      const { id, _etag, action, items, address } = body || {};
      if (!id || !action) {
        return { status: 400, jsonBody: { error: 'Missing order id or action.' } };
      }

      const packer = await resolvePacker(request, packersContainer);
      if (!packer) {
        return { status: 403, jsonBody: { error: 'PACKER_SESSION_REQUIRED', message: 'PACKER_SESSION_REQUIRED' } };
      }

      const docId = String(id);
      const { resource: existing } = await ordersContainer.item(docId, docId).read();
      if (!existing) {
        return { status: 404, jsonBody: { error: `Order ${docId} not found.` } };
      }

      if (_etag && existing._etag && _etag !== existing._etag) {
        return { status: 409, jsonBody: { error: 'Conflict: order modified by another user.' } };
      }

      const nowIso = new Date().toISOString();
      let updated = { ...existing };

      switch (action) {
        case 'claim':
        case 'takeover':
          updated.status = 'packing';
          updated.assigned_to = packer.name;
          updated.assigned_to_id = packer.id;
          updated.claimed_at = nowIso;
          break;

        case 'release':
          updated.status = 'to_pack';
          updated.assigned_to = null;
          updated.assigned_to_id = null;
          break;

        case 'reopen':
          updated.status = 'packing';
          updated.assigned_to = packer.name;
          updated.assigned_to_id = packer.id;
          break;

        case 'update':
          if (Array.isArray(items)) updated.items = items;
          if (address && typeof address === 'object') {
            updated.shipping_address_1 = address.shipping_address_1 ?? updated.shipping_address_1;
            updated.shipping_postcode = address.shipping_postcode ?? updated.shipping_postcode;
            updated.shipping_city = address.shipping_city ?? updated.shipping_city;
            updated.shipping_country = address.shipping_country ?? updated.shipping_country;
          }
          break;

        case 'complete':
          if (Array.isArray(items)) updated.items = items;
          updated.status = 'done';
          updated.packed_at = nowIso;
          updated.assigned_to = updated.assigned_to || packer.name;
          updated.assigned_to_id = updated.assigned_to_id || packer.id;
          updated.wc_sync_status = 'processing';
          break;

        default:
          return { status: 400, jsonBody: { error: `Unknown action: ${action}` } };
      }

      // Persist state change immediately
      const { resource: saved } = await ordersContainer.items.upsert(updated);

      // If 'complete', run Step 1 (DHL) -> Step 2 (WooCommerce) with live Cosmos patches
      if (action === 'complete') {
        try {
          await processCompletedOrder(saved, {
            dhlOptions: { productCode: saved.dhl_product_code || '102' },
            markCompleted: true,
            onProgress: async (patch) => {
              const ops = Object.entries(patch).map(([key, value]) => ({
                op: 'set',
                path: `/${key}`,
                value,
              }));
              await ordersContainer.item(docId, docId).patch(ops);
            },
          });
        } catch (pipelineErr) {
          context.error(`Order #${docId} DHL/WooCommerce pipeline failed:`, pipelineErr);
          // Error details are already patched onto the Cosmos document by processCompletedOrder
        }

        const { resource: finalDoc } = await ordersContainer.item(docId, docId).read();
        return { status: 200, jsonBody: finalDoc };
      }

      return { status: 200, jsonBody: saved };
    } catch (err) {
      context.error('Error in /api/orders:', err);
      return {
        status: err.code === 404 ? 404 : 500,
        jsonBody: { error: err.message || 'Internal server error' },
      };
    }
  },
});

// ==============================================================================
// 2. GET /api/orders/history
// ==============================================================================
app.http('ordersHistory', {
  methods: ['GET'],
  authLevel: 'anonymous',
  route: 'orders/history',
  handler: async (request, context) => {
    try {
      const { historyContainer } = getContainers();
      const pageSize = Math.min(200, Math.max(1, Number(request.query.get('pageSize') || 50)));
      const continuation = request.query.get('continuation') || undefined;

      const iterator = historyContainer.items.query(
        'SELECT * FROM c WHERE IS_DEFINED(c.order_id) ORDER BY c._ts DESC',
        { maxItemCount: pageSize, continuationToken: continuation }
      );

      const page = await iterator.fetchNext();
      return {
        status: 200,
        jsonBody: {
          orders: page.resources || [],
          continuation: page.continuationToken || null,
        },
      };
    } catch (err) {
      // If 'history' container hasn't been created yet, return an empty list instead of 404
      if (err.code === 404) {
        return { status: 200, jsonBody: { orders: [], continuation: null } };
      }
      context.error('Error in /api/orders/history:', err);
      return { status: 500, jsonBody: { error: err.message } };
    }
  },
});

// ==============================================================================
// 3. POST /api/orders/import
// ==============================================================================
app.http('ordersImport', {
  methods: ['POST'],
  authLevel: 'anonymous',
  route: 'orders/import',
  handler: async (request, context) => {
    try {
      const { ordersContainer } = getContainers();
      const rows = await request.json();
      if (!Array.isArray(rows)) {
        return { status: 400, jsonBody: { error: 'Expected JSON array.' } };
      }

      let created = 0;
      let skipped = 0;
      const errors = [];

      for (const row of rows) {
        const oid = String(row.id ?? row.order_id ?? '');
        if (!oid) continue;
        try {
          await ordersContainer.items.create({
            ...row,
            id: oid,
            status: 'to_pack',
            assigned_to: null,
          });
          created++;
        } catch (err) {
          if (err.code === 409) {
            skipped++;
          } else {
            errors.push({ id: oid, error: err.message });
          }
        }
      }

      return { status: 200, jsonBody: { created, skipped, errors } };
    } catch (err) {
      context.error('Error in /api/orders/import:', err);
      return { status: 500, jsonBody: { error: err.message } };
    }
  },
});