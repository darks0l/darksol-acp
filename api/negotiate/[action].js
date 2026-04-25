// /api/negotiate/:action — Agent-to-agent negotiation protocol
// Actions: open, counter, accept, reject, status, list
const {
  openNegotiation, counterOffer, acceptNegotiation,
  rejectNegotiation, getNegotiation, listNegotiations,
} = require('../../lib/negotiation');
const { dispatch, WEBHOOK_EVENTS } = require('../../lib/webhooks');

module.exports = async (req, res) => {
  if (req.method === 'OPTIONS') return res.status(200).end();

  const { action } = req.query;

  try {
    switch (action) {
      // POST /api/negotiate/open
      case 'open': {
        if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' });
        const { initiator, responder, service, offer, ttlMs } = req.body;
        const neg = openNegotiation({ initiator, responder, service, offer, ttlMs });
        dispatch(WEBHOOK_EVENTS.NEGOTIATION_OPENED, { negotiationId: neg.id, initiator, responder, service }).catch(err => console.warn('[DARKSOL ACP] Webhook dispatch failed:', err.message));
        return res.status(201).json({ success: true, negotiation: neg });
      }

      // POST /api/negotiate/counter
      case 'counter': {
        if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' });
        const { negotiationId, agentId, amount, terms } = req.body;
        if (!negotiationId) return res.status(400).json({ error: 'negotiationId is required' });
        if (!agentId) return res.status(400).json({ error: 'agentId is required' });
        if (typeof amount !== 'number') return res.status(400).json({ error: 'amount is required' });
        const neg = counterOffer(negotiationId, agentId, amount, terms);
        dispatch(WEBHOOK_EVENTS.NEGOTIATION_COUNTER, { negotiationId: neg.id, agentId, amount }).catch(err => console.warn('[DARKSOL ACP] Webhook dispatch failed:', err.message));
        return res.status(200).json({ success: true, negotiation: neg });
      }

      // POST /api/negotiate/accept
      case 'accept': {
        if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' });
        const { negotiationId: nid, agentId: aid } = req.body;
        if (!nid) return res.status(400).json({ error: 'negotiationId is required' });
        if (!aid) return res.status(400).json({ error: 'agentId is required' });
        const result = acceptNegotiation(nid, aid);
        dispatch(WEBHOOK_EVENTS.NEGOTIATION_ACCEPTED, {
          negotiationId: nid, agentId: aid, agreedPrice: result.agreedPrice,
        }).catch(err => console.warn('[DARKSOL ACP] Webhook dispatch failed:', err.message));
        return res.status(200).json({ success: true, ...result });
      }

      // POST /api/negotiate/reject
      case 'reject': {
        if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' });
        const { negotiationId: rejId, agentId: rejAgent, reason } = req.body;
        if (!rejId) return res.status(400).json({ error: 'negotiationId is required' });
        if (!rejAgent) return res.status(400).json({ error: 'agentId is required' });
        const neg = rejectNegotiation(rejId, rejAgent, reason);
        dispatch(WEBHOOK_EVENTS.NEGOTIATION_REJECTED, { negotiationId: rejId, agentId: rejAgent, reason }).catch(err => console.warn('[DARKSOL ACP] Webhook dispatch failed:', err.message));
        return res.status(200).json({ success: true, negotiation: neg });
      }

      // GET /api/negotiate/status?id=<negotiationId>
      case 'status': {
        if (req.method !== 'GET') return res.status(405).json({ error: 'Method not allowed' });
        const { id } = req.query;
        if (!id) return res.status(400).json({ error: 'id query parameter is required' });
        const neg = getNegotiation(id);
        if (!neg) return res.status(404).json({ error: 'Negotiation not found' });
        return res.status(200).json({ success: true, negotiation: neg });
      }

      // GET /api/negotiate/list?agentId=<agentId>
      case 'list': {
        if (req.method !== 'GET') return res.status(405).json({ error: 'Method not allowed' });
        const { agentId } = req.query;
        if (!agentId) return res.status(400).json({ error: 'agentId query parameter is required' });
        const list = listNegotiations(agentId);
        return res.status(200).json({ success: true, negotiations: list, count: list.length });
      }

      default:
        return res.status(400).json({
          error: `Unknown action: ${action}`,
          available: ['open', 'counter', 'accept', 'reject', 'status', 'list'],
        });
    }

  } catch (err) {
    console.error('[DARKSOL ACP] Negotiation error:', err);
    return res.status(400).json({ error: err.message });
  }
};
