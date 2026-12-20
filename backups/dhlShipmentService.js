/**
 * dhlShipmentService.js (CommonJS)
 *
 * 1. Builds a DHL Freight Sweden shipment payload from a Cosmos/WooCommerce order.
 * 2. Calls DHL Print API (`POST /print/printdocuments`) to create the shipment & generate the PDF label.
 * 3. Extracts the generated `shipmentId` (tracking number) and decoded PDF `Buffer` + Base64 string.
 * 4. Optionally updates WooCommerce with `tracking_number` and `status: "completed"`.
 */

const isSandbox = process.env.DHL_ENV === 'sandbox';

const CONFIG = {
  wcBaseUrl: (process.env.WC_BASE_URL || 'https://www.eldsbergachark.se').replace(/\/$/, ''),
  wcConsumerKey: process.env.WC_CONSUMER_KEY || '',
  wcConsumerSecret: process.env.WC_CONSUMER_SECRET || '',
  dhlBaseUrl: isSandbox
    ? 'https://test-api.freight-logistics.dhl.com/printapi/v1'
    : 'https://api.freight-logistics.dhl.com/printapi/v1',
  dhlClientKey: isSandbox
    ? process.env.DHL_CLIENT_KEY_TEST || ''
    : process.env.DHL_CLIENT_KEY || '',
  dhlCustomerNumber: process.env.DHL_CUSTOMER_NUMBER || '',
  // Sender (Consignor) details — Eldsberga Chark
  consignor: {
    name: process.env.DHL_SENDER_NAME || 'Eldsberga Chark AB',
    contactName: process.env.DHL_SENDER_CONTACT || 'Packstation',
    street: process.env.DHL_SENDER_STREET || 'Eldsbergavägen',
    streetNumber: process.env.DHL_SENDER_STREET_NO || '1',
    cityName: process.env.DHL_SENDER_CITY || 'Eldsberga',
    postalCode: process.env.DHL_SENDER_POSTCODE || '30597',
    countryCode: 'SE',
    phone: process.env.DHL_SENDER_PHONE || '+463542000',
    email: process.env.DHL_SENDER_EMAIL || 'order@eldsbergachark.se',
  },
  timeoutMs: 15000,
};

function assertConfig({ requireWooCommerce = false } = {}) {
  if (!CONFIG.dhlClientKey) {
    const missingVar = isSandbox ? 'DHL_CLIENT_KEY_TEST' : 'DHL_CLIENT_KEY';
    throw new Error(`Missing ${missingVar} environment variable.`);
  }
  if (!CONFIG.dhlCustomerNumber) {
    throw new Error('Missing DHL_CUSTOMER_NUMBER environment variable.');
  }
  if (requireWooCommerce && (!CONFIG.wcConsumerKey || !CONFIG.wcConsumerSecret)) {
    throw new Error('Missing WC_CONSUMER_KEY or WC_CONSUMER_SECRET environment variables.');
  }
}

/**
 * Splits a Swedish street line like "Storgatan 12B" into { street: "Storgatan", streetNumber: "12B" }
 */
function splitStreetAndNumber(addressLine) {
  const clean = String(addressLine || '').trim();
  const match = clean.match(/^(.*?)\s+(\d+\s*[a-zA-Z0-9\-\/]*)$/);
  if (match) {
    return { street: match[1].trim(), streetNumber: match[2].trim() };
  }
  return { street: clean || 'Okänd gata', streetNumber: '1' };
}

/**
 * Calculates total weight in kg from packed items (falls back to 2.0 kg if no item weights exist)
 */
function calculateTotalWeightKg(items = []) {
  const sum = items.reduce((acc, it) => {
    const qty = Number(it.quantity_to_pack || it.quantity || 1);
    const weight = Number(it.actual_weight_kg ?? it.weight_kg ?? 0);
    return acc + (weight > 0 ? weight : 0.5 * qty);
  }, 0);
  return Math.max(0.5, Number(sum.toFixed(2)));
}

/**
 * Builds the DHL `/print/printdocuments` JSON payload from your Cosmos order document.
 * Default productCode: "103" (DHL Service Point) or "102" (DHL Paket).
 */
function buildDhlShipmentPayload(order, options = {}) {
  const {
    productCode = '103', // "103" = DHL Service Point (B2C), "102" = DHL Paket (B2B)
    servicePointId = order.service_point_id || null, // Required for productCode "103" unless auto-assigned
    totalWeightKg = calculateTotalWeightKg(order.items),
  } = options;

  const { street, streetNumber } = splitStreetAndNumber(order.shipping_address_1);
  const cleanPostcode = String(order.shipping_postcode || '').replace(/\s+/g, '');

  const parties = [
    {
      id: CONFIG.dhlCustomerNumber,
      type: 'Consignor',
      name: CONFIG.consignor.name,
      contactName: CONFIG.consignor.contactName,
      address: {
        street: CONFIG.consignor.street,
        streetNumber: CONFIG.consignor.streetNumber,
        cityName: CONFIG.consignor.cityName,
        postalCode: CONFIG.consignor.postalCode,
        countryCode: CONFIG.consignor.countryCode,
      },
      phone: CONFIG.consignor.phone,
      email: CONFIG.consignor.email,
    },
    {
      type: 'Consignee',
      name: order.recipient_name || 'Kund',
      contactName: order.recipient_name || 'Kund',
      address: {
        street,
        streetNumber,
        cityName: order.shipping_city || '',
        postalCode: cleanPostcode,
        countryCode: order.shipping_country || 'SE',
      },
      phone: order.recipient_phone || '',
      email: order.customer_email || '',
    },
  ];

  // If shipping via DHL Service Point (103) and a service point ID is provided, include AccessPoint
  if (productCode === '103' && servicePointId) {
    parties.push({
      type: 'AccessPoint',
      dhlNetworkId: String(servicePointId),
      subType: 'ParcelShop',
    });
  }

  return {
    shipment: {
      id: String(order.order_number || order.order_id || order.id),
      productCode,
      shippingDate: new Date().toISOString(),
      totalNumberOfPieces: 1,
      totalWeight: totalWeightKg,
      goodsDescription: 'Charkuterier / Livsmedel',
      payerCode: {
        code: 'S', // Sender pays
      },
      parties,
      pieces: [
        {
          packageType: 'PC',
          numberOfPieces: 1,
          weight: totalWeightKg,
          length: 30,
          width: 20,
          height: 15,
        },
      ],
    },
    options: {
      label: true,
      shipmentList: false,
      shipmentListType: 'Consignee',
      waybill: false,
      guarantee: false,
      returnLabel: false,
      licensePlateBarCode: 'GS1',
      pageOptions: {
        pageType: 'Label',
        outputType: 'PDF',
        marginLeft: 0,
        marginTop: 0,
        padding: 0,
        paddingTop: 0,
      },
      qrCode: false,
    },
  };
}

