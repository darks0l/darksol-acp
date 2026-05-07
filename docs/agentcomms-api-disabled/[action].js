const {
  handleHealth,
  handleCountries,
  handleNumbers,
  handleMessages,
} = require('../../lib/agentcomms');

function handleDownloadSkill(req, res) {
  res.writeHead(302, { Location: '/agentcomms-skill/darksol-agentcomms.md' });
  res.end();
}

module.exports = async (req, res) => {
  const action = req.query.action;

  if (req.method === 'OPTIONS') {
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization, payment-signature, x-payment, x-darksol-wallet, x-darksol-signature, x-darksol-trusted-secret');
    return res.status(204).end();
  }

  try {
    switch (action) {
      case 'health': return handleHealth(req, res);
      case 'countries': return handleCountries(req, res);
      case 'numbers': return handleNumbers(req, res);
      case 'messages': return handleMessages(req, res);
      case 'download-skill': return handleDownloadSkill(req, res);
      default:
        return res.status(404).json({
          error: `Unknown AgentComms action: ${action}`,
          available: ['health', 'countries', 'numbers', 'messages', 'download-skill'],
        });
    }
  } catch (err) {
    console.error('[DARKSOL ACP] AgentComms route error:', err?.message || err);
    return res.status(err.status || 500).json({
      error: err.status && err.status < 500 ? 'agentcomms_request_failed' : 'agentcomms_upstream_error',
      message: err.message,
      details: err.details || undefined,
    });
  }
};
