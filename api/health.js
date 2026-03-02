// GET /api/health — Service health check
module.exports = (req, res) => {
  res.json({
    status: 'operational',
    agent: 'DARKSOL',
    version: '1.0.0',
    chain: 'base',
    services: {
      ai: 'online',
      onchain: 'online'
    },
    timestamp: new Date().toISOString()
  });
};
