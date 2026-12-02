const { app } = require("@azure/functions");
const { CosmosClient } = require("@azure/cosmos");

function getContainer() {
  const client = new CosmosClient(process.env.COSMOS_CONNECTION_STRING);
  return client.database("packing_db").container("orders");
}

// GET /api/orders -> fetches all active/done packing orders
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

// POST /api/orders -> upserts one or multiple orders (claim, pick item, complete, or bulk import)
app.http("upsertOrders", {
  methods: ["POST"],
  authLevel: "anonymous",
  route: "orders",
  handler: async (request, context) => {
    try {
      const body = await request.json();
      const items = Array.isArray(body) ? body : [body];
      const container = getContainer();

      const results = [];
      for (const item of items) {
        const doc = { ...item, id: String(item.id || item.order_id) };
        const { resource } = await container.items.upsert(doc);
        results.push(resource);
      }
      return { status: 200, jsonBody: results };
    } catch (err) {
      context.error("Cosmos POST error:", err);
      return { status: 500, jsonBody: { error: err.message } };
    }
  },
});