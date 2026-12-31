const Stripe = require('stripe');
const { randomUUID } = require('node:crypto');
const { ObjectId } = require('mongodb');
const { allowedOrigins } = require('../config/env');
const { getDb, COLLECTIONS } = require('../config/db');
const { isPremiumVendor, MAX_FREE_ACTIVE_SERVICES } = require('../utils/domain');
const { ok } = require('../utils/http');
const AppError = require('../utils/AppError');

const amount = 50000;
const currency = 'bdt';
const plan = 'wedplan-premium-monthly';

function configured() {
  const { STRIPE_SECRET_KEY: key, STRIPE_WEBHOOK_SECRET: secret,
    STRIPE_PREMIUM_CURRENCY, STRIPE_PREMIUM_AMOUNT } = process.env;
  return /^(?:sk|rk|rkcs)_test_[a-zA-Z0-9]{16,}$/.test(key || '') &&
    /^whsec_[a-zA-Z0-9]{16,}$/.test(secret || '') &&
    (STRIPE_PREMIUM_CURRENCY ?? currency) === currency &&
    Number(STRIPE_PREMIUM_AMOUNT ?? amount) === amount;
}

function stripe() {
  if (!configured()) throw new AppError(503, 'Stripe test checkout is unavailable.', 'TEST_CHECKOUT_DISABLED');
  return new Stripe(process.env.STRIPE_SECRET_KEY);
}

async function atomic(work) {
  const db = getDb();
  const session = db.client.startSession();
  try {
    return await session.withTransaction(() => work(db, session));
  } finally {
    await session.endSession();
  }
}

function stripeErrorField(value) {
  if (typeof value !== 'string' || /_test_|_live_|whsec_/i.test(value)) return undefined;
  return /^[a-z][a-z0-9_\[\].]{0,99}$/.test(value) ? value : undefined;
}

function checkoutParams(vendorId, attempt) {
  const origin = new URL(allowedOrigins[0]).origin;
  const metadata = { vendorId, plan, attempt };
  return {
    mode: 'subscription', client_reference_id: vendorId,
    metadata, subscription_data: { metadata },
    line_items: [{ quantity: 1, price_data: {
      currency, unit_amount: amount, recurring: { interval: 'month' },
      product_data: { name: 'WedPlan Premium (test)' },
    } }],
    success_url: origin + '/payment/success?attempt=' + attempt,
    cancel_url: origin + '/payment/cancel',
  };
}

// Legacy attempts have no saved request. Never replay their key with new parameters.
async function pendingSession(sessions, vendorId, attempt) {
  for await (const item of sessions.list({ limit: 100 })) {
    if (item.metadata?.attempt !== attempt || item.status === 'expired') continue;
    if (item.livemode !== false || item.metadata.vendorId !== vendorId ||
        item.metadata.plan !== plan || item.client_reference_id !== vendorId ||
        item.mode !== 'subscription' || item.status !== 'open') {
      throw new AppError(409, 'Checkout is awaiting confirmation.', 'CHECKOUT_PENDING');
    }
    return item;
  }
}

const creating = new Map();
async function resolveCheckout(sessions, vendorId) {
  const users = getDb().collection('user');
  const filter = { _id: new ObjectId(vendorId), role: 'vendor', isBlocked: { $ne: true } };
  const user = await users.findOne(filter);
  if (!user || isPremiumVendor(user) || user.stripeSubscriptionId) {
    throw new AppError(409, 'An existing subscription must end before another checkout.', 'SUBSCRIPTION_EXISTS');
  }
  let { stripeAttempt: attempt, stripeCheckout: saved } = user;
  if (attempt && saved?.sessionId && saved.params.metadata.attempt === attempt) {
    const current = await sessions.retrieve(saved.sessionId);
    if (current.livemode !== false || current.metadata?.attempt !== attempt || current.status === 'complete') {
      throw new AppError(409, 'Checkout is awaiting confirmation.', 'CHECKOUT_PENDING');
    }
    if (current.status === 'open') return current;
    if (current.status !== 'expired') throw new AppError(409, 'Checkout pending.', 'CHECKOUT_PENDING');
  }
  // Reconcile before Stripe can prune a key after 24 hours.
  if (!attempt || saved?.sessionId || saved?.params?.metadata?.attempt !== attempt ||
      Date.now() - saved.createdAt >= 23 * 3600000) {
    if (attempt && !saved?.sessionId) {
      const existing = await pendingSession(sessions, vendorId, attempt);
      if (existing) return existing;
    }
    const previous = attempt ?? null;
    attempt = randomUUID();
    saved = { params: checkoutParams(vendorId, attempt), createdAt: Date.now() };
    const claimed = await users.updateOne({ ...filter, stripeAttempt: previous, stripeSubscriptionId: null },
      { $set: { stripeAttempt: attempt, stripeCheckout: saved } });
    if (!claimed.matchedCount) return resolveCheckout(sessions, vendorId);
  }
  if (!creating.has(attempt)) {
    const request = sessions.create(saved.params, { idempotencyKey: 'wedplan-' + attempt })
      .then(async result => {
        if (result.livemode === false && result.id) {
          await users.updateOne({ ...filter, stripeAttempt: attempt },
            { $set: { stripeCheckout: { ...saved, sessionId: result.id } } });
        }
        return result;
      })
      .finally(() => creating.delete(attempt));
    creating.set(attempt, request);
  }
  return creating.get(attempt);
}

