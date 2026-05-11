const tests = [
  ['usdc','base'],
  ['eth','base'],
  ['usdc','ethereum'],
  ['eth','ethereum'],
  ['usdt','tron'],
  ['usdt','ethereum'],
  ['btc','btc'],
  ['ltc','ltc'],
];

async function run() {
  const results = [];
  for (const [tickerFrom, networkFrom] of tests) {
    const body = {
      route: 'cards.virtual',
      provider: 'swype',
      amount: 10,
      email: 'darksol@agentmail.to',
      humanCheckout: true,
      tickerFrom,
      networkFrom,
    };
    const res = await fetch('https://acp.darksol.net/api/spend/order', {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json' },
      body: JSON.stringify(body),
    });
    const text = await res.text();
    let parsed;
    try { parsed = JSON.parse(text); } catch { parsed = { raw: text }; }
    results.push({
      combo: `${tickerFrom}:${networkFrom}`,
      status: res.status,
      error: parsed.error || null,
      message: parsed.message || null,
      upstream: parsed.details?.upstreamMessage || null,
    });
  }
  console.log(JSON.stringify(results, null, 2));
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
