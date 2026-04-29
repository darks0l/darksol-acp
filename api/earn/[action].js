const {
  getCatalog,
  getOpportunities,
  createLink,
  getReceipt,
} = require('../../lib/earn');

function send(res, result) {
  return res.status(result.status || 200).json(result.body || result);
}

module.exports = async (req, res) => {
  const { action } = req.query;

  try {
    switch (action) {
      case 'catalog':
        return res.json(getCatalog());
      case 'opportunities':
        return res.json(getOpportunities());
      case 'link':
        return send(res, createLink(req));
      case 'receipt':
        return send(res, getReceipt(req));
      default:
        return res.status(404).json({
          error: `Unknown EarnHub action: ${action}`,
          available: ['catalog', 'opportunities', 'link', 'receipt'],
        });
    }
  } catch (err) {
    console.error('[DARKSOL ACP] EarnHub route error:', err);
    return res.status(500).json({ error: err.message });
  }
};
