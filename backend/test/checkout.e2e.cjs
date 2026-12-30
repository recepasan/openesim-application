// Real Nest HTTP routes, Prisma, PostgreSQL and BullMQ. Never contact a reseller.
// Only --stripe plus E2E_STRIPE_KEY enables Stripe test-mode network calls.
const assert = require('node:assert/strict');
const { spawn, execFileSync } = require('node:child_process');
const { once } = require('node:events');
const { randomUUID, randomBytes } = require('node:crypto');
const { createServer } = require('node:http');
const { setTimeout: sleep } = require('node:timers/promises');
const Stripe = require('stripe');
const { PrismaClient } = require('@prisma/client');
const { makeProvider } = require('./provider-fixture.cjs');

const host = '127.0.0.1';
const secret = () => randomBytes(24).toString('hex');

async function listen(server) {
  server.listen(0, host);
  await once(server, 'listening');
  return server.address().port;
}

async function startRedis(cleanup) {
  const probe = createServer();
  const port = await listen(probe);
  await new Promise((resolve) => probe.close(resolve));
  const password = secret();
  const child = spawn('redis-server', ['-'], { stdio: ['pipe', 'pipe', 'inherit'] });
  cleanup.push(async () => {
    if (child.exitCode === null && child.kill('SIGTERM')) await once(child, 'exit');
  });
  child.stdin.end(`bind ${host}\nport ${port}\nrequirepass ${password}\nsave ""\nappendonly no\n`);
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('Redis did not start')), 5000);
    child.once('error', reject);
    child.once('exit', () => reject(new Error('Redis exited')));
    child.stdout.on('data', (chunk) => {
      if (chunk.toString().includes('Ready to accept connections')) {
        clearTimeout(timer);
        resolve();
      }
    });
  });
  return `redis://:${password}@${host}:${port}`;
}

