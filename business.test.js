const { test, before } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { Socket } = require('node:net');
const { generateKeyPair, exportJWK, SignJWT } = require('jose');
const { ObjectId } = require('mongodb');

const rows = { user: [], services: [], bookings: [], transactions: [] };
function matches(row, filter) {
  return Object.entries(filter).every(([key, value]) => {
    if (key === '$or') return value.some(part => matches(row, part));
    if (value === null) return row[key] == null;
    if (value?.$lte) return row[key] <= value.$lte;
    if (value?.$in) return value.$in.map(String).includes(String(row[key]));
    if (value?.$ne) return row[key] !== value.$ne;
    return String(row[key]) === String(value);
  });
}
const db = {
  client: { startSession: () => ({ withTransaction: fn => fn(), endSession: async () => {} }) },
  collection(name) {
    const all = filter => rows[name].filter(row => matches(row, filter));
    return {
      findOne: filter => all(filter)[0],
      find(filter, { projection } = {}) {
        let items = all(filter);
        return {
          sort() { return this; },
          skip(n) { items = items.slice(n); return this; },
          limit(n) { items = items.slice(0, n); return this; },
          async toArray() {
            if (!projection) return items;
            return items.map(row => Object.fromEntries(Object.entries(row)
              .filter(([key]) => key === '_id' || projection[key])));
          },
        };
      },
      countDocuments: filter => all(filter).length,
      insertOne(doc) {
        doc._id ??= new ObjectId();
        rows[name].push(doc);
        return { insertedId: doc._id };
      },
      updateMany(filter, update) { all(filter).forEach(row => Object.assign(row, update.$set)); },
      updateOne(filter, update) {
        return { matchedCount: Number(Boolean(this.findOneAndUpdate(filter, update))) };
      },
      findOneAndUpdate(filter, update) {
        const row = all(filter)[0];
        if (row) Object.assign(row, update.$set);
        return row;
      },
    };
  },
};
let app;
const tokens = {};
before(async t => {
  const { privateKey, publicKey } = await generateKeyPair('RS256');
  const jwk = await exportJWK(publicKey);
  t.mock.method(global, 'fetch', async () => Response.json({ keys: [jwk] }));
  Object.assign(process.env, {
    AUTH_JWKS_URL: 'https://test.invalid/jwks', JWT_ISSUER: 'test', JWT_AUDIENCE: 'api',
    MONGODB_URI: 'mongodb://localhost', DB_NAME: 'test', IMGBB_API_KEY: 'mock',
  });
  Object.assign(require('./src/config/db'), { getDb: () => db, getCollection: name => db.collection(name) });
  const seed = require('./scripts/seed');
  for (let i = 0; i < 2; i++) {
    for (const vendor of seed.DEMO_VENDORS) {
      const owner = await seed.upsertVendor(db, vendor);
      for (const service of seed.DEMO_SERVICES.filter(s => s.vendorKey === vendor.key)) {
        await seed.upsertService(db, service, String(owner._id));
      }
    }
  }
  for (const role of ['customer', 'admin', 'blocked', 'vendor']) {
    const user = { _id: new ObjectId(), role, isBlocked: role === 'blocked' };
    rows.user.push(user);
    tokens[role] = await new SignJWT({}).setProtectedHeader({ alg: 'RS256' })
      .setSubject(String(user._id)).setIssuer('test').setAudience('api')
      .setExpirationTime('5m').sign(privateKey);
  }
  app = require('./src/app');
});