async function checkout(req, res) {
  const client = stripe();
  const result = await resolveCheckout(client.checkout.sessions, req.auth.user.id).catch(error => {
    if (error instanceof AppError) throw error;
    // Authentication messages can echo credentials. Log only structured identifiers.
    console.error('Stripe test Checkout Session creation failed', {
      type: /^Stripe[A-Za-z]+Error$/.test(error.type) ? error.type : 'UnknownError',
      status: Number.isInteger(error.statusCode) ? error.statusCode : undefined,
      code: stripeErrorField(error.code),
      network: /^E[A-Z]{2,24}$/.test(error.detail?.code || '') ? error.detail.code : undefined,
      param: stripeErrorField(error.param),
      requestId: /^req_[a-zA-Z0-9]+$/.test(error.requestId || '') ? error.requestId : undefined,
    });
    throw new AppError(502, 'Could not open Stripe test checkout. Please retry.', 'CHECKOUT_FAILED');
  });
  if (result.livemode !== false || !result.url || new URL(result.url).origin !== 'https://checkout.stripe.com') {
    throw new AppError(502, 'Invalid test checkout response.', 'CHECKOUT_FAILED');
  }
  return ok(res, { url: result.url });
}

async function status(req, res) {
  const vendorId = req.auth.user.id;
  const db = getDb();
  const filter = { _id: new ObjectId(vendorId), role: 'vendor' };
  let user = await db.collection('user').findOne(filter);
  if (configured() && user.stripeAttempt && req.query.attempt === user.stripeAttempt &&
      !user.stripeSubscriptionId && !isPremiumVendor(user)) {
    await reconcile(stripe(), user);
    user = await db.collection('user').findOne(filter);
  }
  const premium = isPremiumVendor(user);
  return ok(res, {
    premium, expiresAt: premium ? user.subscriptionExpiresAt : null,
    confirmed: premium && !!user.stripeAttempt && user.stripeAttempt === req.query.attempt,
    available: configured(), subscriptionOpen: !!user.stripeSubscriptionId,
    active: await db.collection(COLLECTIONS.SERVICES).countDocuments({ vendorId, isActive: true }),
  });
}

// Keep the oldest three active listings. Never delete listings or change booking references.
async function downgrade(db, session, user, ended) {
  const changes = { subscriptionPlan: 'free' };
  if (ended) Object.assign(changes, { stripeAttempt: null, stripeCheckout: null, stripeSubscriptionId: null, subscriptionExpiresAt: null });
  await db.collection('user').updateOne({ _id: user._id }, { $set: changes }, { session });
  const services = db.collection(COLLECTIONS.SERVICES);
  const active = await services.find({ vendorId: String(user._id), isActive: true },
    { session, projection: { _id: 1 } }).sort({ createdAt: 1, _id: 1 }).skip(MAX_FREE_ACTIVE_SERVICES).toArray();
  if (active.length) await services.updateMany({ _id: { $in: active.map(s => s._id) } },
    { $set: { isActive: false, updatedAt: new Date() } }, { session });
}

async function expireSubscriptions() {
  const users = getDb().collection('user');
  const due = await users.find({ role: 'vendor', subscriptionPlan: 'premium',
    $or: [{ subscriptionExpiresAt: { $lte: new Date() } }, { subscriptionExpiresAt: null }] },
    { projection: { _id: 1 } }).toArray();
  for (const { _id } of due) {
    await atomic(async (db, session) => {
      const user = await users.findOne({ _id, role: 'vendor', subscriptionPlan: 'premium' }, { session });
      if (user && !isPremiumVendor(user)) await downgrade(db, session, user, false);
    });
  }
}

const stripeId = value => typeof value === 'string' ? value : value?.id;

