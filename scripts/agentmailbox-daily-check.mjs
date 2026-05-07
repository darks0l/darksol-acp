import fs from 'node:fs';

const baseUrl = process.env.AGENTMAILBOX_BASE_URL || 'https://acp.darksol.net';
const secret = process.env.AGENTMAILBOX_TRUSTED_SECRET || process.env.ORACLE_TRUSTED_CLIENT_SECRET || '';
if (!secret) throw new Error('AGENTMAILBOX_TRUSTED_SECRET or ORACLE_TRUSTED_CLIENT_SECRET required');

async function fetchJson(url, init = {}) {
  const res = await fetch(url, {
    ...init,
    headers: {
      accept: 'application/json',
      'x-agentmailbox-trusted-secret': secret,
      ...(init.headers || {}),
    },
  });
  const data = await res.json().catch(() => null);
  if (!res.ok) {
    const err = new Error(data?.message || data?.error || `HTTP ${res.status}`);
    err.status = res.status;
    err.data = data;
    throw err;
  }
  return data;
}

const registrations = await fetchJson(`${baseUrl}/api/agentmailbox/registrations?limit=100`);
const rows = Array.isArray(registrations.registrations) ? registrations.registrations : [];
const ready = rows.filter((row) => row.readyForMailChecks && row.addressId);
const pending = rows.filter((row) => !row.readyForMailChecks || !row.addressId);
const checks = [];

for (const row of ready) {
  try {
    const url = new URL(`${baseUrl}/api/agentmailbox/items`);
    url.searchParams.set('addressId', row.addressId);
    url.searchParams.set('sort_order', 'desc');
    url.searchParams.set('page', '1');
    const data = await fetchJson(url.toString());
    const items = data?.data?.items || data?.data?.data || data?.data || [];
    checks.push({
      requestId: row.requestId,
      recipientId: row.recipientId,
      addressId: row.addressId,
      recipientName: row.recipientName,
      ok: true,
      itemCount: Array.isArray(items) ? items.length : undefined,
      data,
    });
  } catch (err) {
    checks.push({
      requestId: row.requestId,
      recipientId: row.recipientId,
      addressId: row.addressId,
      recipientName: row.recipientName,
      ok: false,
      error: err.message,
      status: err.status,
    });
  }
}

const report = {
  checkedAt: new Date().toISOString(),
  baseUrl,
  totalRegistrations: rows.length,
  readyCount: ready.length,
  pendingCount: pending.length,
  pending: pending.map((row) => ({
    requestId: row.requestId,
    recipientId: row.recipientId,
    addressId: row.addressId,
    recipientName: row.recipientName,
    assignmentStatus: row.assignmentStatus,
    savedAt: row.savedAt,
  })),
  checks,
};

const outPath = process.env.AGENTMAILBOX_DAILY_REPORT_FILE || 'agentmailbox-daily-report.json';
fs.writeFileSync(outPath, JSON.stringify(report, null, 2));
console.log(JSON.stringify(report, null, 2));
