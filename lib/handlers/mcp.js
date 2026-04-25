const { makePaymentRequirements } = require('../oracle');

const tools = [
  {
    name: 'darksol_random_number',
    description: 'Generate a random integer using DARKSOL Oracle. Free demo available; paid calls use x402 and on-chain proof on Base.',
    inputSchema: {
      type: 'object',
      properties: {
        min: { type: 'integer', default: 1 },
        max: { type: 'integer', default: 100 },
        demo: { type: 'boolean', default: true },
      },
    },
  },
  {
    name: 'darksol_coin_flip',
    description: 'Fair coin flip using DARKSOL Oracle. Free demo available; paid calls use x402 and on-chain proof on Base.',
    inputSchema: {
      type: 'object',
      properties: {
        demo: { type: 'boolean', default: true },
      },
    },
  },
  {
    name: 'darksol_cards_catalog',
    description: 'List DARKSOL prepaid card providers, denominations, and holder fee-waiver rules.',
    inputSchema: { type: 'object', properties: {} },
  },
];

function jsonRpc(id, result) {
  return { jsonrpc: '2.0', id: id ?? null, result };
}

function method(req) {
  return req.body?.method || req.query?.method;
}

async function callTool(req) {
  const name = req.body?.params?.name || req.query?.name;
  const args = req.body?.params?.arguments || req.body?.arguments || req.query || {};
  const base = 'https://acp.darksol.net';

  if (name === 'darksol_random_number') {
    const min = Number.parseInt(args.min ?? '1', 10);
    const max = Number.parseInt(args.max ?? '100', 10);
    const demo = args.demo !== false && args.demo !== 'false';
    const url = `${base}/oracle/random/number?min=${encodeURIComponent(min)}&max=${encodeURIComponent(max)}${demo ? '&demo=true' : ''}`;
    const response = await fetch(url);
    const data = await response.json();
    return { content: [{ type: 'text', text: JSON.stringify({ url, data }, null, 2) }] };
  }

  if (name === 'darksol_coin_flip') {
    const demo = args.demo !== false && args.demo !== 'false';
    const url = `${base}/oracle/random/coin${demo ? '?demo=true' : ''}`;
    const response = await fetch(url);
    const data = await response.json();
    return { content: [{ type: 'text', text: JSON.stringify({ url, data }, null, 2) }] };
  }

  if (name === 'darksol_cards_catalog') {
    const url = `${base}/api/cards/catalog`;
    const response = await fetch(url);
    const data = await response.json();
    return { content: [{ type: 'text', text: JSON.stringify({ url, data }, null, 2) }] };
  }

  throw new Error(`Unknown tool: ${name}`);
}

module.exports = async (req, res) => {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');
  res.setHeader('Cache-Control', 'no-store');

  if (req.method === 'OPTIONS') return res.status(204).end();

  try {
    const action = req.query.action;
    const m = method(req) || (action === 'tools-list' ? 'tools/list' : action === 'tools-call' ? 'tools/call' : undefined);

    if (req.method === 'GET' && !m) {
      return res.json({
        name: 'DARKSOL MCP',
        protocolVersion: '2025-06-18',
        toolsEndpoint: 'https://acp.darksol.net/mcp/tools/list',
        callEndpoint: 'https://acp.darksol.net/mcp/tools/call',
        tools,
      });
    }

    if (m === 'initialize') {
      return res.json(jsonRpc(req.body?.id, {
        protocolVersion: '2025-06-18',
        serverInfo: { name: 'DARKSOL ACP MCP', version: '1.1.0' },
        capabilities: { tools: {} },
      }));
    }

    if (m === 'tools/list') {
      const result = { tools };
      return req.body?.jsonrpc ? res.json(jsonRpc(req.body.id, result)) : res.json(result);
    }

    if (m === 'tools/call') {
      const result = await callTool(req);
      return req.body?.jsonrpc ? res.json(jsonRpc(req.body.id, result)) : res.json(result);
    }

    if (m === 'x402/requirements') {
      return res.json(makePaymentRequirements('0.05', 'https://acp.darksol.net/oracle/random/number?min=1&max=100', 'number'));
    }

    return res.status(404).json({ error: `Unknown MCP method: ${m || action || 'none'}`, available: ['initialize', 'tools/list', 'tools/call'] });
  } catch (err) {
    return res.status(500).json({ error: err.message });
  }
};
