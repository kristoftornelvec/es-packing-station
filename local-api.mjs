import express from "express";
import fs from "fs";
import { createRequire } from "module";

const require = createRequire(import.meta.url);
const { CosmosClient } = require("./api/node_modules/@azure/cosmos");

// Read COSMOS_CONNECTION_STRING from api/local.settings.json
const localSettings = JSON.parse(fs.readFileSync("./api/local.settings.json", "utf8"));
const connStr = localSettings.Values.COSMOS_CONNECTION_STRING;

const client = new CosmosClient(connStr);
const container = client.database("packing_db").container("orders");

const app = express();
app.use(express.json());

app.get("/api/orders", async (req, res) => {
  try {
    const { resources } = await container.items
      .query("SELECT * FROM c ORDER BY c.order_created_utc ASC")
      .fetchAll();
    res.status(200).json(resources);
  } catch (err) {
    console.error("Cosmos GET error:", err);
    res.status(500).json({ error: err.message });
  }
});

app.post("/api/orders", async (req, res) => {
  try {
    const body = req.body;

    if (Array.isArray(body)) {
      const results = [];
      for (const item of body) {
        const id = String(item.id || item.order_id);
        const doc = { ...item, id };
        try {
          const { resource } = await container.items.create(doc);
          results.push(resource);
        } catch (createErr) {
          if (createErr.code !== 409) throw createErr;
        }
      }
      return res.status(200).json(results);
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

    res.status(200).json(resource);
  } catch (err) {
    if (err.code === 412) {
      return res.status(409).json({
        error: "CONFLICT",
        message: "Ordern har precis uppdaterats av en annan packare.",
      });
    }
    console.error("Cosmos POST error:", err);
    res.status(500).json({ error: err.message });
  }
});

app.listen(7071, () => {
  console.log("Local Cosmos API running on http://localhost:7071");
});