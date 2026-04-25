const health = require('../../lib/handlers/health');
const openapi = require('../../lib/handlers/openapi');
const services = require('../../lib/handlers/services');
const x402Discovery = require('../../lib/handlers/x402-discovery');
const agentCard = require('../../lib/handlers/agent-card');

module.exports = (req, res) => {
  const action = req.query.action;
  switch (action) {
    case 'health': return health(req, res);
    case 'openapi': return openapi(req, res);
    case 'services': return services(req, res);
    case 'x402-discovery': return x402Discovery(req, res);
    case 'agent-card': return agentCard(req, res);
    case 'agent-registration': return agentCard(req, res);
    default: return res.status(404).json({ error: `Unknown meta action: ${action}`, available: ['health', 'openapi', 'services', 'x402-discovery', 'agent-card', 'agent-registration'] });
  }
};
