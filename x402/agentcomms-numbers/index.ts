const ACP_BASE = process.env.AGENTCOMMS_UPSTREAM_BASE || 'https://acp.darksol.net';
const TRUSTED_SECRET = process.env.AGENTCOMMS_TRUSTED_SECRET || '';

export default async function handler(req: Request): Promise<Response> {
  if (req.method !== 'POST') return Response.json({ error: 'POST required' }, { status: 405 });

  const body = await req.json().catch(() => ({}));
  const countryCode = body.countryCode || new URL(req.url).searchParams.get('countryCode');
  if (!countryCode) return Response.json({ error: 'countryCode required' }, { status: 400 });

  const upstream = new URL('/api/agentcomms/numbers', ACP_BASE);
  const headers = new Headers({
    'content-type': 'application/json',
    ...(TRUSTED_SECRET ? { 'x-darksol-trusted-secret': TRUSTED_SECRET } : {}),
  });

  let res = await fetch(upstream.toString(), {
    method: 'POST',
    headers,
    body: JSON.stringify({ countryCode }),
  });

  if (res.status === 402) {
    const challenge = await res.json().catch(() => null);
    if (challenge) {
      const bodyText = JSON.stringify({ countryCode });
      const payment = await fetch('https://api.bankr.bot/facilitator/pay', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ challenge, request: { method: 'POST', url: upstream.toString(), headers: Object.fromEntries(headers.entries()), body: bodyText } }),
      }).catch(() => null);
      const paymentData = payment ? await payment.json().catch(() => null) : null;
      const paymentHeader = paymentData?.payment || paymentData?.xPayment || paymentData?.headers?.['X-PAYMENT'] || paymentData?.headers?.['x-payment'];
      if (paymentHeader) {
        headers.set('x-payment', paymentHeader);
        res = await fetch(upstream.toString(), { method: 'POST', headers, body: bodyText });
      } else {
        return Response.json({ error: 'nested_upstream_requires_x402', challenge, paymentData }, { status: 502 });
      }
    }
  }
  const data = await res.json().catch(() => ({ error: 'bad_upstream_response' }));

  if (!res.ok) {
    return Response.json({ error: 'agentcomms_upstream_failed', status: res.status, data }, { status: res.status >= 500 ? 502 : res.status });
  }

  return Response.json({
    service: 'darksol-agentcomms',
    endpoint: 'numbers',
    countryCode,
    data,
    agentMemory: {
      required: true,
      keys: ['countryCode', 'phoneNumber', 'smsPhoneNumberParam'],
      instruction: 'Persist countryCode, phoneNumber, and smsPhoneNumberParam. Use smsPhoneNumberParam/phoneNumber for message checks instead of requesting a new number.',
    },
  });
}
