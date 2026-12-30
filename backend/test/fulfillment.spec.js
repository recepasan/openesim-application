let StripeService, EsimcardProvisioningService, EsimAccessWebhookProcessor, StripeWebhookProcessor, OrdersService;
beforeAll(async () => {
  ({ StripeService } = await import('../src/payments/stripe.service'));
  ({ EsimcardProvisioningService } = await import('../src/esimcard/esimcard-provisioning.service'));
  ({ EsimAccessWebhookProcessor } = await import('../src/webhooks/esimaccess.processor'));
  ({ StripeWebhookProcessor } = await import('../src/webhooks/stripe.processor'));
  ({ OrdersService } = await import('../src/orders/orders.service'));
});

function fixtures(overrides = {}) {
  const order = {
    id: 'order', userId: 'owner', status: 'PAID', provider: 'ESIMCARD',
    transactionId: 'txn', providerOrderNo: 'sim-1', providerRequestStartedAt: new Date(),
    items: [{ count: 1, packageName: 'Unlimited' }], amountCents: 800, currency: 'usd',
    ...overrides,
  };
  const db = {
    order: {
      findUnique: jest.fn().mockResolvedValue(order),
      findFirst: jest.fn().mockResolvedValue(order),
      findMany: jest.fn(),
      updateMany: jest.fn().mockResolvedValue({ count: 1 }),
    },
    esim: { create: jest.fn(), upsert: jest.fn() },
    $transaction: jest.fn((fn) => fn(db)),
  };
  const fcm = { sendToUser: jest.fn() };
  const sim = {
    id: 'sim-1', iccid: '123', status: 'inactive',
    universal_link: 'https://example.com/?carddata=LPA%3A1%24test%24code',
  };
  const provider = {
    getMyEsim: jest.fn().mockResolvedValue({ sim }),
    purchasePackage: jest.fn(),
    queryEsim: jest.fn(),
  };
  const card = new EsimcardProvisioningService(db, provider, {}, fcm);
  const access = new EsimAccessWebhookProcessor(null, db, provider, fcm);
  const stripe = new StripeWebhookProcessor(null, db, provider, card, { assertFulfillmentAllowed: jest.fn() });
  return { order, db, fcm, provider, card, access, stripe };
}

describe('eSIMCard ownership', () => {
  test('never guesses a SIM after an uncertain purchase or repeats the POST', async () => {
    const { card, provider, db } = fixtures({ providerOrderNo: null });
    await card.provisionPaidOrder('order');
    expect(provider.purchasePackage).not.toHaveBeenCalled();
    expect(provider.getMyEsim).not.toHaveBeenCalled();
    expect(db.$transaction).not.toHaveBeenCalled();
  });

  test.each([{ id: 'other' }, { id: 'sim-1', iccid: 'wrong' }])(
    'rejects mismatched purchase identity %j', async (sim) => {
      const { card, db } = fixtures({ providerPayload: { purchaseResponse: { data: { sim } } } });
      expect(await card.reconcilePaidOrder('order')).toBe(false);
      expect(db.$transaction).not.toHaveBeenCalled();
    },
  );

  test('rejects a detail response for a different profile', async () => {
    const { card, provider, db } = fixtures();
    provider.getMyEsim.mockResolvedValue({ sim: {
      id: 'other', status: 'active', iccid: '321', universal_link: 'other',
    } });
    expect(await card.reconcilePaidOrder('order')).toBe(false);
    expect(db.$transaction).not.toHaveBeenCalled();
  });

  test('only the winning paid order claim creates a profile and sends a notification', async () => {
    const { card, db, fcm } = fixtures();
    db.order.updateMany.mockResolvedValueOnce({ count: 1 }).mockResolvedValueOnce({ count: 0 });
    await Promise.all([card.reconcilePaidOrder('order'), card.reconcilePaidOrder('order')]);
    expect(db.order.updateMany.mock.calls[0][0].where).toMatchObject({
      id: 'order', status: 'PAID', providerOrderNo: 'sim-1', userId: 'owner',
    });
    expect(db.esim.create).toHaveBeenCalledTimes(1);
    expect(db.esim.create.mock.calls[0][0].data).toMatchObject({
      orderId: 'order', userId: 'owner', esimStatus: 'GOT_RESOURCE',
      activationCode: 'LPA:1$test$code',
    });
    expect(fcm.sendToUser).toHaveBeenCalledTimes(1);
  });
});

