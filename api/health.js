// GET /api/health — Service health check
const { version } = require('../package.json');

module.exports = (req, res) => {
  res.json({
    status: 'operational',
    agent: 'DARKSOL',
    version,
    chain: 'base',
    services: {
      ai: 'online',
      onchain: 'online'
    },
    timestamp: new Date().toISOString()
  });
};
