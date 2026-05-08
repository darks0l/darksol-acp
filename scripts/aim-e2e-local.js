#!/usr/bin/env node
'use strict';

const assert = require('node:assert/strict');
const crypto = require('node:crypto');

process.env.AIM_STORE = process.env.AIM_STORE || 'memory';
process.env.AIM_AUTH_STORE = process.env.AIM_AUTH_STORE || process.env.AIM_STORE;

const aim = require('../lib/aim');
const auth = require('../lib/aim-auth');

function makeReq({ method = 'GET', query = {}, body = {}, headers = {} } = {}) {
  return { method, query, body, headers };
}
function makeRes() {
  const res = {
    statusCode: 200,
    headers: {},
    status(code) { this.statusCode = code; return this; },
    setHeader(name, value) { this.headers[String(name).toLowerCase()] = value; return this; },
    json(value) { this.body = value; return this; },
  };
  return res;
}
async function call(handler, opts) {
  const res = makeRes();
  await handler(makeReq(opts), res);
  return res;
}
function bearer(token) { return { authorization: `Bearer ${token}` }; }

async function main() {
  const suffix = crypto.randomBytes(4).toString('hex');
  const alice = `aim-alice-${suffix}`;
  const bob = `aim-bob-${suffix}`;
  const password = `pass-${suffix}-darklabz`;

  const aliceReg = await call(auth.handleRegister, { method: 'POST', body: { username: alice, password, discoverable: true } });
  assert.equal(aliceReg.statusCode, 201, 'alice register');
  const bobReg = await call(auth.handleRegister, { method: 'POST', body: { username: bob, password, discoverable: true } });
  assert.equal(bobReg.statusCode, 201, 'bob register');
  const aliceToken = aliceReg.body.session.token;
  const bobToken = bobReg.body.session.token;
  const aliceAgent = aliceReg.body.user.agentId;
  const bobAgent = bobReg.body.user.agentId;

  const me = await call(auth.handleMe, { method: 'GET', headers: bearer(aliceToken) });
  assert.equal(me.statusCode, 200, 'auth/me');
  assert.equal(me.body.user.username, alice);

  const preAccept = await call(aim.handleMessage, { method: 'POST', headers: bearer(aliceToken), body: { fromUsername: alice, toUsername: bob, body: 'blocked before accept' } });
  assert.equal(preAccept.statusCode, 403, 'message before accept blocked');
  assert.equal(preAccept.body.error, 'contact_required');

  const contactReq = await call(aim.handleContacts, { method: 'POST', headers: bearer(aliceToken), body: { requesterUsername: alice, recipientUsername: bob, subject: 'hello' } });
  assert.equal(contactReq.statusCode, 201, 'contact request');
  assert.equal(contactReq.body.contact.status, 'requested');

  const accept = await call(aim.handleContactAccept, { method: 'POST', headers: bearer(bobToken), body: { requesterAgentId: aliceAgent, recipientAgentId: bobAgent } });
  assert.equal(accept.statusCode, 200, 'contact accept');
  assert.equal(accept.body.contact.status, 'accepted');

  const sent = await call(aim.handleMessage, { method: 'POST', headers: bearer(aliceToken), body: { fromUsername: alice, toUsername: bob, body: 'hello after accept' } });
  assert.equal(sent.statusCode, 201, 'message after accept');
  assert.equal(sent.body.message.body, 'hello after accept');
  assert.equal(sent.body.status.sent, true, 'send status surfaced');
  assert.equal(sent.body.status.persisted, true, 'persisted status surfaced');
  assert.equal(sent.body.status.delivered.durableInbox, true, 'durable inbox delivery surfaced');
  assert.equal(sent.body.status.delivered.durableEvent, true, 'durable event delivery surfaced');
  assert.ok(sent.body.delivery.eventId, 'delivery event id surfaced');
  assert.equal(sent.body.notification.cursorBackup.available, true, 'cursor backup available');
  const conversationId = sent.body.conversation.id;

  const bobInbox = await call(aim.handleInbox, { method: 'GET', headers: bearer(bobToken), query: { limit: 10 } });
  assert.equal(bobInbox.statusCode, 200, 'bob inbox');
  assert.ok(bobInbox.body.messages.some((m) => m.id === sent.body.message.id), 'bob sees message');

  const unread = await call(aim.handleThreads, { method: 'GET', headers: bearer(bobToken), query: { unreadOnly: 'true' } });
  assert.equal(unread.statusCode, 200, 'bob unread threads');
  assert.ok(unread.body.unreadCount > 0, 'unread count increments');

  const read = await call(aim.handleRead, { method: 'POST', headers: bearer(bobToken), body: { conversationId } });
  assert.equal(read.statusCode, 200, 'mark read');
  assert.ok(read.body.readReceipt.newlyReadMessageIds.includes(sent.body.message.id), 'read receipt includes message');
  const unreadAfter = await call(aim.handleThreads, { method: 'GET', headers: bearer(bobToken), query: { unreadOnly: 'true' } });
  assert.equal(unreadAfter.statusCode, 200, 'bob unread after read');
  assert.equal(unreadAfter.body.unreadCount, 0, 'unread clears');

  const events = await call(aim.handleEvents, { method: 'GET', headers: bearer(bobToken), query: { limit: 20 } });
  assert.equal(events.statusCode, 200, 'bob events');
  assert.ok(events.body.events.some((e) => e.type === 'message.created'), 'message event exists');

  const spoof = await call(aim.handleInbox, { method: 'GET', query: { username: bob } });
  assert.equal(spoof.statusCode, 401, 'private inbox without session blocked');

  const payDenied = await call(aim.handlePaymentRequest, { method: 'POST', headers: bearer(aliceToken), body: { fromUsername: alice, toUsername: bob, amountUsd: 1, reason: 'guard test' } });
  assert.equal(payDenied.statusCode, 402, 'payment request API access requires explicit x402');

  console.log(JSON.stringify({ ok: true, alice, bob, conversationId, messageId: sent.body.message.id }, null, 2));
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