async function main(cleanup) {
  const database = new URL(process.env.E2E_DATABASE_URL || 'postgresql://127.0.0.1:5432/esim_e2e');
  assert.equal(database.protocol, 'postgresql:');
  assert.equal(database.hostname, host);
  assert.equal(database.pathname, '/esim_e2e');
  assert.equal(database.search, '');
  const schema = 'e2e_' + randomBytes(10).toString('hex');
  database.searchParams.set('schema', schema);
  const external = process.argv.includes('--stripe');
  const key = external ? process.env.E2E_STRIPE_KEY : undefined;
  if (external && !/^(sk|rk)_test_[a-zA-Z0-9]+$/.test(key ?? '')) {
    throw new Error('Stripe mode requires a test-only E2E_STRIPE_KEY');
  }
  const fixture = makeProvider();
  const port = await listen(fixture.server);
  cleanup.push(() => fixture.server.close());
  const base = `http://${host}:${port}`;
  let webhookSecret = 'whsec_' + secret();
  Object.assign(process.env, {
    NODE_ENV: 'test', LOG_LEVEL: 'error', SMTP_HOST: host,
    FCM_SERVICE_ACCOUNT_PATH: '', FCM_SERVICE_ACCOUNT_JSON: '',
    REDIS_URL: await startRedis(cleanup), DATABASE_URL: database.href,
    ESIMACCESS_BASE_URL: base, ESIMACCESS_ACCESS_CODE: 'fixture',
    ESIMCARD_BASE_URL: base, ESIMCARD_API_TOKEN: 'fixture',
    ESIMACCESS_REGISTER_WEBHOOK: 'false', ESIMACCESS_WEBHOOK_IP_ALLOWLIST: host,
    JWT_ACCESS_SECRET: secret(), JWT_REFRESH_SECRET: secret(),
    STRIPE_SECRET_KEY: key || 'sk_test_local', STRIPE_WEBHOOK_SECRET: webhookSecret,
    PRICE_MARGIN: '1.5', PRICE_FLAT_USD: '0', APP_BASE_URL: base,
  });
  const db = new PrismaClient({ datasourceUrl: database.href });
  cleanup.push(async () => {
    try { await db.$executeRawUnsafe(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`); }
    finally { await db.$disconnect(); }
  });
  execFileSync(process.execPath, [require.resolve('prisma/build/index.js'), 'migrate', 'deploy'],
    { stdio: ['ignore', 'ignore', 'inherit'] });
  const { createApp } = require('../dist/main');
  const { StripeService } = require('../dist/payments/stripe.service');
  const app = await createApp();
  cleanup.push(() => app.close());
  const payments = app.get(StripeService);
  if (!key) {
    payments.client = new Stripe('sk_test_local', {
      apiVersion: '2023-10-16', host, port, protocol: 'http', maxNetworkRetries: 0,
    });
  }
  await app.listen(0, host);
  const url = await app.getUrl();
  let listener;
  if (key) {
    const { startListener } = require('./stripe-listener.cjs');
    listener = await startListener(key, url, cleanup);
    payments.webhookSecret = webhookSecret = listener.secret;
  }
  console.log('Ready. Stripe:', key ? 'Stripe test API' : 'loopback fixture');
  await runChecks({ url, stripe: payments.client, webhookSecret, db, fixture, listener });
}

async function runChecks({ url, stripe, webhookSecret, db, fixture, listener }) {
  async function http(path, { token, body, signature, status = 200 } = {}) {
    const response = await fetch(url + path, {
      method: body ? 'POST' : 'GET',
      headers: {
        'content-type': 'application/json',
        ...(token && { authorization: 'Bearer ' + token }),
        ...(signature && { 'stripe-signature': signature }),
      },
      body: typeof body === 'string' ? body : JSON.stringify(body),
      signal: AbortSignal.timeout(20000),
    });
    assert.equal(response.status, status, path + ' returned HTTP ' + response.status);
    const text = await response.text();
    return text ? JSON.parse(text) : null;
  }

  async function until(label, check, attempts = 80) {
    for (let i = 0; i < attempts; i++) {
      const result = await check();
      if (result) return result;
      await sleep(150);
    }
    throw new Error('Timed out waiting for ' + label);
  }

  const register = async () => (await http('/auth/register', {
    body: { email: 'esim-' + randomUUID() + '@example.com', password: secret() },
    status: 201,
  })).accessToken;
  const create = (slug) => http('/orders', { token, body: { items: [{ slug, count: 1 }] }, status: 201 });
  const order = (id) => http('/orders/' + id, { token });
  const waitOrder = async (id, state) => until(state, async () => {
    const row = await order(id);
    return row.status === state && row;
  });
  const sendEvent = async (event, status = 200, signingKey = webhookSecret) => {
    const body = JSON.stringify(event, null, 2);
    const signature = stripe.webhooks.generateTestHeaderString({ payload: body, secret: signingKey });
    return http('/webhooks/stripe', { body, signature, status });
  };

  async function pay(created) {
    assert.ok(created.clientSecret);
    listener?.expected.add(created.paymentIntentId);
    const intent = await stripe.paymentIntents.confirm(created.paymentIntentId, {
      payment_method: 'pm_card_visa', return_url: 'https://example.invalid/complete',
    });
    assert.equal(intent.livemode, false);
    assert.equal(intent.status, 'succeeded');
    assert.equal(intent.amount_received, created.amountCents);
    let event = {
      object: 'event', type: 'payment_intent.succeeded', id: 'evt_' + randomUUID(),
      livemode: false, data: { object: intent },
    };
    await sendEvent(event, 400, 'whsec_invalid');
    await sendEvent({ ...event, livemode: true }, 400);
    await sendEvent({ ...event, data: { object: { ...intent, livemode: true } } }, 400);
    assert.equal(await db.webhookEvent.count({ where: { notifyId: event.id } }), 0);
    if (listener) {
      event = await until('Stripe CLI webhook', () => listener.events.get(intent.id), 400);
    } else {
      await sendEvent(event);
    }
    await until('Stripe worker', async () => {
      const row = await db.webhookEvent.findUnique({ where: { notifyId: event.id } });
      if (row?.error) throw new Error('Stripe worker: ' + row.error);
      return row?.processedAt;
    });
    assert.equal((await sendEvent(event)).duplicate, true);
  }

  assert.equal((await http('/health/ready')).status, 'ok');
  const token = await register();
  const other = await register();
  assert.ok(token && other);
  const plans = await http('/packages?country=TR', { token });
  assert.equal(plans.length, 3);
  console.log('PASS PostgreSQL, Redis, signup, JWT and dual-provider catalog');
  const fixed = await create('fixed');
  assert.equal(fixed.amountCents, 300);
  assert.equal((await order(fixed.orderId)).status, 'CREATED');
  await pay(fixed);
  const paid = await waitOrder(fixed.orderId, 'PAID');
  const body = {
    notifyId: randomUUID(), notifyType: 'ORDER_STATUS',
    content: { orderNo: paid.providerOrderNo, transactionId: paid.transactionId, orderStatus: 'GOT_RESOURCE' },
  };
  await http('/webhooks/esimaccess', { body });
  const done = await waitOrder(fixed.orderId, 'PROVISIONED');
  assert.equal(done.esims.length, 1);
  await http('/webhooks/esimaccess', { body });
  assert.equal(fixture.calls.access, 1);
  const path = '/esims/' + done.esims[0].id;
  const profile = await http(path, { token });
  assert.equal(profile.activationCode, 'LPA:1$test.invalid$fixed');
  assert.equal(profile.qrCodeUrl, 'https://example.invalid/qr');
  assert.equal(profile.totalVolume, '1073741824');
  await http(path, { token: other, status: 404 });
  await http('/orders/' + fixed.orderId, { token: other, status: 404 });
  assert.deepEqual(await http('/esims', { token: other }), []);
  console.log('PASS signed payment, invalid signature, duplicate, eSIM Access delivery and ownership');

  const usageBefore = await http(path + '/usage', { token });
  assert.equal(usageBefore.totalVolume, '1073741824');
  const topUp = await http(path + '/topups', { token, body: { slug: 'extra' }, status: 201 });
  await pay(topUp);
  const topUpStatus = await http(path + '/topups/' + topUp.topUpId, { token });
  assert.equal(topUpStatus.status, 'PROVISIONED');
  assert.equal(fixture.calls.topUp, 1);
  const updated = await http(path, { token });
  assert.equal(updated.totalVolume, '2147483648');
  assert.equal(updated.remainVolume, '2147482624');
  assert.equal(updated.totalDuration, 14);
  assert.equal(updated.expiredTime, '2031-05-20T12:00:00.000Z');
  assert.equal((await http(path + '/usage', { token })).remain, '2147482624');
  console.log('PASS top-up, refreshed quota, expiry and usage cache');

  const unlimited = await create('unlimited');
  assert.equal(unlimited.amountCents, 750);
  await pay(unlimited);
  const delivered = await waitOrder(unlimited.orderId, 'PROVISIONED');
  const card = await http('/esims/' + delivered.esims[0].id, { token });
  assert.equal(card.activationCode, 'LPA:1$test.invalid$card');
  assert.equal(fixture.calls.card, 1);
  console.log('PASS eSIMCard one-shot purchase and activation code');

  const rejected = await create('rejected');
  await pay(rejected);
  await waitOrder(rejected.orderId, 'REFUNDED');
  if (listener) {
    const refunds = await stripe.refunds.list({ payment_intent: rejected.paymentIntentId });
    assert.equal(refunds.data.length, 1);
    assert.equal(refunds.data[0].amount, rejected.amountCents);
    assert.equal(refunds.data[0].status, 'succeeded');
  } else {
    assert.equal(fixture.calls.refunds, 1);
  }
  assert.equal((await http('/esims', { token })).length, 2);
  assert.equal(await db.webhookEvent.count({ where: { processedAt: null } }), 0);
  console.log('PASS provider rejection, single refund and no extra profile');
}

const cleanup = [];
main(cleanup).catch((error) => {
  console.error(error.type || error.name, error.code || '', error.stack?.split('\n').slice(0, 5).join('\n')
    .replace(/(?:[rs]k_test_|whsec_|postgresql:\/\/|pi_\w+_secret_)\S+/g, '[private]'));
  process.exitCode = 1;
}).finally(async () => {
  for (const close of cleanup.reverse()) {
    try { await close(); } catch (error) { console.error('Cleanup failed:', error.name); process.exitCode = 1; }
  }
});
