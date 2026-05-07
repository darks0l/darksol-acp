const ACP_BASE = process.env.AGENTCOMMS_UPSTREAM_BASE || 'https://acp.darksol.net';
const TRUSTED_SECRET = process.env.AGENTCOMMS_TRUSTED_SECRET || '';

function pickPhoneNumber(url: URL): string | null {
  return url.searchParams.get('phoneNumber') || url.searchParams.get('smsPhoneNumberParam') || url.searchParams.get('number');
}

export default async function handler(req: Request): Promise<Response> {
  if (req.method !== 'GET') return Response.json({ error: 'GET required' }, { status: 405 });

  const url = new URL(req.url);
  const countryCode = url.searchParams.get('countryCode');
  const phoneNumber = pickPhoneNumber(url);
  if (!countryCode || !phoneNumber) {
    return Response.json({ error: 'countryCode and phoneNumber required' }, { status: 400 });
  }

  const upstream = new URL('/api/agentcomms/messages', ACP_BASE);
  upstream.searchParams.set('countryCode', countryCode);
  upstream.searchParams.set('phoneNumber', phoneNumber);

  const res = await fetch(upstream.toString(), {
    method: 'GET',
    headers: TRUSTED_SECRET ? { 'x-darksol-trusted-secret': TRUSTED_SECRET } : {},
  });
  const data = await res.json().catch(() => ({ error: 'bad_upstream_response' }));

  if (!res.ok) {
    return Response.json({ error: 'agentcomms_upstream_failed', status: res.status, data }, { status: res.status >= 500 ? 502 : res.status });
  }

  return Response.json({
    service: 'darksol-agentcomms',
    endpoint: 'messages',
    countryCode,
    phoneNumber,
    data,
    agentMemoryHint: 'Reuse the same countryCode + smsPhoneNumberParam/phoneNumber. Do not repeatedly create new numbers for the same workflow.',
  });
}
