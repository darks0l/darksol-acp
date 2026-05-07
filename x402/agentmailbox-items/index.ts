const ACP_BASE = process.env.AGENTMAILBOX_UPSTREAM_BASE || process.env.AGENTCOMMS_UPSTREAM_BASE || 'https://acp.darksol.net';
const TRUSTED_SECRET = process.env.AGENTMAILBOX_TRUSTED_SECRET || process.env.AGENTCOMMS_TRUSTED_SECRET || '';

export default async function handler(req: Request): Promise<Response> {
  if (req.method !== 'GET') return Response.json({ error: 'GET required' }, { status: 405 });

  const url = new URL(req.url);
  const upstream = new URL('/api/agentmailbox/items', ACP_BASE);
  for (const key of ['sort_order', 'page']) {
    const value = url.searchParams.get(key);
    if (value) upstream.searchParams.set(key, value);
  }

  const res = await fetch(upstream.toString(), {
    method: 'GET',
    headers: TRUSTED_SECRET ? { 'x-darksol-trusted-secret': TRUSTED_SECRET } : {},
  });
  const data = await res.json().catch(() => ({ error: 'bad_upstream_response' }));

  if (!res.ok) {
    return Response.json({ error: 'agentmailbox_upstream_failed', status: res.status, data }, { status: res.status >= 500 ? 502 : res.status });
  }

  return Response.json({
    service: 'darksol-agentmailbox',
    endpoint: 'items',
    data,
    agentMemoryHint: 'Persist mail item ids and addressId. Do not tight-loop physical mail checks.',
  });
}