async function request(path, init) {
  const wire = new Request('https://test.invalid' + path, init);
  const bytes = Buffer.from(await wire.arrayBuffer());
  const req = new http.IncomingMessage(new Socket());
  req.url = path;
  req.method = wire.method;
  req.headers = Object.fromEntries(wire.headers);
  req.headers['content-length'] = String(bytes.length);
  req.push(bytes);
  req.push(null);
  const res = new http.ServerResponse(req);
  return new Promise((resolve, reject) => {
    res.end = chunk => resolve({ status: res.statusCode, json: () => JSON.parse(String(chunk)) });
    app(req, res, reject);
  });
}
async function call(path, role, method = 'GET', data, expected = 200) {
  const headers = role ? { Authorization: 'Bearer ' + tokens[role] } : {};
  let body = data;
  if (data && !(data instanceof FormData)) {
    headers['content-type'] = 'application/json';
    body = JSON.stringify(data);
  }
  const response = await request('/api/' + path, { method, headers, body });
  const json = await response.json();
  assert.equal(response.status, expected, JSON.stringify(json));
  assert.equal(json.success, expected < 400);
  return json.data || json.error;
}

test('repeat seed links six public categories to free vendors', () => {
  const { SERVICE_CATEGORIES } = require('./src/utils/domain');
  assert.deepEqual(rows.services.map(s => s.category), SERVICE_CATEGORIES);
  for (const s of rows.services) {
    assert.ok(s.isActive && s.status === 'approved');
    assert.ok(rows.user.some(u => String(u._id) === s.vendorId && u.role === 'vendor'));
  }
});
test('Harmony migrates in place at the free limit and remains unique on rerun', async () => {
  const { DEMO_SERVICES, upsertService } = require('./scripts/seed');
  const fashion = DEMO_SERVICES.find(s => s.category === 'wedding-fashion');
  const legacy = rows.services.find(s => s.seedKey === 'svc-music-luna');
  const { _id, vendorId } = legacy;
  const others = rows.services.filter(s => s !== legacy);
  const snapshot = JSON.stringify(others);
  Object.assign(legacy, { name: 'Harmony Wedding Band', category: 'music' });
  assert.equal(db.collection('services').countDocuments({ vendorId, isActive: true }), 3);
  for (let i = 0; i < 2; i++) {
    assert.deepEqual(await upsertService(db, fashion, vendorId), { action: 'updated', id: _id });
    assert.equal(legacy.name, 'Modest Wedding Fashion');
    assert.equal(legacy.category, 'wedding-fashion');
    assert.equal(rows.services.length, 6);
    assert.equal(JSON.stringify(others), snapshot);
  }
});
test('GET /api/services returns six approved demo quotes and matching local assets', async () => {
  const { services } = await call('services');
  assert.equal(services.length, 6);
  for (const demo of require('./scripts/seed').DEMO_SERVICES) {
    const service = services.find(item => item.category === demo.category);
    assert.equal(service.name, demo.name);
    assert.equal(service.price, demo.price);
    assert.equal(service.currency, 'BDT');
    assert.deepEqual(service.images, ['/weddings/' + demo.category + '.webp']);
  }
});
test('details require JWT, admin enforces role, blocked users lose access', async () => {
  const path = 'services/' + rows.services[0]._id;
  await call(path, null, 'GET', null, 401);
  await call(path, 'invalid', 'GET', null, 401);
  await call(path, 'blocked', 'GET', null, 403);
  await call('admin/users', 'customer', 'GET', null, 403);
  assert.equal((await call(path, 'customer')).service.category, 'photography');
});
test('plan limit includes the third slot and permits premium', async () => {
  const { withActiveServiceLimit } = require('./src/utils/serviceLimit');
  const user = { id: rows.services[0].vendorId };
  await assert.rejects(withActiveServiceLimit(user, () => true), { code: 'ACTIVE_SERVICE_LIMIT' });
  const owner = rows.user.find(u => String(u._id) === user.id);
  Object.assign(owner, { subscriptionPlan: 'premium', subscriptionExpiresAt: new Date(Date.now() + 60000) });
  assert.equal(await withActiveServiceLimit(user, () => true), true);
  Object.assign(owner, { subscriptionPlan: 'free', subscriptionExpiresAt: null });
});
test('pending service, ownership, approval, duplicate booking and terminal states', async () => {
  const fields = { name: 'Tailoring', category: 'wedding-fashion', location: 'Dhaka', price: 10,
    description: 'Bridal tailoring', images: ['https://example.org/a.jpg'] };
  await call('vendor/services', 'vendor', 'POST', { ...fields, category: 'music' }, 400);
  const { service } = await call('vendor/services', 'vendor', 'POST', fields, 201);
  assert.equal(service.status, 'pending');
  assert.equal(service.isActive, false);
  await call('vendor/services/' + rows.services[0]._id, 'vendor', 'DELETE', null, 403);
  await call('admin/services/' + service.id + '/status', 'admin', 'PATCH', { status: 'approved', isActive: true });
  const input = { serviceId: service.id, eventDate: '2035-01-01', eventLocation: 'Dhaka' };
  const book = status => call('customer/bookings', 'customer', 'POST', input, status);
  const first = await book(201);
  await book(409);
  const cancel = id => 'customer/bookings/' + id + '/cancel';
  await call(cancel(first.booking.id), 'customer', 'PATCH');
  const second = await book(201);
  const path = 'vendor/bookings/' + second.booking.id + '/status';
  await call(path, 'vendor', 'PATCH', { status: 'accepted' });
  await call(path, 'vendor', 'PATCH', { status: 'rejected' }, 409);
  await call(cancel(second.booking.id), 'customer', 'PATCH', null, 409);
  await book(409);
  input.serviceId = String(rows.services[0]._id);
  const original = rows.services[0].vendorId;
  rows.services[0].vendorId = first.booking.customerId;
  assert.equal((await book(400)).code, 'OWN_SERVICE_BOOKING');
  rows.services[0].vendorId = original;
});
test('profile allowlist and admin blocking guard', async () => {
  await call('profile', 'customer', 'PATCH', { role: 'admin' }, 400);
  await call('profile', 'customer', 'PATCH', { bio: 'hello' });
  const other = new ObjectId();
  rows.user.push({ _id: other, role: 'admin' });
  await call('admin/users/' + other + '/status', 'admin', 'PATCH', { status: 'blocked' }, 409);
});
test('profile patches preserve omitted photos and clear both aliases on null or blank', async () => {
  const photo = 'https://example.org/profile.jpg';
  const patch = body => call('profile', 'customer', 'PATCH', body);
  for (const clear of [{ image: null }, { image: '' }, { avatarUrl: null }, { avatarUrl: '  ' }]) {
    const { user } = await patch({ image: photo });
    const saved = rows.user.find(row => String(row._id) === user.id);
    await patch({ bio: 'Updated' });
    assert.equal(saved.image, photo);
    assert.equal(saved.avatarUrl, photo);
    assert.equal((await patch(clear)).user.avatarUrl, '');
    assert.equal(saved.image, null);
    assert.equal(saved.avatarUrl, null);
    await patch({ location: 'Dhaka' });
    assert.equal(saved.image, null);
  }
  await call('profile', 'customer', 'PATCH', { image: false }, 400);
});
test('multipart forwards the server key and rejects disguised text', async t => {
  t.mock.method(global, 'fetch', async (url, init) => {
    assert.equal(new URLSearchParams(init.body).get('key'), 'mock');
    return Response.json({ success: true, data: { url: 'https://example.org/test.png' } });
  });
  const form = new FormData();
  form.append('image', new Blob([Buffer.from('89504e470d0a1a0a', 'hex')], { type: 'image/png' }), 'a.png');
  await call('uploads/image', null, 'POST', form, 401);
  const { url } = await call('uploads/image', 'customer', 'POST', form, 201);
  assert.equal(url, 'https://example.org/test.png');
  const { user } = await call('profile', 'customer', 'PATCH', { image: url });
  const saved = rows.user.find(row => String(row._id) === user.id);
  assert.equal(saved.image, url);
  assert.equal(saved.avatarUrl, url);

  const uploaded = await call('uploads/image', 'vendor', 'POST', form, 201);
  const { service } = await call('vendor/services', 'vendor', 'POST', {
    name: 'Studio', category: 'photography', location: 'Dhaka', price: 12000,
    description: 'Studio photography', images: [uploaded.url],
  }, 201);
  assert.deepEqual(service.images, [uploaded.url]);
  await call('vendor/services', 'vendor', 'POST', {
    name: 'Studio', category: 'photography', location: 'Dhaka', price: 12000,
    description: 'Studio photography', images: [],
  }, 400);
  await call('vendor/services/' + service.id, 'vendor', 'PATCH', { images: [] }, 400);
  await call('vendor/services/' + service.id, 'vendor', 'PATCH', { location: 'Sylhet' });
  assert.deepEqual(rows.services.find(row => String(row._id) === service.id).images, [uploaded.url]);
  const images = ['https://example.org/cover.jpg', uploaded.url];
  await call('vendor/services/' + service.id, 'vendor', 'PATCH', { images });
  assert.deepEqual(rows.services.find(row => String(row._id) === service.id).images, images);

  const oversized = new FormData();
  oversized.set('image', new Blob([Buffer.alloc(5 * 1024 * 1024 + 1)], { type: 'image/png' }), 'big.png');
  await call('uploads/image', 'vendor', 'POST', oversized, 413);
  await call('uploads/image', 'vendor', 'POST', { image: 'dGVzdA==', mimeType: 'image/png' }, 400);
});

