const ACP_BASE = process.env.AGENTMAILBOX_UPSTREAM_BASE || process.env.AGENTCOMMS_UPSTREAM_BASE || 'https://acp.darksol.net';
const TRUSTED_SECRET = process.env.AGENTMAILBOX_TRUSTED_SECRET || process.env.AGENTCOMMS_TRUSTED_SECRET || '';

export default async function handler(req: Request): Promise<Response> {
  if (req.method !== 'POST') return Response.json({ error: 'POST required' }, { status: 405 });

  const body = await req.json().catch(() => ({}));
  const addressId = body.addressId || body.address_id;
  const mailIds = Array.isArray(body.mailIds) ? body.mailIds : Array.isArray(body.mail_ids) ? body.mail_ids : [];
  if (!addressId || !mailIds.length) return Response.json({ error: 'addressId and mailIds required' }, { status: 400 });

  const upstream = new URL('/api/agentmailbox/open', ACP_BASE);
  const headers = new Headers({
    'content-type': 'application/json',
    ...(TRUSTED_SECRET ? { 'x-darksol-trusted-secret': TRUSTED_SECRET } : {}),
  });

  const res = await fetch(upstream.toString(), {
    method: 'POST',
    headers,
    body: JSON.stringify({ addressId, mailIds }),
  });
  const data = await res.json().catch(() => ({ error: 'bad_upstream_response' }));

  if (!res.ok) {
    return Response.json({ error: 'agentmailbox_upstream_failed', status: res.status, data }, { status: res.status >= 500 ? 502 : res.status });
  }

  return Response.json({
    service: 'darksol-agentmailbox',
    endpoint: 'open',
    addressId,
    mailIds,
    data,
    agentMemoryHint: 'Mail open/scan requested. Persist returned scan/status metadata and avoid duplicate scan requests unless user asks.',
  });
}