/**
 * Calls POST /print/printdocuments to create the DHL shipment and return shipmentId + PDF label
 */
async function createDhlShipmentAndLabel(order, options = {}) {
  assertConfig({ requireWooCommerce: false });

  const endpoint = `${CONFIG.dhlBaseUrl}/print/printdocuments`;
  const requestBody = buildDhlShipmentPayload(order, options);

  const response = await fetch(endpoint, {
    method: 'POST',
    headers: {
      Accept: 'application/json',
      'Content-Type': 'application/json',
      'client-key': CONFIG.dhlClientKey,
    },
    body: JSON.stringify(requestBody),
    signal: AbortSignal.timeout(CONFIG.timeoutMs),
  });

  if (!response.ok) {
    const errorBody = await response.text();
    throw new Error(
      `DHL Create/Print API HTTP error for order #${order.order_number} (HTTP ${response.status}): ${errorBody}`
    );
  }

  const payload = await response.json();

  if (payload?.status && String(payload.status).toLowerCase() === 'error') {
    const details = payload.validationErrors
      ? JSON.stringify(payload.validationErrors)
      : payload.errorMessage || JSON.stringify(payload);
    throw new Error(`DHL rejected shipment for order #${order.order_number}: ${details}`);
  }

  const base64Pdf = extractBase64Pdf(payload);
  if (!base64Pdf) {
    throw new Error(
      `No Base64 PDF found in DHL response for order #${order.order_number}: ` +
        JSON.stringify(payload).slice(0, 500)
    );
  }

  const pdfBuffer = Buffer.from(base64Pdf, 'base64');
  if (pdfBuffer.subarray(0, 5).toString('ascii') !== '%PDF-') {
    throw new Error(`Decoded data for order #${order.order_number} is not a valid PDF file.`);
  }

  // Extract DHL's assigned shipment ID / tracking number from response
  const trackingNumber =
    payload?.shipmentId ||
    payload?.shipments?.[0]?.id ||
    payload?.documents?.[0]?.shipmentId ||
    String(order.order_number || order.id);

  return {
    trackingNumber: String(trackingNumber),
    base64Pdf,
    pdfBuffer,
    rawResponse: payload,
  };
}

/**
 * Updates WooCommerce order with the new tracking_number and optionally marks it "completed"
 */
async function updateWooCommerceTracking(wcOrderId, trackingNumber, markCompleted = true) {
  assertConfig({ requireWooCommerce: true });

  const endpoint = `${CONFIG.wcBaseUrl}/wp-json/wc/v3/orders/${encodeURIComponent(wcOrderId)}`;
  const basicAuthToken = Buffer.from(
    `${CONFIG.wcConsumerKey}:${CONFIG.wcConsumerSecret}`,
    'utf8'
  ).toString('base64');

  const body = {
    meta_data: [{ key: 'tracking_number', value: String(trackingNumber) }],
  };
  if (markCompleted) {
    body.status = 'completed';
  }

  const response = await fetch(endpoint, {
    method: 'PUT',
    headers: {
      Authorization: `Basic ${basicAuthToken}`,
      'Content-Type': 'application/json',
      Accept: 'application/json',
    },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(CONFIG.timeoutMs),
  });

  if (!response.ok) {
    const errorBody = await response.text();
    throw new Error(`Failed to update WooCommerce order #${wcOrderId}: ${errorBody}`);
  }

  return response.json();
}

function extractBase64Pdf(node) {
  const directMatch =
    node?.documents?.[0]?.data ||
    node?.labels?.[0]?.data ||
    node?.shipmentDocuments?.[0]?.labels?.[0]?.data ||
    node?.printDocuments?.[0]?.data;

  if (typeof directMatch === 'string' && directMatch.startsWith('JVBERi0')) {
    return directMatch;
  }

  if (typeof node === 'string' && node.startsWith('JVBERi0')) {
    return node;
  }
  if (Array.isArray(node)) {
    for (const item of node) {
      const found = extractBase64Pdf(item);
      if (found) return found;
    }
  } else if (node && typeof node === 'object') {
    for (const value of Object.values(node)) {
      const found = extractBase64Pdf(value);
      if (found) return found;
    }
  }

  return null;
}

module.exports = {
  buildDhlShipmentPayload,
  createDhlShipmentAndLabel,
  updateWooCommerceTracking,
};