test('catalog scopes search, literal filters, price order and pagination', async t => {
  const original = db.collection;
  t.mock.method(db, 'collection', name => {
    if (name !== 'services') return original(name);
    return {
      find(filter, options) {
        assert.equal(filter.status, 'approved');
        assert.equal(filter.isActive, true);
        assert.equal(filter.category, 'venue');
        assert.equal(filter.currency, 'BDT');
        assert.deepEqual(filter.price, { $gte: 5, $lte: 100 });
        assert.equal(filter.location.$regex, 'Dhaka');
        const rx = filter.$and[0].$or[0].name;
        assert.ok(rx.test('A+B') && !rx.test('AAAB'));
        assert.equal(options.projection.description, undefined);
        return {
          sort(order) { assert.equal(order.price, -1); return this; },
          skip(n) { assert.equal(n, 4); return this; },
          limit(n) { assert.equal(n, 4); return this; },
          toArray: async () => [],
        };
      },
      countDocuments: async () => 4,
    };
  });
  const query = 'search=A%2BB&category=venue&location=Dhaka&sort=price_desc&minPrice=5&maxPrice=100&page=2&limit=4';
  const data = await call('services?' + query);
  assert.equal(data.pagination.total, 4);
  await call('services?minPrice=10&maxPrice=2', null, 'GET', null, 400);
});

