const { app } = require("@azure/functions");
const { CosmosClient } = require("@azure/cosmos");

function getContainer() {
  const client = new CosmosClient(process.env.COSMOS_CONNECTION_STRING);
  return client.database("packing_db").container("orders");
}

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

function extractLabelMetadata(meta, existingDoc, orderDoc) {
  const trackingMeta = meta.find(
    (m) =>
      typeof m.value === "string" &&
      /^(tracking_number|_tracking_number|parcel_id|shipment_id)$/i.test(m.key)
  );
  const trackingNumber = trackingMeta ? trackingMeta.value : existingDoc.tracking_number || null;

  const trackingUrlMeta = meta.find(
    (m) => typeof m.value === "string" && /^tracking_url$/i.test(m.key)
  );

  // Look only for an actual PDF label URL (exclude customer tracking pages like hamta.dhl.com)
  const labelUrlMeta = meta.find(
    (m) =>
      typeof m.value === "string" &&
      (m.value.startsWith("http://") || m.value.startsWith("https://")) &&
      !/hamta\.dhl\.com|tracking_url/i.test(`${m.key} ${m.value}`) &&
      /\.pdf|label|waybill|unifaun|nshift|shipmondo/i.test(`${m.key} ${m.value}`)
  );

  const labelBase64Meta = meta.find(
    (m) => typeof m.value === "string" && m.value.startsWith("JVBERi0")
  );

  return {
    label_url: labelUrlMeta ? labelUrlMeta.value : existingDoc.label_url || null,
    label_base64: labelBase64Meta ? labelBase64Meta.value : existingDoc.label_base64 || null,
    tracking_number: trackingNumber,
    tracking_url: trackingUrlMeta ? trackingUrlMeta.value : existingDoc.tracking_url || null,
    wc_meta_keys: meta.map((m) => m.key),
  };
}

async function syncOrderToWooCommerce(orderDoc, context) {
  const storeUrl = (process.env.WC_STORE_URL || "").replace(/\/+$/, "");
  const ck = process.env.WC_CONSUMER_KEY;
  const cs = process.env.WC_CONSUMER_SECRET;

  // Defaults to true (safe dry-run) unless explicitly set to "false"
  const isDryRun = String(process.env.WC_DRY_RUN ?? "true").toLowerCase() !== "false";

  if (!storeUrl || !ck || !cs) {
    context.warn("WooCommerce env vars (WC_STORE_URL / WC_CONSUMER_KEY / WC_CONSUMER_SECRET) missing.");
    return { wc_sync_error: "Saknar WC_STORE_URL, WC_CONSUMER_KEY eller WC_CONSUMER_SECRET i Azure." };
  }

  const wcOrderId = orderDoc.order_id || orderDoc.id;
  const authParams = new URLSearchParams({
    consumer_key: ck.trim(),
    consumer_secret: cs.trim(),
  });
  const endpoint = `${storeUrl}/wp-json/wc/v3/orders/${wcOrderId}?${authParams.toString()}`;
//  const authHeader = "Basic " + Buffer.from(`${ck}:${cs}`).toString("base64");
//  const endpoint = `${storeUrl}/wp-json/wc/v3/orders/${wcOrderId}`;

  const shippingUpdate = {
    address_1: orderDoc.shipping_address_1 || "",
    postcode: orderDoc.shipping_postcode || "",
    city: orderDoc.shipping_city || "",
    country: orderDoc.shipping_country || "SE",
  };

  const extraMeta = [
    ...(orderDoc.total_weighed_kg
      ? [{ key: "_parcel_weight_kg", value: String(orderDoc.total_weighed_kg) }]
      : []),
    ...(orderDoc.completed_by
      ? [{ key: "_packed_by", value: String(orderDoc.completed_by) }]
      : []),
  ];

  // =========================================================================
  // DRY RUN MODE (WC_DRY_RUN=true): Read-only GET, zero changes in WooCommerce
  // =========================================================================
  if (isDryRun) {
    context.log(`[DRY RUN] Fetching WooCommerce order #${wcOrderId} without modifying it.`);
    const getRes = await fetch(endpoint, {
      method: "GET",
      headers: {
        "Content-Type": "application/json",
      },
    });

    if (!getRes.ok) {
      const errText = await getRes.text();
      throw new Error(`WooCommerce GET (${getRes.status}): ${errText.slice(0, 200)}`);
    }

    const wcOrder = await getRes.json();
    const meta = Array.isArray(wcOrder.meta_data) ? wcOrder.meta_data : [];
    const extracted = extractLabelMetadata(meta, orderDoc);

    return {
      wc_dry_run: true,
      wc_synced_at_utc: new Date().toISOString(),
      wc_sync_error: null,
      wc_dry_run_preview: {
        would_update_shipping: shippingUpdate,
        would_set_status: "completed",
        would_add_meta: extraMeta,
        current_wc_status: wcOrder.status,
        current_wc_shipping: wcOrder.shipping,
      },
      ...extracted,
    };
  }

  // =========================================================================
  // LIVE PRODUCTION MODE (WC_DRY_RUN=false):
  // Step 1: Update shipping address first so the DHL plugin uses the new address
  // Step 2: Set status to "completed" to trigger DHL label generation
  // =========================================================================
  if (orderDoc.address_modified_at_utc) {
    const addrRes = await fetch(endpoint, {
      method: "PUT",
      headers: {
        Authorization: authHeader,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ shipping: shippingUpdate }),
    });

    if (!addrRes.ok) {
      const errText = await addrRes.text();
      throw new Error(`WooCommerce address PUT (${addrRes.status}): ${errText.slice(0, 200)}`);
    }
  }

  const completeRes = await fetch(endpoint, {
    method: "PUT",
    headers: {
      Authorization: authHeader,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      status: "completed",
      shipping: shippingUpdate,
      meta_data: extraMeta,
    }),
  });

  if (!completeRes.ok) {
    const errText = await completeRes.text();
    throw new Error(`WooCommerce complete PUT (${completeRes.status}): ${errText.slice(0, 200)}`);
  }

  const wcOrder = await completeRes.json();
  const meta = Array.isArray(wcOrder.meta_data) ? wcOrder.meta_data : [];
  const extracted = extractLabelMetadata(meta, orderDoc);

  return {
    wc_dry_run: false,
    wc_synced_at_utc: new Date().toISOString(),
    wc_sync_error: null,
    ...extracted,
  };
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
        .query(
          "SELECT * FROM c WHERE c.id != 'packers_config' AND (NOT IS_DEFINED(c.doc_type) OR c.doc_type != 'config') ORDER BY c.order_created_utc ASC"
        )
        .fetchAll();
      return { status: 200, jsonBody: resources.filter(Boolean) };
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

      // Trigger WooCommerce sync when order transitions to "done"
      let wcSyncFields = {};
      const shouldSyncWc =
        docToSave.status === "done" &&
        (!docToSave.wc_synced_at_utc || docToSave.wc_dry_run === true);

      if (shouldSyncWc) {
        try {
          wcSyncFields = await syncOrderToWooCommerce(docToSave, context);
        } catch (wcErr) {
          context.error("WooCommerce label sync failed:", wcErr);
          wcSyncFields = { wc_sync_error: wcErr.message };
        }
      }

      const finalDocToSave = { ...docToSave, ...wcSyncFields };
      const requestOptions = _etag
        ? { accessCondition: { type: "IfMatch", condition: _etag } }
        : undefined;

      const { resource } = await container
        .item(id, id)
        .replace(finalDocToSave, requestOptions);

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