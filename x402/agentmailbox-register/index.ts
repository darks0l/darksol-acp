const ACP_BASE = process.env.AGENTMAILBOX_UPSTREAM_BASE || process.env.AGENTCOMMS_UPSTREAM_BASE || 'https://acp.darksol.net';
const TRUSTED_SECRET = process.env.AGENTMAILBOX_TRUSTED_SECRET || process.env.AGENTCOMMS_TRUSTED_SECRET || '';

export default async function handler(req: Request): Promise<Response> {
  if (req.method !== 'POST') return Response.json({ error: 'POST required' }, { status: 405 });

  const body = await req.json().catch(() => ({}));
  const recipientName = body.recipientName || body.name || body.label || 'darksol live test';

  const upstream = new URL('/api/agentmailbox/register', ACP_BASE);
  const headers = new Headers({
    'content-type': 'application/json',
    ...(TRUSTED_SECRET ? { 'x-darksol-trusted-secret': TRUSTED_SECRET } : {}),
  });

  const res = await fetch(upstream.toString(), {
    method: 'POST',
    headers,
    body: JSON.stringify({ ...body, recipientName, label: body.label || recipientName, source: body.source || 'bankr-x402-cloud' }),
  });
  const data = await res.json().catch(() => ({ error: 'bad_upstream_response' }));

  if (!res.ok) {
    return Response.json({ error: 'agentmailbox_upstream_failed', status: res.status, data }, { status: res.status >= 500 ? 502 : res.status });
  }

  return Response.json({
    service: 'darksol-agentmailbox',
    endpoint: 'register',
    recipientName,
    data,
    agentMemoryHint: 'Persist registration.requestId, recipientId, addressId, recipientName, and mailingAddress. If readyForMailChecks is false, wait for address assignment before checking mail.'
  });
}
