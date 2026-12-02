const { app } = require("@azure/functions");
const { CosmosClient } = require("@azure/cosmos");

function getContainer() {
  const client = new CosmosClient(process.env.COSMOS_CONNECTION_STRING);
  return client.database("packing_db").container("orders");
}

// GET /api/orders -> fetches all active/done packing orders sorted oldest-first
app.http("getOrders", {
  methods: ["GET"],
  authLevel: "anonymous",
  route: "orders",
  handler: async (request, context) => {
    try {
      const container = getContainer();
      const { resources } = await container.items
        .query("SELECT * FROM c ORDER BY c.order_created_utc ASC")
        .fetchAll();
      return { status: 200, jsonBody: resources };
    } catch (err) {
      context.error("Cosmos GET error:", err);
      return { status: 500, jsonBody: { error: err.message } };
    }
  },
});

// POST /api/orders -> updates a single order with _etag locking OR bulk-inserts new orders
app.http("upsertOrders", {
  methods: ["POST"],
  authLevel: "anonymous",
  route: "orders",
  handler: async (request, context) => {
    try {
      const body = await request.json();
      const container = getContainer();

      // 1. Bulk import (array of orders from warehouse.packing_queue):
      // Uses create() so existing active/completed orders are never overwritten
      if (Array.isArray(body)) {
        const results = [];
        for (const item of body) {
          const id = String(item.id || item.order_id);
          const { _etag, _rid, _self, _attachments, _ts, ...cleanFields } = item;
          const doc = { ...cleanFields, id };
          try {
            const { resource } = await container.items.create(doc);
            results.push(resource);
          } catch (createErr) {
            if (createErr.code !== 409) throw createErr;
          }
        }
        return { status: 200, jsonBody: results };
      }

      // 2. Single-order update (claim, toggle picked item, complete, reopen):
      // Enforces optimistic concurrency via Cosmos DB _etag (IfMatch)
      const id = String(body.id || body.order_id);
      const { _etag, _rid, _self, _attachments, _ts, ...cleanFields } = body;
      const docToSave = { ...cleanFields, id };

      const requestOptions = _etag
        ? { accessCondition: { type: "IfMatch", condition: _etag } }
        : undefined;

      const { resource } = await container
        .item(id, id)
        .replace(docToSave, requestOptions);

      return { status: 200, jsonBody: resource };
    } catch (err) {
      if (err.code === 412) {
        return {
          status: 409,
          jsonBody: {
            error: "CONFLICT",
            message: "Ordern har precis uppdaterats av en annan packare.",
          },
        };
      }
      context.error("Cosmos POST error:", err);
      return { status: 500, jsonBody: { error: err.message } };
    }
  },
});