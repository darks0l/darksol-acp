// /api/webhooks/:action — Webhook registration and management
// Actions: register, get, list, delete, test
const {
  registerWebhook, getWebhook, listWebhooks, deleteWebhook,
  dispatch, WEBHOOK_EVENTS,
} = require('../../lib/webhooks');

module.exports = async (req, res) => {
  if (req.method === 'OPTIONS') return res.status(200).end();

  const { action } = req.query;

  try {
    switch (action) {
      // POST /api/webhooks/register
      case 'register': {
        if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' });
        const webhook = registerWebhook(req.body);
        return res.status(201).json({ success: true, webhook });
      }

      // GET /api/webhooks/get?id=<webhookId>
      case 'get': {
        if (req.method !== 'GET') return res.status(405).json({ error: 'Method not allowed' });
        const { id } = req.query;
        if (!id) return res.status(400).json({ error: 'id query parameter is required' });
        const webhook = getWebhook(id);
        if (!webhook) return res.status(404).json({ error: 'Webhook not found' });
        // Mask secret in response
        const safe = { ...webhook, secret: webhook.secret ? '***' : null };
        return res.status(200).json({ success: true, webhook: safe });
      }

      // GET /api/webhooks/list
      case 'list': {
        if (req.method !== 'GET') return res.status(405).json({ error: 'Method not allowed' });
        const list = listWebhooks().map(wh => ({
          ...wh,
          secret: wh.secret ? '***' : null,
        }));
        return res.status(200).json({ success: true, webhooks: list, count: list.length });
      }

      // POST /api/webhooks/delete
      case 'delete': {
        if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' });
        const { id: deleteId } = req.body;
        if (!deleteId) return res.status(400).json({ error: 'id is required' });
        const result = deleteWebhook(deleteId);
        return res.status(200).json({ success: true, ...result });
      }

      // POST /api/webhooks/test — Send a test event to a webhook
      case 'test': {
        if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' });
        const { id: testId } = req.body;
        if (!testId) return res.status(400).json({ error: 'id is required' });
        const webhook = getWebhook(testId);
        if (!webhook) return res.status(404).json({ error: 'Webhook not found' });

        const results = await dispatch(webhook.events[0] || WEBHOOK_EVENTS.TX_PENDING, {
          test: true,
          message: 'This is a test webhook delivery from DARKSOL ACP',
          timestamp: new Date().toISOString(),
        });

        return res.status(200).json({ success: true, deliveryResults: results });
      }

      // GET /api/webhooks/events — List available event types
      case 'events': {
        return res.status(200).json({ success: true, events: Object.values(WEBHOOK_EVENTS) });
      }

      default:
        return res.status(400).json({
          error: `Unknown action: ${action}`,
          available: ['register', 'get', 'list', 'delete', 'test', 'events'],
        });
    }

  } catch (err) {
    console.error('[DARKSOL ACP] Webhook error:', err);
    return res.status(400).json({ error: err.message });
  }
};
