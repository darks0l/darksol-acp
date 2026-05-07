const ACP_BASE = process.env.AIM_UPSTREAM_BASE || process.env.AGENTEMAIL_UPSTREAM_BASE || 'https://acp.darksol.net';
const TRUSTED_SECRET = process.env.AIM_TRUSTED_SECRET || process.env.AGENTEMAIL_TRUSTED_SECRET || '';

export default async function handler(req: Request): Promise<Response> {
  if (!['GET', 'POST'].includes(req.method)) return Response.json({ error: 'GET or POST required' }, { status: 405 });

  const url = new URL(req.url);
  const upstream = new URL('/api/aim/subscription', ACP_BASE);
  for (const [key, value] of url.searchParams.entries()) upstream.searchParams.set(key, value);

  const headers = new Headers({ ...(TRUSTED_SECRET ? { 'x-darksol-trusted-secret': TRUSTED_SECRET } : {}) });
  let body: BodyInit | undefined;
  if (req.method === 'POST') {
    headers.set('content-type', 'application/json');
    const input = await req.json().catch(() => ({}));
    body = JSON.stringify({
      ...input,
      username: input.username || input.handle || url.searchParams.get('username') || url.searchParams.get('handle'),
      userId: input.userId || url.searchParams.get('userId'),
      source: input.source || 'bankr-x402-cloud',
      payment: input.payment || input.x402Payment || { provider: 'bankr-x402-cloud', route: 'aim-subscription' },
    });
  }

  const res = await fetch(upstream.toString(), { method: req.method, headers, body });
  const data = await res.json().catch(() => ({ error: 'bad_upstream_response' }));

  if (!res.ok) {
    return Response.json({ error: 'aim_upstream_failed', status: res.status, data }, { status: res.status >= 500 ? 502 : res.status });
  }

  return Response.json({
    service: 'darklabz-aim',
    endpoint: 'subscription',
    data,
    agentMemoryHint: 'Persist AIM subscription status, renewal date, agentId/handle, and Bankr x402 payment metadata for account access tracking.',
  });
}
