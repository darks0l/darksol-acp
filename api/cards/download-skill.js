// GET /api/cards/download-skill — Tracked skill download redirect
const fs = require('fs');
const path = require('path');

module.exports = (req, res) => {
  console.log(JSON.stringify({
    event: 'SKILL_DOWNLOAD',
    userAgent: req.headers['user-agent'] || 'unknown',
    referer: req.headers['referer'] || 'direct',
    ip: req.headers['x-forwarded-for'] || 'unknown',
    timestamp: new Date().toISOString(),
  }));

  // Redirect to the static file
  res.writeHead(302, { Location: '/dist/darksol-prepaid-cards.skill' });
  res.end();
};
