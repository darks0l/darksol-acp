// POST /api/jobs/submit — Accept job requests (ACP webhook or direct)
const SERVICES = ['context-compression', 'intent-routing', 'vision-analysis', 'price-oracle-endpoint', 'staking-pool-deploy', 'token-locker-deploy', 'prepaid-cards'];

module.exports = async (req, res) => {
  if (req.method === 'OPTIONS') return res.status(200).end();
  if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' });

  try {
    const { service, requirements, callbackUrl, jobId, acpMeta } = req.body;

    if (!service || !SERVICES.includes(service)) {
      return res.status(400).json({
        error: 'Invalid service',
        available: SERVICES
      });
    }

    if (!requirements || typeof requirements !== 'object') {
      return res.status(400).json({ error: 'Requirements object is required' });
    }

    // Generate internal job ID
    const internalJobId = jobId || `ds-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;

    // Route based on service category
    const isOnchain = service.includes('deploy');

    // For now: acknowledge receipt and queue for processing
    // In production, this triggers the actual execution pipeline
    const job = {
      id: internalJobId,
      service,
      status: 'accepted',
      category: isOnchain ? 'onchain' : 'ai',
      requirements,
      callbackUrl: callbackUrl || null,
      acpMeta: acpMeta || null,
      acceptedAt: new Date().toISOString(),
      estimatedDeliveryMinutes: isOnchain ? 10 : 5
    };

    // TODO: Wire to execution engine
    // - AI jobs → call Ollama (lfm2/qwen3-vl) via tunnel or direct
    // - Onchain jobs → deploy from contract templates via ethers.js
    // For now, return accepted status

    console.log(`[DARKSOL ACP] Job accepted: ${internalJobId} (${service})`);

    return res.status(202).json({
      success: true,
      job
    });

  } catch (err) {
    console.error('[DARKSOL ACP] Job submission error:', err);
    return res.status(500).json({ error: 'Internal server error' });
  }
};