function hasStripePayment(invoice) {
  return invoice.payments?.data?.some(p => p.livemode === false && p.status === 'paid' &&
    p.amount_paid === amount && p.currency === currency && stripeId(p.invoice) === invoice.id &&
    ((p.payment?.type === 'payment_intent' && stripeId(p.payment.payment_intent)?.startsWith('pi_')) ||
     (p.payment?.type === 'charge' && stripeId(p.payment.charge)?.startsWith('ch_'))));
}

async function reconcile(client, user, completed, eventId) {
  const vendorId = String(user._id);
  const attempt = user.stripeAttempt;
  const matches = meta => meta?.vendorId === vendorId && meta.plan === plan && meta.attempt === attempt;
  const saved = user.stripeCheckout;
  try {
    if (saved?.params && !matches(saved.params.metadata)) throw new Error('Saved metadata mismatch');
    let id = saved?.sessionId || completed?.id;
    const sessions = client.checkout.sessions;
    if (!id) {
      // Older checkouts persisted only the attempt. Never accept a session ID from the browser.
      for await (const item of sessions.list({ status: 'complete', limit: 100 })) {
        if (matches(item.metadata)) { id = item.id; break; }
      }
      if (!id) return;
    }
    if (!id.startsWith('cs_test_') || (completed && completed.id !== id)) throw new Error('Session mismatch');
    const checkout = await sessions.retrieve(id, { expand: ['invoice.payments', 'subscription'] });
    if (checkout.id !== id || checkout.livemode !== false || !matches(checkout.metadata)) {
      throw new Error('Invalid session');
    }
    if (checkout.status !== 'complete' || checkout.payment_status !== 'paid') {
      if (completed) throw new Error('Payment not yet available');
      return;
    }
    const { invoice, subscription } = checkout;
    const item = subscription?.items?.data?.[0];
    const details = invoice?.parent?.subscription_details;
    const line = invoice?.lines?.data?.[0];
    const paidAt = invoice?.status_transitions?.paid_at;
    // Subscription Checkout can have a null payment_intent. The paid invoice is the receipt.
    if (checkout.mode !== 'subscription' || checkout.client_reference_id !== vendorId ||
        checkout.amount_total !== amount || checkout.currency !== currency ||
        subscription?.livemode !== false || !subscription.id?.startsWith('sub_') ||
        subscription.status !== 'active' || !matches(subscription.metadata) ||
        subscription.items?.data?.length !== 1 || item.price?.recurring?.interval !== 'month' ||
        item.price.unit_amount !== amount || item.price.currency !== currency || item.quantity !== 1 ||
        invoice?.livemode !== false || !invoice.id?.startsWith('in_') ||
        stripeId(subscription.latest_invoice) !== invoice.id ||
        stripeId(details?.subscription) !== subscription.id || !matches(details.metadata) ||
        invoice.billing_reason !== 'subscription_create' || invoice.status !== 'paid' ||
        invoice.amount_paid !== amount || invoice.currency !== currency || !Number.isSafeInteger(paidAt) ||
        !hasStripePayment(invoice) ||
        invoice.lines?.data?.length !== 1 || line.amount !== amount ||
        !Number.isSafeInteger(item.current_period_end) || line.period?.end !== item.current_period_end ||
        (completed && (stripeId(completed.invoice) !== invoice.id ||
          stripeId(completed.subscription) !== subscription.id))) {
      throw new Error('Invalid paid subscription');
    }
    await applyBilling('invoice.paid', invoice, eventId, paidAt, id);
  } catch (error) {
    console.error('Stripe test checkout verification failed', {
      reason: ['Saved metadata mismatch', 'Session mismatch', 'Invalid session',
        'Payment not yet available', 'Invalid paid subscription'].includes(error.message)
        ? error.message : 'Provider or database failure',
      code: stripeErrorField(error.code), status: error.statusCode,
      network: stripeErrorField(error.detail?.code?.toLowerCase()),
    });
    throw new AppError(502, 'Could not verify Stripe test checkout.', 'CHECKOUT_VERIFICATION_FAILED');
  }
}

