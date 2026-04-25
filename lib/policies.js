// Spending policies — per-agent, per-service, and per-time-period limits

const POLICY_TYPES = {
  PER_AGENT: 'per_agent',
  PER_SERVICE: 'per_service',
  PER_PERIOD: 'per_period',
};

const TIME_PERIODS = {
  HOUR: 'hour',
  DAY: 'day',
  WEEK: 'week',
  MONTH: 'month',
};

const PERIOD_MS = {
  hour: 60 * 60 * 1000,
  day: 24 * 60 * 60 * 1000,
  week: 7 * 24 * 60 * 60 * 1000,
  month: 30 * 24 * 60 * 60 * 1000,
};

const policies = new Map();
const spendingLedger = [];

function generatePolicyId() {
  return `pol-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

function createPolicy(params) {
  const { agentId, service, period, maxAmount, currency } = params;

  if (!maxAmount || typeof maxAmount !== 'number' || maxAmount <= 0) {
    throw new Error('maxAmount must be a positive number');
  }

  if (!agentId && !service && !period) {
    throw new Error('Policy must specify at least one of: agentId, service, period');
  }

  if (period && !PERIOD_MS[period]) {
    throw new Error(`Invalid period: ${period}. Valid: ${Object.keys(PERIOD_MS).join(', ')}`);
  }

  const id = generatePolicyId();
  const policy = {
    id,
    agentId: agentId || null,
    service: service || null,
    period: period || null,
    maxAmount,
    currency: currency || 'USDC',
    enabled: true,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  };

  policies.set(id, policy);
  return policy;
}

function getPolicy(id) {
  return policies.get(id) || null;
}

function listPolicies(filters = {}) {
  const results = [];
  for (const policy of policies.values()) {
    if (filters.agentId && policy.agentId !== filters.agentId) continue;
    if (filters.service && policy.service !== filters.service) continue;
    if (filters.enabled !== undefined && policy.enabled !== filters.enabled) continue;
    results.push(policy);
  }
  return results;
}

function updatePolicy(id, updates) {
  const policy = policies.get(id);
  if (!policy) throw new Error(`Policy ${id} not found`);

  if (updates.maxAmount !== undefined) {
    if (typeof updates.maxAmount !== 'number' || updates.maxAmount <= 0) {
      throw new Error('maxAmount must be a positive number');
    }
    policy.maxAmount = updates.maxAmount;
  }
  if (updates.enabled !== undefined) {
    policy.enabled = updates.enabled;
  }
  if (updates.period !== undefined) {
    if (updates.period && !PERIOD_MS[updates.period]) {
      throw new Error(`Invalid period: ${updates.period}`);
    }
    policy.period = updates.period;
  }

  policy.updatedAt = new Date().toISOString();
  return policy;
}

function deletePolicy(id) {
  if (!policies.has(id)) throw new Error(`Policy ${id} not found`);
  policies.delete(id);
  return { deleted: true, id };
}

function recordSpend(agentId, service, amount) {
  spendingLedger.push({
    agentId,
    service,
    amount,
    timestamp: new Date().toISOString(),
  });
}

function getSpendInPeriod(agentId, service, periodMs) {
  const cutoff = Date.now() - periodMs;
  let total = 0;

  for (const entry of spendingLedger) {
    if (new Date(entry.timestamp).getTime() < cutoff) continue;
    if (agentId && entry.agentId !== agentId) continue;
    if (service && entry.service !== service) continue;
    total += entry.amount;
  }

  return total;
}

function checkPolicies(agentId, service, proposedAmount) {
  const violations = [];
  const applicablePolicies = [];

  for (const policy of policies.values()) {
    if (!policy.enabled) continue;

    const agentMatch = !policy.agentId || policy.agentId === agentId;
    const serviceMatch = !policy.service || policy.service === service;

    if (!agentMatch || !serviceMatch) continue;
    applicablePolicies.push(policy);

    const periodMs = policy.period ? PERIOD_MS[policy.period] : null;
    const spendAgent = policy.agentId ? agentId : null;
    const spendService = policy.service ? service : null;
    const currentSpend = periodMs
      ? getSpendInPeriod(spendAgent, spendService, periodMs)
      : getSpendInPeriod(spendAgent, spendService, PERIOD_MS.month);

    if (currentSpend + proposedAmount > policy.maxAmount) {
      violations.push({
        policyId: policy.id,
        agentId: policy.agentId,
        service: policy.service,
        period: policy.period,
        maxAmount: policy.maxAmount,
        currentSpend,
        proposedAmount,
        wouldExceedBy: (currentSpend + proposedAmount) - policy.maxAmount,
      });
    }
  }

  return {
    allowed: violations.length === 0,
    violations,
    applicablePolicies: applicablePolicies.length,
    proposedAmount,
  };
}

module.exports = {
  POLICY_TYPES,
  TIME_PERIODS,
  createPolicy,
  getPolicy,
  listPolicies,
  updatePolicy,
  deletePolicy,
  recordSpend,
  checkPolicies,
};