test('Stripe test checkout, signed payments, renewal, expiry and cancellation', async t => {
  const Stripe = require('stripe');
  const key = 'sk_test_' + 'a'.repeat(24);
  const secret = 'whsec_' + 'b'.repeat(24);
  const client = new Stripe(key);
  const vendor = rows.user.find(u => u.role === 'vendor' && !u.seedKey);
  const vendorId = String(vendor._id);
  const path = 'vendor/checkout';
  await call(path, null, 'POST', {}, 401);
  for (const role of ['admin', 'customer']) await call(path, role, 'POST', {}, 403);
  const env = { STRIPE_SECRET_KEY: key, STRIPE_WEBHOOK_SECRET: secret,
    STRIPE_PREMIUM_AMOUNT: '50000', STRIPE_PREMIUM_CURRENCY: 'bdt' };
  const previous = { ...process.env };
  t.after(() => {
    for (const name of Object.keys(env)) {
      if (previous[name] === undefined) delete process.env[name];
      else process.env[name] = previous[name];
    }
  });
  delete process.env.STRIPE_SECRET_KEY;
  await call(path, 'vendor', 'POST', {}, 503);
  Object.assign(process.env, env);
  for (const prefix of ['sk_live_', 'rk_live_', 'rkcs_live_', 'pk_test_']) {
    process.env.STRIPE_SECRET_KEY = prefix + 'a'.repeat(24);
    await call(path, 'vendor', 'POST', {}, 503);
    assert.equal((await call('vendor/subscription', 'vendor')).available, false);
  }
  for (const prefix of ['sk_test_', 'rk_test_', 'rkcs_test_']) {
    process.env.STRIPE_SECRET_KEY = prefix + 'a'.repeat(24);
    assert.equal((await call('vendor/subscription', 'vendor')).available, true);
  }
  vendor.stripeAttempt = 'legacy-card';
  const sessions = Object.getPrototypeOf(client.checkout.sessions);
  const legacy = { status: 'open', livemode: false, mode: 'subscription', client_reference_id: vendorId,
    metadata: { vendorId, plan: 'wedplan-premium-monthly', attempt: vendor.stripeAttempt },
    url: 'https://checkout.stripe.com/c/pay/cs_test_legacy' };
  t.mock.method(sessions, 'list', async function* () { yield legacy; });
  let metadata;
  const logs = t.mock.method(console, 'error', () => {});
  const denied = t.mock.method(Object.getPrototypeOf(client.checkout.sessions), 'create', async () => {
    throw Object.assign(new Error('Denied ' + key), {
      type: 'StripePermissionError', statusCode: 403, requestId: 'req_123',
      code: 'permission_denied', param: secret, raw: { message: secret },
    });
  });
  assert.equal((await call(path, 'vendor', 'POST', {})).url, legacy.url);
  legacy.status = 'complete';
  await call(path, 'vendor', 'POST', {}, 409);
  assert.equal(denied.mock.callCount(), 0);
  legacy.status = 'expired';
  await call(path, 'vendor', 'POST', {}, 502);
  const first = denied.mock.calls[0].arguments;
  assert.notEqual(first[1].idempotencyKey, 'wedplan-legacy-card');
  assert.equal(first[1].idempotencyKey, 'wedplan-' + vendor.stripeAttempt);
  const diagnostic = logs.mock.calls[0].arguments[1];
  assert.equal(diagnostic.requestId, 'req_123');
  assert.equal(diagnostic.status, 403);
  assert.equal(diagnostic.code, 'permission_denied');
  assert.equal(diagnostic.param, undefined);
  assert.doesNotMatch(JSON.stringify(logs.mock.calls.map(c => c.arguments)), /sk_test_|whsec_/);
  denied.mock.restore();
  logs.mock.restore();
  const opened = { id: 'cs_test_example', livemode: false, status: 'open',
    url: 'https://checkout.stripe.com/c/pay/cs_test_example' };
  let verified;
  t.mock.method(sessions, 'retrieve', async (id, options) => {
    assert.equal(id, opened.id);
    if (verified) {
      assert.deepEqual(options.expand, ['invoice.payments', 'subscription']);
      return verified;
    }
    return { ...opened, metadata };
  });
  const create = t.mock.method(sessions, 'create', async (input, options) => {
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(input.mode, 'subscription');
    assert.equal(Object.hasOwn(input, 'payment_method_types'), false);
    assert.equal(Object.hasOwn(input, 'automatic_payment_methods'), false);
    const origin = new URL(require('./src/config/env').allowedOrigins[0]).origin;
    assert.equal(input.success_url, origin + '/payment/success?attempt=' + input.metadata.attempt);
    assert.equal(input.cancel_url, origin + '/payment/cancel');
    const price = input.line_items[0].price_data;
    assert.deepEqual([price.unit_amount, price.currency, price.recurring.interval], [50000, 'bdt', 'month']);
    assert.equal(input.client_reference_id, vendorId);
    assert.equal(input.subscription_data.metadata.vendorId, vendorId);
    if (metadata) assert.equal(input.metadata.attempt, metadata.attempt);
    metadata = input.subscription_data.metadata;
    assert.equal(options.idempotencyKey, 'wedplan-' + metadata.attempt);
    return opened;
  });
  await Promise.all([call(path, 'vendor', 'POST', { amount: 1, vendorId: 'other' }),
    call(path, 'vendor', 'POST', {})]);
  assert.equal(create.mock.callCount(), 1);
  assert.deepEqual(create.mock.calls[0].arguments, first);
  await call(path, 'vendor', 'POST', {});
  assert.equal(create.mock.callCount(), 1);
  const status = () => call('vendor/subscription?attempt=' + metadata.attempt, 'vendor');
  assert.equal((await status()).confirmed, false);

  const now = Math.floor(Date.now()/1000);
  const invoice = {
    id: 'in_first', livemode: false, status: 'paid', amount_paid: 50000, currency: 'bdt',
    billing_reason: 'subscription_create', parent: { subscription_details: { metadata, subscription: 'sub_test' } },
    lines: { data: [{ amount: 50000, period: { end: now + 2592000 } }] },
  };
  async function send(type, object, expected = 200, valid = true) {
    const body = JSON.stringify({ id: 'evt_' + object.id, type, created: now, api_version: '2026-12-16.endive',
      livemode: object.livemode, data: { object } });
    const signature = client.webhooks.generateTestHeaderString({ payload: body, secret });
    const result = await request('/api/stripe/webhook', { method: 'POST', body: valid ? body : body + ' ',
      headers: { 'content-type': 'application/json', 'stripe-signature': signature } });
    assert.equal(result.status, expected, JSON.stringify(result.json()));
  }
  const paid = 'invoice.payment_succeeded';
  await send(paid, { ...invoice, parent: { subscription_details: {
    metadata: { ...metadata, attempt: 'unrelated' }, subscription: 'sub_test',
  } } });
  assert.equal((await status()).premium, false);
  await send(paid, invoice, 400, false);
  await send(paid, { ...invoice, livemode: true }, 400);
  await send(paid, { ...invoice, amount_paid: 1 });
  const checkout = { id: 'cs_test_pending', metadata, livemode: false, payment_status: 'unpaid' };
  await send('checkout.session.completed', checkout);
  await send('checkout.session.async_payment_failed', checkout);
  assert.equal(rows.transactions.length, 0);
  assert.equal((await status()).premium, false);
  function records(id, sub) {
    const completed = { id: opened.id, metadata, livemode: false, payment_status: 'paid',
      status: 'complete', mode: 'subscription', currency: 'bdt', amount_total: 50000,
      client_reference_id: vendorId, payment_intent: null, invoice: id, subscription: sub };
    verified = { ...completed,
      invoice: { ...invoice, id, parent: { subscription_details: { metadata, subscription: sub } },
        status_transitions: { paid_at: now }, payments: { data: [{ invoice: id, status: 'paid',
          amount_paid: 50000, currency: 'bdt', livemode: false,
          payment: { type: 'payment_intent', payment_intent: 'pi_example' } }] } },
      subscription: { id: sub, metadata, status: 'active', livemode: false, latest_invoice: id,
        items: { data: [{ current_period_end: now + 2592000, quantity: 1,
          price: { currency: 'bdt', unit_amount: 50000, recurring: { interval: 'month' } } }] } },
    };
    return completed;
  }
  const completed = records(invoice.id, 'sub_test');
  await send('checkout.session.completed', completed, 400, false);
  verified.invoice.payments.data[0].livemode = true;
  await send('checkout.session.completed', completed, 502);
  assert.equal(rows.transactions.length, 0);
  verified.invoice.payments.data[0].livemode = false;
  await send('checkout.session.completed', completed);
  await send('checkout.session.completed', completed);
  assert.equal(rows.transactions.length, 1);
  assert.equal(vendor.subscriptionExpiresAt.getTime(), (now + 2592000) * 1000);
  await send(paid, invoice);
  await send(paid, invoice);
  assert.equal(rows.transactions.length, 1);
  assert.equal(rows.transactions[0].amount, 500);
  assert.equal((await status()).confirmed, true);
  assert.equal((await call('vendor/subscription?attempt=other', 'vendor')).confirmed, false);
  await call(path, 'vendor', 'POST', {}, 409);

  const renewal = { ...invoice, id: 'in_cycle', billing_reason: 'subscription_cycle',
    lines: { data: [{ amount: 50000, period: { end: now + 5184000 } }] } };
  await send(paid, renewal);
  await send(paid, invoice);
  assert.equal(rows.transactions.length, 2);
  assert.equal(vendor.subscriptionExpiresAt.getTime(), (now + 5184000) * 1000);
  const active = () => rows.services.filter(s => s.vendorId === vendorId && s.isActive);
  while (active().length < 5) rows.services.push({ _id: new ObjectId(), vendorId, isActive: true });
  const { withActiveServiceLimit } = require('./src/utils/serviceLimit');
  const stale = { ...vendor, id: vendorId };
  assert.equal(await withActiveServiceLimit(stale, () => true), true);
  vendor.subscriptionExpiresAt = new Date(0);
  assert.equal((await status()).premium, false);
  await assert.rejects(withActiveServiceLimit(stale, () => true), { code: 'ACTIVE_SERVICE_LIMIT' });
  await require('./src/controllers/billingController').expireSubscriptions();
  assert.equal(active().length, 3);
  assert.equal(vendor.subscriptionPlan, 'free');
  await send(paid, { ...renewal, id: 'in_recovered' });
  assert.equal((await status()).premium, true);
  const subscription = { id: 'sub_test', metadata, livemode: false };
  await send('customer.subscription.updated', { ...subscription, status: 'active', cancel_at_period_end: true });
  assert.equal((await status()).premium, true);
  await send('customer.subscription.deleted', subscription);
  await send('customer.subscription.deleted', subscription);
  await send(paid, { ...renewal, id: 'in_delayed' });
  assert.equal((await status()).premium, false);
  assert.equal(rows.transactions.length, 3);
  assert.equal((await call('admin/transactions', 'admin')).transactions.length, 3);
  await call('admin/transactions', 'vendor', 'GET', null, 403);
  const oldAttempt = metadata.attempt;
  verified = undefined;
  metadata = undefined;
  const count = create.mock.callCount();
  await Promise.all([call(path, 'vendor', 'POST', {}), call(path, 'vendor', 'POST', {})]);
  assert.equal(create.mock.callCount(), count + 1);
  assert.notEqual(metadata.attempt, oldAttempt);
  const recovered = records('in_retry', 'sub_retry');
  assert.equal((await call('vendor/subscription?attempt=other', 'vendor')).confirmed, false);
  verified.metadata = { ...metadata, vendorId: 'other' };
  await call('vendor/subscription?attempt=' + metadata.attempt, 'vendor', 'GET', null, 502);
  assert.equal(rows.transactions.length, 3);
  verified.metadata = metadata;
  assert.equal((await status()).confirmed, true);
  assert.equal((await status()).confirmed, true);
  await send('checkout.session.completed', recovered);
  await send('invoice.paid', verified.invoice);
  await send(paid, verified.invoice);
  assert.equal((await call('admin/transactions', 'admin')).transactions.length, 4);
  assert.equal(vendor.stripeSubscriptionId, 'sub_retry');
  const receipt = rows.transactions.find(row => row.transactionId === 'in_retry');
  assert.equal(receipt.vendorId, vendorId);
  assert.equal(receipt.createdAt.getTime(), now * 1000);
  assert.equal(receipt.eventId, null);
  await send('customer.subscription.deleted', { ...subscription, id: 'sub_retry', metadata });
  metadata = undefined;
  await call(path, 'vendor', 'POST', {});
  await send('checkout.session.expired', { id: 'cs_test_expired', metadata, livemode: false });
  assert.equal(vendor.stripeAttempt, null);
});
