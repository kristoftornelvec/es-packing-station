const { app } = require('@azure/functions');
const { getPackerLabelPdf } = require('../services/fetchDhlLabel');

app.http('getOrderLabel', {
  methods: ['GET'],
  authLevel: 'anonymous',
  route: 'orders/{orderId}/label',
  handler: async (request, context) => {
    const orderId = request.params.orderId;

    if (!orderId || !/^\d+$/.test(orderId)) {
      return {
        status: 400,
        jsonBody: { error: 'Invalid or missing WooCommerce orderId.' },
      };
    }

    try {
      const { trackingNumber, pdfBuffer } = await getPackerLabelPdf(orderId);

      return {
        status: 200,
        headers: {
          'Content-Type': 'application/pdf',
          'Content-Disposition': `inline; filename="dhl-${trackingNumber}.pdf"`,
          'Cache-Control': 'no-store',
        },
        body: pdfBuffer,
      };
    } catch (err) {
      context.error(`Failed to fetch DHL label for order #${orderId}:`, err);

      return {
        status: 502,
        jsonBody: { error: err.message || 'Failed to retrieve DHL shipping label.' },
      };
    }
  },
});