async function applyBilling(type, obj, eventId, created, sessionId) {
  const paid = type === 'invoice.payment_succeeded' || type === 'invoice.paid';
  // invoice.paid can also mean marked paid out of band.
  if (type === 'invoice.paid' && !hasStripePayment(obj)) {
    console.warn('Stripe invoice.paid lacks verified payment details. Waiting for payment_succeeded or checkout verification.');
    return;
  }
  const expired = type === 'checkout.session.expired';
  const ended = type === 'customer.subscription.deleted' ||
    (type === 'customer.subscription.updated' && ['canceled', 'incomplete_expired'].includes(obj.status));
  if (!paid && !expired && !ended) return;
  const details = obj.parent?.subscription_details;
  const metadata = paid ? details?.metadata : obj.metadata;
  if (metadata?.plan !== plan || typeof metadata.attempt !== 'string' || !metadata.attempt ||
      typeof metadata.vendorId !== 'string' || !ObjectId.isValid(metadata.vendorId)) {
    if (paid) console.warn('Stripe invoice ignored because subscription metadata was missing or unrelated');
    return;
  }
  const { vendorId, attempt } = metadata;
  const sub = paid ? stripeId(details.subscription) : obj.id;
  if (!expired && (typeof sub !== 'string' || !sub.startsWith('sub_'))) {
    console.warn('Stripe billing event missing a valid subscription reference');
    return;
  }
  const line = obj.lines?.data?.[0];
  if (paid && (obj.status !== 'paid' || obj.amount_paid !== amount || obj.currency !== currency ||
      !['subscription_create', 'subscription_cycle'].includes(obj.billing_reason) ||
      obj.lines?.data?.length !== 1 || line.amount !== amount ||
      !Number.isSafeInteger(line.period?.end) || !Number.isFinite(new Date(line.period.end * 1000).getTime()) ||
      !obj.id?.startsWith('in_'))) {
    console.warn('Stripe invoice failed paid monthly plan validation');
    return;
  }

  await atomic(async (db, session) => {
    const users = db.collection('user');
    const filter = { _id: new ObjectId(vendorId), role: 'vendor', stripeAttempt: attempt };
    // Serialize competing invoices, expiry and publication against the same vendor.
    const user = await users.findOneAndUpdate(filter, { $inc: { serviceRevision: 1 } },
      { session, returnDocument: 'after' });
    if (!user) {
      console.warn('Stripe billing ignored because no vendor matched the checkout attempt');
      return;
    }
    if (sessionId && user.stripeCheckout?.sessionId && user.stripeCheckout.sessionId !== sessionId) return;
    if (expired) {
      if (!user.stripeSubscriptionId) await users.updateOne(filter, { $set: { stripeAttempt: null, stripeCheckout: null } }, { session });
      return;
    }
    if (user.stripeSubscriptionId && user.stripeSubscriptionId !== sub) return;
    if (ended) return downgrade(db, session, user, true);

    // One immutable receipt per invoice, even if Stripe delivers multiple event IDs.
    const transactions = db.collection(COLLECTIONS.TRANSACTIONS);
    const _id = 'stripe-test:' + obj.id;
    if (await transactions.findOne({ _id }, { session })) return;
    const expiresAt = new Date(line.period.end * 1000);
    await transactions.insertOne({
      _id, transactionId: obj.id, eventId: eventId ?? null, subscriptionId: sub, vendorId,
      provider: 'Stripe test', plan, amount: amount / 100, currency: 'BDT', status: 'paid',
      createdAt: new Date(created * 1000), updatedAt: new Date(),
    }, { session });
    if (expiresAt <= new Date() || expiresAt <= user.subscriptionExpiresAt) return;
    await users.updateOne(filter, { $set: {
      stripeSubscriptionId: sub, subscriptionPlan: 'premium', subscriptionExpiresAt: expiresAt,
    } }, { session });
  });
}

async function webhook(req, res) {
  const client = stripe();
  let event;
  try {
    event = client.webhooks.constructEvent(req.body, req.headers['stripe-signature'], process.env.STRIPE_WEBHOOK_SECRET);
  } catch {
    throw new AppError(400, 'Invalid Stripe signature.', 'INVALID_SIGNATURE');
  }
  if (event.livemode !== false || event.data?.object?.livemode !== false) {
    throw new AppError(400, 'Only test events are accepted.', 'TEST_ONLY');
  }
  const obj = event.data.object;
  if (['checkout.session.completed', 'checkout.session.async_payment_succeeded'].includes(event.type) &&
      obj.payment_status === 'paid' && obj.metadata?.plan === plan) {
    const { vendorId, attempt } = obj.metadata;
    if (!ObjectId.isValid(vendorId) || typeof attempt !== 'string' || !attempt) {
      throw new AppError(400, 'Invalid checkout metadata.', 'INVALID_CHECKOUT');
    }
    const user = await getDb().collection('user').findOne({
      _id: new ObjectId(vendorId), role: 'vendor', stripeAttempt: attempt,
    });
    if (!user) console.warn('Stripe checkout ignored because no vendor matched the attempt');
    else if (!user.stripeSubscriptionId) await reconcile(client, user, obj, event.id);
  } else {
    await applyBilling(event.type, obj, event.id, event.created);
  }
  return ok(res, { received: true });
}

module.exports = { checkout, status, webhook, expireSubscriptions };
