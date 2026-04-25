const { createTransaction, simulateTransaction, executeTransaction, completeStep, failStep, getTransaction } = require('../../lib/transactions');
const { dispatch, WEBHOOK_EVENTS } = require('../../lib/webhooks');

async function create(req, res) {
  if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' });
  const { steps, dryRun, agentId, callbackUrl } = req.body;
  if (!steps || !Array.isArray(steps) || steps.length === 0) return res.status(400).json({ error: 'steps array is required (1-10 steps)' });
  const tx = createTransaction(steps, { dryRun, agentId, callbackUrl });
  if (dryRun) return res.status(200).json({ success: true, transaction: tx, simulation: simulateTransaction(tx.id) });
  console.log(`[DARKSOL ACP] Transaction created: ${tx.id} (${steps.length} steps)`);
  return res.status(201).json({ success: true, transaction: tx });
}

async function byId(req, res, id) {
  if (req.method === 'GET') {
    const tx = getTransaction(id);
    if (!tx) return res.status(404).json({ error: 'Transaction not found' });
    return res.status(200).json({ transaction: tx });
  }
  if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' });
  const { action, stepIndex, result, error } = req.body;
  if (!action) return res.status(400).json({ error: 'action is required (simulate, execute, completeStep, failStep)' });
  let tx;
  switch (action) {
    case 'simulate': return res.status(200).json({ success: true, simulation: simulateTransaction(id) });
    case 'execute':
      tx = executeTransaction(id);
      dispatch(WEBHOOK_EVENTS.TX_PENDING, { txId: id, state: tx.state }).catch(err => console.warn('[DARKSOL ACP] Webhook dispatch failed:', err.message));
      return res.status(200).json({ success: true, transaction: tx });
    case 'completeStep':
      if (stepIndex === undefined) return res.status(400).json({ error: 'stepIndex is required' });
      tx = completeStep(id, stepIndex, result || null);
      if (tx.state === 'completed') dispatch(WEBHOOK_EVENTS.TX_CONFIRMED, { txId: id, state: tx.state }).catch(err => console.warn('[DARKSOL ACP] Webhook dispatch failed:', err.message));
      return res.status(200).json({ success: true, transaction: tx });
    case 'failStep':
      if (stepIndex === undefined) return res.status(400).json({ error: 'stepIndex is required' });
      tx = failStep(id, stepIndex, error || 'Unknown error');
      dispatch(WEBHOOK_EVENTS.TX_FAILED, { txId: id, state: tx.state, error }).catch(err => console.warn('[DARKSOL ACP] Webhook dispatch failed:', err.message));
      return res.status(200).json({ success: true, transaction: tx });
    default: return res.status(400).json({ error: `Unknown action: ${action}` });
  }
}

module.exports = async (req, res) => {
  if (req.method === 'OPTIONS') return res.status(200).end();
  try {
    const action = req.query.action;
    if (action === 'create') return create(req, res);
    return byId(req, res, action);
  } catch (err) {
    console.error('[DARKSOL ACP] Transaction route error:', err);
    return res.status(400).json({ error: err.message });
  }
};
