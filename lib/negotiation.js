// Agent-to-agent negotiation protocol — price discovery, counter-offers, accept/reject

const NEGOTIATION_STATES = {
  OPEN: 'open',
  COUNTER: 'counter',
  ACCEPTED: 'accepted',
  REJECTED: 'rejected',
  EXPIRED: 'expired',
  CANCELLED: 'cancelled',
};

const DEFAULT_TTL_MS = 5 * 60 * 1000; // 5 minutes
const MAX_ROUNDS = 20;

// In-memory store (per-instance)
const negotiations = new Map();

function generateNegotiationId() {
  return `neg-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

function openNegotiation(params) {
  const { initiator, responder, service, offer } = params;

  if (!initiator || !responder) {
    throw new Error('Both initiator and responder agent IDs are required');
  }
  if (!service) throw new Error('Service ID is required');
  if (!offer || typeof offer.amount !== 'number' || offer.amount <= 0) {
    throw new Error('Valid offer amount is required');
  }

  const id = generateNegotiationId();
  const now = new Date().toISOString();

  const negotiation = {
    id,
    state: NEGOTIATION_STATES.OPEN,
    initiator,
    responder,
    service,
    currency: offer.currency || 'USDC',
    rounds: [
      {
        round: 1,
        from: initiator,
        type: 'offer',
        amount: offer.amount,
        terms: offer.terms || null,
        timestamp: now,
      },
    ],
    currentOffer: offer.amount,
    ttlMs: params.ttlMs || DEFAULT_TTL_MS,
    expiresAt: new Date(Date.now() + (params.ttlMs || DEFAULT_TTL_MS)).toISOString(),
    createdAt: now,
    updatedAt: now,
    resolvedAt: null,
  };

  negotiations.set(id, negotiation);
  return negotiation;
}

function counterOffer(id, agentId, amount, terms) {
  const neg = negotiations.get(id);
  if (!neg) throw new Error(`Negotiation ${id} not found`);

  if (neg.state !== NEGOTIATION_STATES.OPEN && neg.state !== NEGOTIATION_STATES.COUNTER) {
    throw new Error(`Cannot counter in state: ${neg.state}`);
  }

  if (new Date(neg.expiresAt) < new Date()) {
    neg.state = NEGOTIATION_STATES.EXPIRED;
    neg.updatedAt = new Date().toISOString();
    throw new Error('Negotiation has expired');
  }

  const lastRound = neg.rounds[neg.rounds.length - 1];
  if (lastRound.from === agentId) {
    throw new Error('Cannot counter your own offer — wait for the other party');
  }

  if (agentId !== neg.initiator && agentId !== neg.responder) {
    throw new Error('Agent is not a participant in this negotiation');
  }

  if (neg.rounds.length >= MAX_ROUNDS) {
    throw new Error(`Maximum negotiation rounds (${MAX_ROUNDS}) reached`);
  }

  if (typeof amount !== 'number' || amount <= 0) {
    throw new Error('Counter-offer amount must be a positive number');
  }

  const round = {
    round: neg.rounds.length + 1,
    from: agentId,
    type: 'counter',
    amount,
    terms: terms || null,
    timestamp: new Date().toISOString(),
  };

  neg.rounds.push(round);
  neg.currentOffer = amount;
  neg.state = NEGOTIATION_STATES.COUNTER;
  neg.updatedAt = new Date().toISOString();
  neg.expiresAt = new Date(Date.now() + neg.ttlMs).toISOString();

  return neg;
}

function acceptNegotiation(id, agentId) {
  const neg = negotiations.get(id);
  if (!neg) throw new Error(`Negotiation ${id} not found`);

  if (neg.state !== NEGOTIATION_STATES.OPEN && neg.state !== NEGOTIATION_STATES.COUNTER) {
    throw new Error(`Cannot accept in state: ${neg.state}`);
  }

  if (new Date(neg.expiresAt) < new Date()) {
    neg.state = NEGOTIATION_STATES.EXPIRED;
    neg.updatedAt = new Date().toISOString();
    throw new Error('Negotiation has expired');
  }

  const lastRound = neg.rounds[neg.rounds.length - 1];
  if (lastRound.from === agentId) {
    throw new Error('Cannot accept your own offer — wait for the other party');
  }

  if (agentId !== neg.initiator && agentId !== neg.responder) {
    throw new Error('Agent is not a participant in this negotiation');
  }

  neg.rounds.push({
    round: neg.rounds.length + 1,
    from: agentId,
    type: 'accept',
    amount: neg.currentOffer,
    timestamp: new Date().toISOString(),
  });

  neg.state = NEGOTIATION_STATES.ACCEPTED;
  neg.resolvedAt = new Date().toISOString();
  neg.updatedAt = new Date().toISOString();

  return {
    negotiation: neg,
    agreedPrice: neg.currentOffer,
    currency: neg.currency,
    service: neg.service,
  };
}

function rejectNegotiation(id, agentId, reason) {
  const neg = negotiations.get(id);
  if (!neg) throw new Error(`Negotiation ${id} not found`);

  if (neg.state === NEGOTIATION_STATES.ACCEPTED ||
      neg.state === NEGOTIATION_STATES.REJECTED ||
      neg.state === NEGOTIATION_STATES.CANCELLED) {
    throw new Error(`Cannot reject in state: ${neg.state}`);
  }

  if (agentId !== neg.initiator && agentId !== neg.responder) {
    throw new Error('Agent is not a participant in this negotiation');
  }

  neg.rounds.push({
    round: neg.rounds.length + 1,
    from: agentId,
    type: 'reject',
    reason: reason || null,
    timestamp: new Date().toISOString(),
  });

  neg.state = NEGOTIATION_STATES.REJECTED;
  neg.resolvedAt = new Date().toISOString();
  neg.updatedAt = new Date().toISOString();

  return neg;
}

function getNegotiation(id) {
  return negotiations.get(id) || null;
}

function listNegotiations(agentId) {
  const results = [];
  for (const neg of negotiations.values()) {
    if (neg.initiator === agentId || neg.responder === agentId) {
      results.push(neg);
    }
  }
  return results;
}

module.exports = {
  NEGOTIATION_STATES,
  openNegotiation,
  counterOffer,
  acceptNegotiation,
  rejectNegotiation,
  getNegotiation,
  listNegotiations,
};
