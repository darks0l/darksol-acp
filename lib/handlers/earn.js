const {
  getCatalog,
  getOpportunities,
  createLink,
  getReceipt,
} = require('../earn');

function send(res, result) {
  return res.status(result.status || 200).json(result.body || result);
}

module.exports = (req, res) => {
  const action = req.query.action;

  try {
    switch (action) {
      case 'earn-catalog':
        return res.json(getCatalog());
      case 'earn-opportunities':
        return res.json(getOpportunities());
      case 'earn-link':
        return send(res, createLink(req));
      case 'earn-receipt':
        return send(res, getReceipt(req));
      default:
        return res.status(404).json({
          error: `Unknown EarnHub meta action: ${action}`,
          available: ['earn-catalog', 'earn-opportunities', 'earn-link', 'earn-receipt'],
        });
    }
  } catch (err) {
    console.error('[DARKSOL ACP] EarnHub route error:', err);
    return res.status(500).json({ error: err.message });
  }
};
