/**
 * fetchDhlLabel.js (CommonJS)
 *
 * 1. Fetches a WooCommerce order by ID via REST API v3.
 * 2. Extracts the `tracking_number` saved by the DHL eCom Sweden plugin.
 * 3. Calls DHL Freight Sweden's Print API (`POST /print/printdocumentsbyid`).
 * 4. Decodes the Base64 PDF string into a raw Node.js `Buffer`.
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
  timeoutMs: 15000,
};

function assertConfig({ requireWooCommerce = true } = {}) {
  if (!CONFIG.dhlClientKey) {
    const missingVar = isSandbox ? 'DHL_CLIENT_KEY_TEST' : 'DHL_CLIENT_KEY';
    throw new Error(`Missing ${missingVar} environment variable.`);
  }
  if (requireWooCommerce && (!CONFIG.wcConsumerKey || !CONFIG.wcConsumerSecret)) {
    throw new Error('Missing WC_CONSUMER_KEY or WC_CONSUMER_SECRET environment variables.');
  }
}

function assertConfig({ requireWooCommerce = true } = {}) {
  if (!CONFIG.dhlClientKey) {
    throw new Error('Missing DHL_CLIENT_KEY environment variable.');
  }
  if (requireWooCommerce && (!CONFIG.wcConsumerKey || !CONFIG.wcConsumerSecret)) {
    throw new Error('Missing WC_CONSUMER_KEY or WC_CONSUMER_SECRET environment variables.');
  }
}

async function getTrackingNumberFromWooCommerce(wcOrderId) {
  assertConfig({ requireWooCommerce: true });

  const endpoint = `${CONFIG.wcBaseUrl}/wp-json/wc/v3/orders/${encodeURIComponent(wcOrderId)}`;
  const basicAuthToken = Buffer.from(
    `${CONFIG.wcConsumerKey}:${CONFIG.wcConsumerSecret}`,
    'utf8'
  ).toString('base64');

  const response = await fetch(endpoint, {
    method: 'GET',
    headers: {
      Authorization: `Basic ${basicAuthToken}`,
      Accept: 'application/json',
    },
    signal: AbortSignal.timeout(CONFIG.timeoutMs),
  });

  if (!response.ok) {
    const errorBody = await response.text();
    throw new Error(
      `WooCommerce API request failed for order #${wcOrderId} (HTTP ${response.status}): ${errorBody}`
    );
  }

  const order = await response.json();
  const metaList = Array.isArray(order.meta_data) ? order.meta_data : [];
  const trackingEntry = metaList.find((entry) => entry.key === 'tracking_number');

  if (!trackingEntry || !trackingEntry.value) {
    throw new Error(
      `Order #${wcOrderId} (status: "${order.status}") has no "tracking_number" yet.`
    );
  }

  return String(trackingEntry.value).trim();
}

async function fetchLabelPdfFromDhl(shipmentId) {
  assertConfig({ requireWooCommerce: false });

  const endpoint = `${CONFIG.dhlBaseUrl}/print/printdocumentsbyid`;
  const requestBody = {
    shipmentIds: [String(shipmentId).trim()],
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
      qrCode: true,
    },
  };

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
      `DHL Print API HTTP error for shipment "${shipmentId}" (HTTP ${response.status}): ${errorBody}`
    );
  }

  const payload = await response.json();

  if (payload?.status && String(payload.status).toLowerCase() === 'error') {
    const details = payload.validationErrors
      ? JSON.stringify(payload.validationErrors)
      : payload.errorMessage || JSON.stringify(payload);
    throw new Error(`DHL Print API rejected shipment "${shipmentId}": ${details}`);
  }

  const base64Pdf = extractBase64Pdf(payload);
  if (!base64Pdf) {
    throw new Error(
      `No Base64 PDF string found in DHL response for "${shipmentId}": ` +
        JSON.stringify(payload).slice(0, 500)
    );
  }

  const pdfBuffer = Buffer.from(base64Pdf, 'base64');
  if (pdfBuffer.subarray(0, 5).toString('ascii') !== '%PDF-') {
    throw new Error(`Decoded data for shipment "${shipmentId}" is not a valid PDF file.`);
  }

  return pdfBuffer;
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

async function getPackerLabelPdf(wcOrderId) {
  const trackingNumber = await getTrackingNumberFromWooCommerce(wcOrderId);
  const pdfBuffer = await fetchLabelPdfFromDhl(trackingNumber);

  return {
    wcOrderId: String(wcOrderId),
    trackingNumber,
    pdfBuffer,
  };
}

module.exports = {
  getTrackingNumberFromWooCommerce,
  fetchLabelPdfFromDhl,
  getPackerLabelPdf,
};