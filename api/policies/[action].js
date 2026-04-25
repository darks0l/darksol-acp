// /api/policies/:action — Spending policy management
// Actions: create, get, list, update, delete, check
const {
  createPolicy, getPolicy, listPolicies,
  updatePolicy, deletePolicy, checkPolicies, recordSpend,
} = require('../../lib/policies');
const { dispatch, WEBHOOK_EVENTS } = require('../../lib/webhooks');

module.exports = async (req, res) => {
  if (req.method === 'OPTIONS') return res.status(200).end();

  const { action } = req.query;

  try {
    switch (action) {
      // POST /api/policies/create
      case 'create': {
        if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' });
        const policy = createPolicy(req.body);
        return res.status(201).json({ success: true, policy });
      }

      // GET /api/policies/get?id=<policyId>
      case 'get': {
        if (req.method !== 'GET') return res.status(405).json({ error: 'Method not allowed' });
        const { id } = req.query;
        if (!id) return res.status(400).json({ error: 'id query parameter is required' });
        const policy = getPolicy(id);
        if (!policy) return res.status(404).json({ error: 'Policy not found' });
        return res.status(200).json({ success: true, policy });
      }

      // GET /api/policies/list?agentId=<optional>&service=<optional>
      case 'list': {
        if (req.method !== 'GET') return res.status(405).json({ error: 'Method not allowed' });
        const { agentId, service, enabled } = req.query;
        const filters = {};
        if (agentId) filters.agentId = agentId;
        if (service) filters.service = service;
        if (enabled !== undefined) filters.enabled = enabled === 'true';
        const list = listPolicies(filters);
        return res.status(200).json({ success: true, policies: list, count: list.length });
      }

      // POST /api/policies/update
      case 'update': {
        if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' });
        const { id: updateId, ...updates } = req.body;
        if (!updateId) return res.status(400).json({ error: 'id is required' });
        const updated = updatePolicy(updateId, updates);
        return res.status(200).json({ success: true, policy: updated });
      }

      // POST /api/policies/delete
      case 'delete': {
        if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' });
        const { id: deleteId } = req.body;
        if (!deleteId) return res.status(400).json({ error: 'id is required' });
        const result = deletePolicy(deleteId);
        return res.status(200).json({ success: true, ...result });
      }

      // POST /api/policies/check — Check if a proposed spend is allowed
      case 'check': {
        if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' });
        const { agentId, service, amount } = req.body;
        if (!agentId) return res.status(400).json({ error: 'agentId is required' });
        if (!service) return res.status(400).json({ error: 'service is required' });
        if (typeof amount !== 'number' || amount <= 0) {
          return res.status(400).json({ error: 'amount must be a positive number' });
        }
        const result = checkPolicies(agentId, service, amount);

        if (!result.allowed) {
          dispatch(WEBHOOK_EVENTS.POLICY_VIOLATION, {
            agentId, service, amount, violations: result.violations,
          }).catch(err => console.warn('[DARKSOL ACP] Webhook dispatch failed:', err.message));
        }

        return res.status(200).json({ success: true, ...result });
      }

      // POST /api/policies/record — Record a spend event
      case 'record': {
        if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' });
        const { agentId: recAgent, service: recService, amount: recAmount } = req.body;
        if (!recAgent) return res.status(400).json({ error: 'agentId is required' });
        if (!recService) return res.status(400).json({ error: 'service is required' });
        if (typeof recAmount !== 'number' || recAmount <= 0) {
          return res.status(400).json({ error: 'amount must be a positive number' });
        }
        recordSpend(recAgent, recService, recAmount);
        return res.status(200).json({ success: true, recorded: { agentId: recAgent, service: recService, amount: recAmount } });
      }

      default:
        return res.status(400).json({
          error: `Unknown action: ${action}`,
          available: ['create', 'get', 'list', 'update', 'delete', 'check', 'record'],
        });
    }

  } catch (err) {
    console.error('[DARKSOL ACP] Policy error:', err);
    return res.status(400).json({ error: err.message });
  }
};
