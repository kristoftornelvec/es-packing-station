const { app } = require("@azure/functions");
const { CosmosClient } = require("@azure/cosmos");

function getUserRoles(request) {
  const header = request.headers.get("x-ms-client-principal");
  if (!header) return [];
  try {
    const decoded = Buffer.from(header, "base64").toString("utf8");
    const principal = JSON.parse(decoded);
    return Array.isArray(principal.userRoles) ? principal.userRoles : [];
  } catch {
    return [];
  }
}

function getContainer() {
  const client = new CosmosClient(process.env.COSMOS_CONNECTION_STRING);
  return client.database("packing_db").container("orders");
}

// GET /api/orders -> fetches all active/done packing orders sorted oldest-first (excludes config docs)
app.http("getOrders", {
  methods: ["GET"],
  authLevel: "anonymous",
  route: "orders",
  handler: async (request, context) => {
    try {
      const container = getContainer();
      const { resources } = await container.items
        .query(
          "SELECT * FROM c WHERE c.id != 'packers_config' AND (NOT IS_DEFINED(c.doc_type) OR c.doc_type != 'config') ORDER BY c.order_created_utc ASC"
        )
        .fetchAll();
      return { status: 200, jsonBody: resources };
    } catch (err) {
      context.error("Cosmos GET orders error:", err);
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
      context.error("Cosmos POST orders error:", err);
      return { status: 500, jsonBody: { error: err.message } };
    }
  },
});

// GET /api/packers -> fetches shared packer roster & PIN settings
app.http("getPackers", {
  methods: ["GET"],
  authLevel: "anonymous",
  route: "packers",
  handler: async (request, context) => {
    try {
      const container = getContainer();
      const { resources } = await container.items
        .query("SELECT * FROM c WHERE c.id = 'packers_config'")
        .fetchAll();

      if (resources.length === 0) {
        return { status: 200, jsonBody: { id: "packers_config", packers: [] } };
      }
      return { status: 200, jsonBody: resources[0] };
    } catch (err) {
      context.error("Cosmos GET packers error:", err);
      return { status: 500, jsonBody: { error: err.message } };
    }
  },
});

// POST /api/packers -> saves shared packer roster & PIN settings (packadmin only)
app.http("savePackers", {
  methods: ["POST"],
  authLevel: "anonymous",
  route: "packers",
  handler: async (request, context) => {
    try {
      const roles = getUserRoles(request);
      if (!roles.includes("packadmin")) {
        return {
          status: 403,
          jsonBody: { error: "Endast användare med rollen packadmin får ändra packarlistan." },
        };
      }

      const body = await request.json();
      const container = getContainer();
      const doc = {
        id: "packers_config",
        doc_type: "config",
        packers: Array.isArray(body.packers) ? body.packers : [],
        updated_at_utc: new Date().toISOString(),
      };
      const { resource } = await container.items.upsert(doc);
      return { status: 200, jsonBody: resource };
    } catch (err) {
      context.error("Cosmos POST packers error:", err);
      return { status: 500, jsonBody: { error: err.message } };
    }
  },
});