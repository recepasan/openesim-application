const { createServer } = require('node:http');
const { randomUUID } = require('node:crypto');

// HTTP fixtures exercise the actual SDK encoders and both reseller clients.
// All identifiers and installation data are synthetic and non-installable.
exports.makeProvider = function makeProvider() {
  const calls = { access: 0, card: 0, topUp: 0, refunds: 0 };
  const profiles = new Map();
  const payments = new Map();
  const cardPlans = ['unlimited', 'rejected'].map((id) => ({
    id, name: 'Unlimited ' + id, price: 5, unlimited: true,
    package_validity: 7, package_validity_unit: 'DAY', data_quantity: -1,
    coverage: [{ code: 'TR' }],
  }));
  const sim = {
    id: randomUUID(), iccid: 'test-card-' + randomUUID(), status: 'inactive',
    universal_link: 'https://example.invalid/install?carddata=LPA%3A1%24test.invalid%24card',
  };
  const server = createServer(async (req, res) => {
    let raw = '';
    for await (const chunk of req) raw += chunk;
    const path = new URL(req.url, 'http://localhost').pathname;
    function send(data, status = 200) {
      res.writeHead(status, { 'content-type': 'application/json' });
      res.end(JSON.stringify(data));
    }
    if (path.startsWith('/v1/')) {
      const form = new URLSearchParams(raw);
      if (path === '/v1/customers') {
        return send(req.method === 'GET' ? { data: [] } : { id: 'cus_fixture' });
      }
      if (path === '/v1/payment_intents') {
        const metadata = {};
        for (const [field, value] of form) {
          const key = field.match(/^metadata\[(\w+)\]$/);
          if (key) metadata[key[1]] = value;
        }
        const id = 'pi_' + randomUUID();
        const intent = {
          id, object: 'payment_intent', livemode: false, metadata,
          amount: Number(form.get('amount')), currency: form.get('currency'),
          client_secret: id + '_secret_fixture', status: 'requires_payment_method',
        };
        payments.set(id, intent);
        return send(intent);
      }
      if (path.endsWith('/confirm')) {
        const pi = payments.get(path.split('/')[3]);
        if (pi && form.get('payment_method') === 'pm_card_visa') {
          return send({ ...pi, amount_received: pi.amount, status: 'succeeded' });
        }
      }
      if (path === '/v1/refunds') {
        calls.refunds++;
        return send({ id: 're_fixture', status: 'succeeded', livemode: false });
      }
      return send({ error: { message: 'Unexpected Stripe request' } }, 400);
    }

    const body = raw ? JSON.parse(raw) : {};
    const access = (obj) => send({ success: true, obj });
    const card = (data) => send({ status: true, data });
    switch (path) {
      case '/api/v1/open/package/list': {
        const slug = body.type === 'TOPUP' ? 'extra' : 'fixed';
        return access({ packageList: [{
          packageCode: slug, slug, name: 'Test 1GB', price: 20000,
          duration: 7, durationUnit: 'DAY', location: 'TR', volume: 1073741824,
        }] });
      }
      case '/api/v1/open/esim/order': {
        calls.access++;
        const orderNo = randomUUID();
        profiles.set(orderNo, {
          iccid: 'test-access-' + randomUUID(), orderNo, transactionId: body.transactionId,
          esimTranNo: randomUUID(), ac: 'LPA:1$test.invalid$fixed',
          qrCodeUrl: 'https://example.invalid/qr', esimStatus: 'GOT_RESOURCE',
          smdpStatus: 'RELEASED', totalVolume: 1073741824, packageList: [],
        });
        return access({ orderNo, transactionId: body.transactionId });
      }
      case '/api/v1/open/esim/query':
        return access({ esimList: [profiles.get(body.orderNo)].filter(Boolean) });
      case '/api/v1/open/esim/usage/query': {
        const profile = [...profiles.values()].find((p) => p.esimTranNo === body.esimTranNoList?.[0]);
        return access({ esimUsageList: profile ? [{
          esimTranNo: profile.esimTranNo, dataUsage: 1024, totalData: profile.totalVolume,
          lastUpdateTime: new Date().toISOString(),
        }] : [] });
      }
      case '/api/v1/open/esim/topup': {
        calls.topUp++;
        const profile = [...profiles.values()].find((p) => p.iccid === body.iccid);
        profile.totalVolume += 1073741824;
        return access({
          iccid: profile.iccid, transactionId: body.transactionId, totalVolume: profile.totalVolume,
          orderUsage: 1024, totalDuration: 14, expiredTime: '2031-05-20T12:00:00+0000',
        });
      }
      case '/packages/country': return card([{ id: 1, code: 'TR' }]);
      case '/packages/country/1': return card(cardPlans);
      case '/balance': return send({ status: true, balance: 100 });
      case '/package/purchase':
        calls.card++;
        if (body.package_type_id === 'rejected') return send({ status: false, message: 'Rejected' });
        return card({ sim_applied: true, sim });
      case '/my-esims/' + sim.id: return card({ sim, in_use_packages: [] });
      default:
        if (path.startsWith('/package/detail/')) {
          const plan = cardPlans.find((p) => p.id === path.split('/').pop());
          if (plan) return card(plan);
        }
        return send({ status: false }, 404);
    }
  });
  return { calls, server };
};
