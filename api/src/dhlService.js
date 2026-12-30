/**
 * dhlService.js (CommonJS)
 *
 * 2-Step DHL Freight Sweden flow:
 * 1. Builds a DHL Freight Sweden shipment object from a Cosmos/WooCommerce order.
 *    Product routing:
 *      - SE + service_point_id -> 103 (DHL Service Point B2C)
 *      - SE without service_point_id -> 118 (DHL Hemleverans Paket B2C)
 *      - Non-SE (International) -> process.env.DHL_EU_PRODUCT_CODE || '109'
 * 2. Step 1 (TransportInstruction): Books the shipment and lets DHL generate `shipmentId` + GS1/SSCC `pieceIds`.
 * 3. Step 2 (Print API): Calls `POST /print/printdocuments` with those generated IDs to get the complete PDF label.
 * 4. Decodes the Base64 PDF string into a raw Node.js `Buffer` (and returns Base64 for storage).
 * 5. Updates WooCommerce order (`PUT /wp-json/wc/v3/orders/:id`) with `tracking_number` and `status: "completed"`.
 * 6. Supports step-by-step API process status & logging for the packer UI (`api_process` / `api_log`).
 */

const isSandbox = process.env.DHL_ENV === 'sandbox';

const CONFIG = {
  wcBaseUrl: (process.env.WC_STORE_URL || process.env.WC_BASE_URL || 'https://www.eldsbergachark.se').replace(/\/$/, ''),
  wcConsumerKey: process.env.WC_CONSUMER_KEY || '',
  wcConsumerSecret: process.env.WC_CONSUMER_SECRET || '',
  dhlBaseUrl: isSandbox
    ? 'https://test-api.freight-logistics.dhl.com/printapi/v1'
    : 'https://api.freight-logistics.dhl.com/printapi/v1',
  dhlTiBaseUrl:
    process.env.DHL_TI_URL ||
    (isSandbox
      ? 'https://test-api.freight-logistics.dhl.com/transportinstructionapi/v1'
      : 'https://api.freight-logistics.dhl.com/transportinstructionapi/v1'),
  dhlClientKey: isSandbox
    ? process.env.DHL_CLIENT_KEY_TEST || ''
    : process.env.DHL_CLIENT_KEY || '',
  dhlCustomerNumber: process.env.DHL_CUSTOMER_NUMBER || '',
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

function calculateTotalWeightKg(items = []) {
  const sum = items.reduce((acc, it) => {
    const qty = Number(it.quantity_to_pack || it.quantity || 1);
    const weight = Number(it.actual_weight_kg ?? it.weight_kg ?? 0);
    return acc + (weight > 0 ? weight : 0.5 * qty);
  }, 0);
  return Math.max(0.5, Number(sum.toFixed(2)));
}

const DIALING_CODES = {
  SE: '46',
  DK: '45',
  NO: '47',
  FI: '358',
  DE: '49',
  NL: '31',
  BE: '32',
  FR: '33',
  ES: '34',
  IT: '39',
  PL: '48',
  AT: '43',
  CH: '41',
  GB: '44',
  IE: '353',
  PT: '351',
};

function normalizePhone(rawPhone, countryCode) {
  let clean = String(rawPhone || '').trim().replace(/[^\d+]/g, '');
  if (!clean) return '';

  // Convert 00 prefix (e.g. 0049176...) to + (e.g. +49176...)
  if (clean.startsWith('00')) {
    clean = `+${clean.slice(2)}`;
  }

  // Already in international + format
  if (clean.startsWith('+')) {
    return clean;
  }

  // Local format starting with 0 (e.g. 0701234567 in SE -> +46701234567)
  const dialCode = DIALING_CODES[countryCode];
  if (dialCode && clean.startsWith('0')) {
    return `+${dialCode}${clean.slice(1)}`;
  }

  return clean;
}

/**
 * Builds the core DHL `shipment` object (shared by TransportInstruction and Print API).
 */
function buildDhlShipmentObject(order, options = {}) {
  const countryCode = String(order.shipping_country || '').trim().toUpperCase();
  if (!/^[A-Z]{2}$/.test(countryCode)) {
    throw new Error(`Order #${order.order_number || order.id} is missing a valid 2-letter shipping_country.`);
  }

  const servicePointId = options.servicePointId ?? order.service_point_id ?? null;
  const isDomestic = countryCode === 'SE';

  const defaultProductCode = isDomestic
    ? (servicePointId ? '103' : '118')
    : (process.env.DHL_EU_PRODUCT_CODE || '109');

  const requestedCode = String(options.productCode || order.dhl_product_code || '').trim();
  const productCode =
    !isDomestic && ['102', '103', '118'].includes(requestedCode)
      ? defaultProductCode
      : (requestedCode || defaultProductCode);

  const totalWeightKg = options.totalWeightKg ?? calculateTotalWeightKg(order.items);
  const cleanPostcode = String(order.shipping_postcode || '').replace(/\s+/g, '');
  const streetFull = String(order.shipping_address_1 || '').trim() || 'Okänd gata 1';
  const senderStreetFull = `${CONFIG.consignor.street} ${CONFIG.consignor.streetNumber}`.trim();

  const parties = [
    {
      id: CONFIG.dhlCustomerNumber,
      type: 'Consignor',
      name: CONFIG.consignor.name,
      references: [String(order.order_number || order.order_id || order.id)],
      address: {
        street: senderStreetFull,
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
      address: {
        street: streetFull,
        cityName: order.shipping_city || '',
        postalCode: cleanPostcode,
        countryCode,
      },
      email: order.customer_email || '',
      phone: normalizePhone(order.recipient_phone, countryCode),
    },
  ];

  if (productCode === '103' && servicePointId) {
    const accessPoint = {
      id: String(servicePointId),
      type: 'AccessPoint',
    };
    if (order.service_point_name) {
      accessPoint.name = order.service_point_name;
    }
    parties.push(accessPoint);
  }

  return {
    id: '',
    productCode,
    shippingDate: new Date().toISOString().slice(0, 10),
    totalNumberOfPieces: 1,
    totalWeight: totalWeightKg,
    payerCode: {
      code: '1',
      location: '',
    },
    parties,
    pieces: [
      {
        id: [''],
        packageType: 'PK',
        numberOfPieces: 1,
        weight: totalWeightKg,
        length: 30,
        width: 20,
        height: 15,
      },
    ],
  };
}

/**
 * Wraps the shipment object with Print API `options`.
 */
function buildDhlPrintPayload(shipment) {
  return {
    shipment,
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
 * Kept exported for backwards compatibility with any caller inspecting the payload.
 */
function buildDhlShipmentPayload(order, options = {}) {
  return buildDhlPrintPayload(buildDhlShipmentObject(order, options));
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

/**
 * Step 1: Calls DHL TransportInstruction API to book the shipment and obtain
 * DHL-generated `shipmentId` and GS1/SSCC `pieceIds`.
 */
async function createTransportInstruction(order, shipment) {
  const endpoint = `${CONFIG.dhlTiBaseUrl.replace(/\/$/, '')}/transportinstruction/sendtransportinstruction`;

  const response = await fetch(endpoint, {
    method: 'POST',
    headers: {
      Accept: 'application/json',
      'Content-Type': 'application/json',
      'client-key': CONFIG.dhlClientKey,
    },
    body: JSON.stringify(shipment),
    signal: AbortSignal.timeout(CONFIG.timeoutMs),
  });

  if (!response.ok) {
    const errorBody = await response.text();
    const sentProduct = shipment?.productCode || 'unknown';
    const sentCountry =
      shipment?.parties?.find((p) => p.type === 'Consignee')?.address?.countryCode || 'unknown';

    throw new Error(
      `DHL TransportInstruction HTTP error for order #${order.order_number || order.id} ` +
        `(productCode=${sentProduct}, country=${sentCountry}, HTTP ${response.status}): ${errorBody}`
    );
  }

  const payload = await response.json();

  const shipmentId =
    payload?.shipmentId ||
    payload?.id ||
    payload?.shipment?.id ||
    '';

  const rawPieceIds =
    payload?.pieces?.[0]?.id ||
    payload?.shipment?.pieces?.[0]?.id ||
    payload?.pieceIds ||
    [];

  const pieceIds = Array.isArray(rawPieceIds)
    ? rawPieceIds.map(String).filter(Boolean)
    : rawPieceIds
      ? [String(rawPieceIds)]
      : [];

  return {
    shipmentId: String(shipmentId),
    pieceIds,
    rawResponse: payload,
  };
}

/**
 * Step 1 (TransportInstruction) -> Step 2 (Print API `/print/printdocuments`).
 */
async function createDhlShipmentAndLabel(order, options = {}) {
  assertConfig({ requireWooCommerce: false });

  const shipment = buildDhlShipmentObject(order, options);

  // --- STEP 1: Book via TransportInstruction to get real DHL shipmentId + GS1 piece IDs ---
  const tiResult = await createTransportInstruction(order, shipment);
  if (tiResult.shipmentId) {
    shipment.id = tiResult.shipmentId;
  }
  if (tiResult.pieceIds.length > 0) {
    shipment.pieces[0].id = tiResult.pieceIds;
  }

  // --- STEP 2: Render PDF label via Print API with DHL-assigned IDs ---
  const endpoint = `${CONFIG.dhlBaseUrl}/print/printdocuments`;
  const requestBody = buildDhlPrintPayload(shipment);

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
    const sentProduct = requestBody?.shipment?.productCode || 'unknown';
    const sentCountry =
      requestBody?.shipment?.parties?.find((p) => p.type === 'Consignee')?.address?.countryCode ||
      'unknown';

    throw new Error(
      `DHL Print API HTTP error for order #${order.order_number || order.id} ` +
        `(productCode=${sentProduct}, country=${sentCountry}, HTTP ${response.status}): ${errorBody}`
    );
  }

  const payload = await response.json();

  if (payload?.status && String(payload.status).toLowerCase() === 'error') {
    const details = payload.validationErrors
      ? JSON.stringify(payload.validationErrors)
      : payload.errorMessage || JSON.stringify(payload);
    throw new Error(`DHL rejected shipment for order #${order.order_number || order.id}: ${details}`);
  }

  const base64Pdf = extractBase64Pdf(payload);
  if (!base64Pdf) {
    throw new Error(
      `No Base64 PDF string found in DHL response for #${order.order_number || order.id}: ` +
        JSON.stringify(payload).slice(0, 500)
    );
  }

  const pdfBuffer = Buffer.from(base64Pdf, 'base64');
  if (pdfBuffer.subarray(0, 5).toString('ascii') !== '%PDF-') {
    throw new Error(`Decoded data for order #${order.order_number || order.id} is not a valid PDF file.`);
  }

  const trackingNumber =
    tiResult.shipmentId ||
    payload?.shipmentId ||
    payload?.shipments?.[0]?.id ||
    payload?.documents?.[0]?.shipmentId ||
    String(order.order_number || order.id);

  return {
    trackingNumber: String(trackingNumber),
    pieceIds: tiResult.pieceIds,
    base64Pdf,
    pdfBuffer,
    rawResponse: payload,
    transportInstructionResponse: tiResult.rawResponse,
  };
}

async function syncOrderToWooCommerce(wcOrderId, trackingNumber, { markCompleted = true } = {}) {
  if (String(process.env.WC_DRY_RUN ?? 'true').toLowerCase() !== 'false') {
    return { dryRun: true, wcOrderId, trackingNumber };
  }

  assertConfig({ requireWooCommerce: true });

  const endpoint =
    `${CONFIG.wcBaseUrl}/wp-json/wc/v3/orders/${encodeURIComponent(wcOrderId)}` +
    `?consumer_key=${encodeURIComponent(CONFIG.wcConsumerKey)}` +
    `&consumer_secret=${encodeURIComponent(CONFIG.wcConsumerSecret)}`;

  const body = {
    meta_data: [
      { key: 'tracking_number', value: String(trackingNumber) },
      { key: '_dhl_tracking_number', value: String(trackingNumber) },
    ],
  };

  if (markCompleted) {
    body.status = 'completed';
  }

  const response = await fetch(endpoint, {
    method: 'PUT',
    headers: {
      'Content-Type': 'application/json',
      Accept: 'application/json',
    },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(CONFIG.timeoutMs),
  });

  if (!response.ok) {
    const errorBody = await response.text();
    throw new Error(
      `WooCommerce sync failed for order #${wcOrderId} (HTTP ${response.status}): ${errorBody}`
    );
  }

  return response.json();
}

async function processCompletedOrder(order, { dhlOptions = {}, markCompleted = true, onProgress } = {}) {
  const wcOrderId = String(order.order_id ?? order.id);
  const now = () => new Date().toISOString();

  const state = {
    api_process: {
      step: 1,
      dhl: { status: 'calling', message: '1. Calling DHL — Waiting on response...', updated_at: now() },
      woocommerce: { status: 'pending', message: '2. Sync to WooCommerce — Waiting...', updated_at: now() },
    },
    api_log: [
      { ts: now(), step: 1, stage: 'Calling DHL', state: 'running', text: '1. Calling DHL → Waiting on response...' },
    ],
  };

  const emit = async (patch = {}) => {
    if (typeof onProgress === 'function') {
      await onProgress({
        ...patch,
        api_process: JSON.parse(JSON.stringify(state.api_process)),
        api_log: [...state.api_log],
      });
    }
  };

  await emit();

  // --- STEP 1: DHL ---
  let dhlResult;
  try {
    dhlResult = await createDhlShipmentAndLabel(order, dhlOptions);
    state.api_process.dhl = {
      status: 'booked',
      message: `1. Calling DHL — Shipping booked (${dhlResult.trackingNumber})`,
      tracking_number: dhlResult.trackingNumber,
      updated_at: now(),
    };
    state.api_log.push({
      ts: now(),
      step: 1,
      stage: 'Calling DHL',
      state: 'done',
      text: `1. Calling DHL → Shipping booked (${dhlResult.trackingNumber})`,
    });
  } catch (err) {
    state.api_process.dhl = {
      status: 'failed',
      message: `1. Calling DHL — Failed: ${err.message}`,
      updated_at: now(),
    };
    state.api_log.push({
      ts: now(),
      step: 1,
      stage: 'Calling DHL',
      state: 'error',
      text: `1. Calling DHL → Failed: ${err.message}`,
    });
    await emit({
      wc_sync_status: 'failed',
      wc_sync_error: err.message,
    });
    throw err;
  }

  // --- STEP 2: WOOCOMMERCE ---
  state.api_process.step = 2;
  state.api_process.woocommerce = {
    status: 'updating',
    message: '2. Sync to WooCommerce — Updating...',
    updated_at: now(),
  };
  state.api_log.push({
    ts: now(),
    step: 2,
    stage: 'Sync to WooCommerce',
    state: 'running',
    text: '2. Sync to WooCommerce → Updating...',
  });

  await emit({
    tracking_number: dhlResult.trackingNumber,
    label_base64: dhlResult.base64Pdf,
    wc_sync_status: 'processing',
  });

  try {
    await syncOrderToWooCommerce(wcOrderId, dhlResult.trackingNumber, { markCompleted });
    state.api_process.woocommerce = {
      status: 'synced',
      message: '2. Sync to WooCommerce — WooCommerce synced',
      updated_at: now(),
    };
    state.api_log.push({
      ts: now(),
      step: 2,
      stage: 'Sync to WooCommerce',
      state: 'done',
      text: '2. Sync to WooCommerce → WooCommerce synced',
    });

    await emit({
      tracking_number: dhlResult.trackingNumber,
      label_base64: dhlResult.base64Pdf,
      wc_sync_status: 'succeeded',
      wc_sync_error: null,
    });
  } catch (err) {
    state.api_process.woocommerce = {
      status: 'failed',
      message: `2. Sync to WooCommerce — Failed: ${err.message}`,
      updated_at: now(),
    };
    state.api_log.push({
      ts: now(),
      step: 2,
      stage: 'Sync to WooCommerce',
      state: 'error',
      text: `2. Sync to WooCommerce → Failed: ${err.message}`,
    });

    await emit({
      tracking_number: dhlResult.trackingNumber,
      label_base64: dhlResult.base64Pdf,
      wc_sync_status: 'failed',
      wc_sync_error: err.message,
    });
    throw err;
  }

  return {
    wcOrderId,
    trackingNumber: dhlResult.trackingNumber,
    pieceIds: dhlResult.pieceIds,
    base64Pdf: dhlResult.base64Pdf,
    pdfBuffer: dhlResult.pdfBuffer,
    api_process: state.api_process,
    api_log: state.api_log,
  };
}

module.exports = {
  buildDhlShipmentPayload,
  createTransportInstruction,
  createDhlShipmentAndLabel,
  syncOrderToWooCommerce,
  processCompletedOrder,
};
