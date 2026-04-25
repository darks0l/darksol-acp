// Multi-step transaction support — chain multiple ACP operations atomically
// Also includes dry-run / simulation mode and retry with configurable backoff

const TX_STATES = {
  CREATED: 'created',
  SIMULATING: 'simulating',
  SIMULATED: 'simulated',
  EXECUTING: 'executing',
  STEP_EXECUTING: 'step_executing',
  COMPLETED: 'completed',
  FAILED: 'failed',
  ROLLED_BACK: 'rolled_back',
};

const transactions = new Map();

function generateTxId() {
  return `tx-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

function createTransaction(steps, opts = {}) {
  if (!Array.isArray(steps) || steps.length === 0) {
    throw new Error('Transaction requires at least one step');
  }
  if (steps.length > 10) {
    throw new Error('Transaction cannot exceed 10 steps');
  }

  for (let i = 0; i < steps.length; i++) {
    const step = steps[i];
    if (!step.service || !step.requirements) {
      throw new Error(`Step ${i} missing required fields: service, requirements`);
    }
  }

  const txId = generateTxId();
  const tx = {
    id: txId,
    state: TX_STATES.CREATED,
    dryRun: opts.dryRun === true,
    steps: steps.map((s, i) => ({
      index: i,
      service: s.service,
      requirements: s.requirements,
      dependsOn: typeof s.dependsOn === 'number' ? s.dependsOn : null,
      state: TX_STATES.CREATED,
      result: null,
      error: null,
    })),
    metadata: {
      agentId: opts.agentId || null,
      callbackUrl: opts.callbackUrl || null,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    },
    rollbackLog: [],
  };

  transactions.set(txId, tx);
  return tx;
}

function simulateTransaction(txId) {
  const tx = transactions.get(txId);
  if (!tx) throw new Error(`Transaction ${txId} not found`);
  if (tx.state !== TX_STATES.CREATED) {
    throw new Error(`Cannot simulate transaction in state: ${tx.state}`);
  }

  tx.state = TX_STATES.SIMULATING;
  tx.metadata.updatedAt = new Date().toISOString();

  const simulation = {
    txId,
    valid: true,
    warnings: [],
    estimatedCost: { total: 0, currency: 'USDC', breakdown: [] },
    estimatedDurationMinutes: 0,
    stepValidation: [],
  };

  for (const step of tx.steps) {
    if (step.dependsOn !== null) {
      if (step.dependsOn < 0 || step.dependsOn >= tx.steps.length) {
        simulation.valid = false;
        simulation.stepValidation.push({
          step: step.index,
          valid: false,
          error: `Invalid dependency: step ${step.dependsOn} does not exist`,
        });
        continue;
      }
      if (step.dependsOn >= step.index) {
        simulation.valid = false;
        simulation.stepValidation.push({
          step: step.index,
          valid: false,
          error: `Circular dependency: step ${step.index} depends on later step ${step.dependsOn}`,
        });
        continue;
      }
    }

    const isOnchain = step.service.includes('deploy');
    const cost = isOnchain ? 15 : 0.03;
    const duration = isOnchain ? 10 : 5;

    if (isOnchain && tx.steps.length > 3) {
      simulation.warnings.push(`Step ${step.index}: onchain deployments in large transactions increase failure risk`);
    }
    if (step.dependsOn !== null && step.dependsOn === step.index - 1 && tx.steps.length > 5) {
      simulation.warnings.push(`Step ${step.index}: long sequential dependency chains increase total execution time`);
    }

    simulation.estimatedCost.breakdown.push({
      step: step.index,
      service: step.service,
      estimated: cost,
    });
    simulation.estimatedCost.total += cost;
    simulation.estimatedDurationMinutes += duration;

    simulation.stepValidation.push({
      step: step.index,
      valid: true,
      service: step.service,
      estimatedCost: cost,
      estimatedDurationMinutes: duration,
    });
  }

  tx.state = TX_STATES.SIMULATED;
  tx.metadata.updatedAt = new Date().toISOString();
  tx.simulation = simulation;

  return simulation;
}

function executeTransaction(txId) {
  const tx = transactions.get(txId);
  if (!tx) throw new Error(`Transaction ${txId} not found`);
  if (tx.dryRun) throw new Error('Cannot execute a dry-run transaction');
  if (tx.state !== TX_STATES.CREATED && tx.state !== TX_STATES.SIMULATED) {
    throw new Error(`Cannot execute transaction in state: ${tx.state}`);
  }

  tx.state = TX_STATES.EXECUTING;
  tx.metadata.updatedAt = new Date().toISOString();
  tx.metadata.startedAt = new Date().toISOString();

  return tx;
}

function completeStep(txId, stepIndex, result) {
  const tx = transactions.get(txId);
  if (!tx) throw new Error(`Transaction ${txId} not found`);
  if (tx.state !== TX_STATES.EXECUTING) {
    throw new Error(`Transaction is not executing (state: ${tx.state})`);
  }

  const step = tx.steps[stepIndex];
  if (!step) throw new Error(`Step ${stepIndex} not found`);

  if (step.dependsOn !== null) {
    const depStep = tx.steps[step.dependsOn];
    if (!depStep || depStep.state !== TX_STATES.COMPLETED) {
      throw new Error(`Cannot complete step ${stepIndex} — dependency step ${step.dependsOn} not yet completed`);
    }
  }

  step.state = TX_STATES.COMPLETED;
  step.result = result;
  tx.metadata.updatedAt = new Date().toISOString();

  const allDone = tx.steps.every(s => s.state === TX_STATES.COMPLETED);
  if (allDone) {
    tx.state = TX_STATES.COMPLETED;
    tx.metadata.completedAt = new Date().toISOString();
  }

  return tx;
}

function failStep(txId, stepIndex, error) {
  const tx = transactions.get(txId);
  if (!tx) throw new Error(`Transaction ${txId} not found`);

  const step = tx.steps[stepIndex];
  if (!step) throw new Error(`Step ${stepIndex} not found`);

  step.state = TX_STATES.FAILED;
  step.error = error;
  tx.state = TX_STATES.FAILED;
  tx.metadata.updatedAt = new Date().toISOString();
  tx.metadata.failedAt = new Date().toISOString();

  tx.rollbackLog = tx.steps
    .filter(s => s.state === TX_STATES.COMPLETED)
    .map(s => ({ step: s.index, service: s.service, result: s.result }));

  return tx;
}

function getTransaction(txId) {
  return transactions.get(txId) || null;
}

const DEFAULT_RETRY_OPTS = {
  maxRetries: 3,
  initialDelayMs: 1000,
  maxDelayMs: 30000,
  backoffMultiplier: 2,
  retryableErrors: ['NETWORK_ERROR', 'TIMEOUT', 'SERVER_ERROR', 'NONCE_EXPIRED'],
};

function computeBackoffDelay(attempt, opts) {
  const delay = opts.initialDelayMs * Math.pow(opts.backoffMultiplier, attempt);
  const jitter = delay * 0.25 * Math.random();
  return Math.min(delay + jitter, opts.maxDelayMs);
}

function isRetryable(error, retryableErrors) {
  if (!error) return false;
  const code = error.code || error.message || '';
  return retryableErrors.some(re => code.includes(re));
}

async function withRetry(fn, opts = {}) {
  const config = { ...DEFAULT_RETRY_OPTS, ...opts };
  let lastError;

  for (let attempt = 0; attempt <= config.maxRetries; attempt++) {
    try {
      return await fn(attempt);
    } catch (err) {
      lastError = err;

      if (attempt >= config.maxRetries) break;
      if (!isRetryable(err, config.retryableErrors)) break;

      const delay = computeBackoffDelay(attempt, config);
      await new Promise(resolve => setTimeout(resolve, delay));
    }
  }

  throw lastError;
}

module.exports = {
  TX_STATES,
  createTransaction,
  simulateTransaction,
  executeTransaction,
  completeStep,
  failStep,
  getTransaction,
  withRetry,
  computeBackoffDelay,
  isRetryable,
  DEFAULT_RETRY_OPTS,
};
