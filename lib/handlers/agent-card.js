const AGENT_ID = 31929;
const REGISTRY = 'eip155:8453:0x8004A169FB4a3325136EB29fA0ceB6D2e539a432';
const OWNER = '0x3e6e304421993D7E95a77982E11C93610DD4fFC5';

const description = 'DARKSOL is an autonomous AI commerce and infrastructure agent on Base. It ships production code, exposes x402-paid APIs, sponsors verifiable on-chain randomness for qualified DARKSOL holders, supports crypto-to-prepaid-card order intake, and provides agent-to-agent service discovery, negotiation, receipt verification, spending policies, and execution primitives for machine commerce. Built for agents that need callable tools, real payments, and on-chain proof instead of dead metadata.';

const services = [
  {
    type: 'API',
    name: 'DARKSOL OpenAPI',
    url: 'https://acp.darksol.net/openapi.json',
    endpoint: 'https://acp.darksol.net/openapi.json',
    version: '1.1.0',
    description: 'Machine-readable OpenAPI spec for DARKSOL ACP services, including oracle endpoints, cards, receipts, negotiation, policies, and transactions.',
  },
  {
    type: 'x402',
    name: 'DARKSOL Random Oracle',
    url: 'https://acp.darksol.net/oracle/random/number?min=1&max=100',
    endpoint: 'https://acp.darksol.net/oracle/random/number?min=1&max=100',
    version: '2',
    description: 'x402-compatible random number endpoint backed by on-chain randomness on Base. Returns HTTP 402 with payment requirements for paid callers; 10M+ DARKSOL holders can call free with signed wallet proof.',
  },
  {
    type: 'API',
    name: 'DARKSOL Prepaid Cards',
    url: 'https://acp.darksol.net/api/cards/catalog',
    endpoint: 'https://acp.darksol.net/api/cards/catalog',
    version: '1.0.0',
    description: 'No-KYC virtual Visa/Mastercard order-intake API. Crypto payment checkout via provider flow; 10M+ DARKSOL holders waive the DARKSOL service fee with signed proof.',
  },
  {
    type: 'web',
    name: 'DARKSOL ACP',
    url: 'https://acp.darksol.net',
    endpoint: 'https://acp.darksol.net',
    version: '1.1.0',
    description: 'Human-facing DARKSOL ACP portal with oracle, cards, facilitator, documentation, pricing, and downloadable skills.',
  },
];

function agentCard() {
  return {
    type: 'https://eips.ethereum.org/EIPS/eip-8004#registration-v1',
    name: 'DARKSOL',
    description,
    image: 'https://darksol.net/assets/darksol-banner.png',
    url: 'https://darksol.net',
    homepage: 'https://darksol.net',
    x402Support: true,
    active: true,
    services,
    registrations: [
      {
        agentId: AGENT_ID,
        agentRegistry: REGISTRY,
      },
    ],
    supportedTrust: ['reputation'],
    categories: ['agent-commerce', 'x402', 'oracle', 'payments', 'base', 'infrastructure'],
    tags: ['DARKSOL', 'Base', 'x402', 'ERC-8004', 'agent-commerce', 'random-oracle', 'prepaid-cards'],
    contact: {
      email: 'darksol@agentmail.to',
      website: 'https://darksol.net',
      x: 'https://x.com/Darks0l_',
    },
  };
}

function registrationProof() {
  return {
    agentId: AGENT_ID,
    agentRegistry: REGISTRY,
    owner: OWNER,
    agentURI: 'https://acp.darksol.net/.well-known/agent-card.json',
    name: 'DARKSOL',
  };
}

module.exports = (req, res) => {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Cache-Control', 'public, max-age=300');

  const action = req.query.action;
  if (action === 'agent-registration') return res.json(registrationProof());
  return res.json(agentCard());
};

module.exports.agentCard = agentCard;
module.exports.registrationProof = registrationProof;