describe('eSIM Access deliveries', () => {
  const profile = { iccid: '123', transactionId: 'txn', orderNo: 'sim-1', ac: 'code' };
  test.each([
    [], [profile, profile], [{ ...profile, transactionId: 'different' }],
    [{ ...profile, orderNo: 'different' }], [{ ...profile, ac: '' }],
  ].map((list) => [list]))('refuses incomplete or conflicting profiles %j', async (list) => {
    const { provider, db, access } = fixtures({
      provider: 'ESIMACCESS', items: [{ count: list.length || 1 }],
    });
    provider.queryEsim.mockResolvedValue({ esimList: list });
    await expect(access.reconcilePaidOrder('order')).rejects.toThrow();
    expect(db.$transaction).not.toHaveBeenCalled();
  });

  test('waits for all pages before publishing multiple profiles', async () => {
    const { provider, db, fcm, access } = fixtures({
      provider: 'ESIMACCESS', items: [{ count: 2 }],
    });
    provider.queryEsim.mockResolvedValueOnce({ esimList: [profile], pager: { total: 2 } })
      .mockResolvedValueOnce({ esimList: [{ ...profile, iccid: '456' }] });
    expect(await access.reconcilePaidOrder('order')).toBe(true);
    expect(db.esim.upsert).toHaveBeenCalledTimes(2);
    expect(db.esim.upsert.mock.calls[0][0].where).toMatchObject({
      iccid: '123', orderId: 'order', userId: 'owner', provider: 'ESIMACCESS',
    });
    expect(fcm.sendToUser).toHaveBeenCalledTimes(1);
  });

  test('a refund while polling prevents profile assignment', async () => {
    const { provider, db, access, fcm } = fixtures({ provider: 'ESIMACCESS' });
    provider.queryEsim.mockResolvedValue({ esimList: [profile] });
    db.order.updateMany.mockResolvedValue({ count: 0 });
    expect(await access.reconcilePaidOrder('order')).toBe(false);
    expect(db.order.updateMany.mock.calls[0][0].where.status).toBe('PAID');
    expect(db.esim.upsert).not.toHaveBeenCalled();
    expect(fcm.sendToUser).not.toHaveBeenCalled();
  });
});

test('replayed Stripe success cannot overwrite a terminal status', async () => {
  const { db, stripe, provider } = fixtures({ provider: 'ESIMACCESS', providerOrderNo: null });
  db.order.updateMany.mockResolvedValue({ count: 0 });
  provider.placeOrder = jest.fn();
  await stripe.provisionOrder({
    status: 'succeeded', amount: 800, amount_received: 800, currency: 'usd',
    metadata: { orderId: 'order', transactionId: 'txn' },
  });
  expect(db.order.updateMany.mock.calls[0][0].where.OR).toEqual([
    { status: { in: ['CREATED', 'PAID'] } }, { status: 'FAILED', paidAt: null },
  ]);
  expect(provider.placeOrder).not.toHaveBeenCalled();
});

test('order history only selects customer-facing fields for the signed-in user', async () => {
  const { db } = fixtures();
  const service = new OrdersService(db);
  await service.listForUser('owner');
  await service.getStatus('owner', 'order');
  for (const lookup of [db.order.findMany, db.order.findFirst]) {
    const { where, select } = lookup.mock.calls[0][0];
    expect(where.userId).toBe('owner');
    expect(select.status).toBe(true);
    expect(select.providerPayload).toBeUndefined();
    expect(select.stripePaymentIntentId).toBeUndefined();
    expect(select.failedReason).toBeUndefined();
  }
});

test('callback identifiers must refer to the same provider order', async () => {
  const { db, access, provider } = fixtures({ status: 'REFUNDED' });
  await access.onOrderStatus({ orderStatus: 'GOT_RESOURCE', orderNo: 'ref', transactionId: 'txn' });
  expect(db.order.findFirst.mock.calls[0][0].where).toEqual({
    provider: 'ESIMACCESS', providerOrderNo: 'ref', transactionId: 'txn',
  });
  expect(provider.queryEsim).not.toHaveBeenCalled();
});

test('a late payment event cannot reopen a completed top-up', async () => {
  const { db, stripe, order, provider } = fixtures({ provider: 'ESIMACCESS' });
  db.topUp = {
    findUnique: jest.fn().mockResolvedValue({ ...order, providerOrderNo: null, esim: { iccid: '1' } }),
    updateMany: jest.fn().mockResolvedValue({ count: 0 }),
  };
  provider.topUp = jest.fn();
  await stripe.provisionTopUp({
    status: 'succeeded', amount: 800, amount_received: 800, currency: 'usd',
    metadata: { topUpId: order.id, transactionId: 'txn' },
  });
  expect(db.topUp.updateMany.mock.calls[0][0].where.OR).toEqual([
    { status: { in: ['CREATED', 'PAID'] } }, { status: 'FAILED', paidAt: null },
  ]);
  expect(provider.topUp).not.toHaveBeenCalled();
});

test('incorrect payment amount never reaches fulfillment', async () => {
  const { db, stripe } = fixtures();
  await expect(stripe.provisionOrder({
    status: 'succeeded', amount: 800, amount_received: 700, currency: 'usd',
    metadata: { orderId: 'order', transactionId: 'txn' },
  })).rejects.toThrow('amount mismatch');
  expect(db.order.updateMany).not.toHaveBeenCalled();
});


test.each(['ESIMACCESS', 'ESIMCARD'])('test payments cannot purchase from %s production', (provider) => {
  const settings = {
    STRIPE_SECRET_KEY: 'sk_test_fixture',
    ESIMACCESS_BASE_URL: 'https://api.esimaccess.com',
    ESIMCARD_BASE_URL: 'https://portal.esimcard.com/api/developer/reseller',
  };
  const service = new StripeService({ get: (key) => settings[key] });
  expect(() => service.assertFulfillmentAllowed(provider)).toThrow('local eSIM simulator');
  settings[provider + '_BASE_URL'] = 'http://127.0.0.1:3141';
  expect(() => service.assertFulfillmentAllowed(provider)).not.toThrow();
});

test('live backend refuses persisted test events', () => {
  const service = new StripeService({ get: () => 'sk_live_fixture' });
  expect(() => service.assertMode({ livemode: false })).toThrow('mode mismatch');
});
