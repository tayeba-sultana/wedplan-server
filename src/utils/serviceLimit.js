const AppError = require('./AppError');
const { ObjectId } = require('mongodb');
const { getDb, getCollection, COLLECTIONS } = require('../config/db');
const { MAX_FREE_ACTIVE_SERVICES, activeServiceLimitError, isPremiumVendor } = require('./domain');

/**
 * Enforce: free vendors may have at most MAX_FREE_ACTIVE_SERVICES active services.
 * Premium vendors are unlimited.
 *
 * This runs the critical section inside a MongoDB transaction when supported
 * (replica set / Atlas). If transactions are not supported (standalone server),
 * it falls back to an advisory lock document to serialize limit checks per vendor.
 *
 * The `action` callback receives a session (or undefined) and must perform the
 * write using that session.
 */
async function withActiveServiceLimit(user, action) {
  const vendorId = user.id;
  const db = getDb();

  // Try transaction path first.
  const session = db.client && typeof db.client.startSession === 'function' ? db.client.startSession() : null;
  if (session) {
    try {
      let result;
      await session.withTransaction(async () => {
        // Force concurrent activations to conflict even when updating different services.
        const lock = await db.collection('user').updateOne(
          { _id: new ObjectId(vendorId), role: 'vendor' },
          { $inc: { serviceRevision: 1 } }, { session }
        );
        if (!lock.matchedCount) throw new AppError(409, 'Vendor unavailable.', 'INVALID_STATE');
        await assertUnderLimit(db, vendorId, session);
        result = await action(session);
      });
      return result;
    } catch (err) {
      // If transactions aren't supported, fall back to advisory lock.
      if (!isTransactionUnsupported(err)) throw err;
    } finally {
      await session.endSession().catch(() => {});
    }
  }

  // Fallback: advisory lock per vendor (works on standalone Mongo).
  return withAdvisoryLock(db, vendorId, async () => {
    await assertUnderLimit(db, vendorId, undefined);
    return action(undefined);
  });
}

async function assertUnderLimit(db, vendorId, session) {
  // Read entitlement under the same lock as publication, even for a previously Premium session.
  const owner = await db.collection('user').findOne(
    { _id: new ObjectId(vendorId), role: 'vendor', isBlocked: { $ne: true } },
    { session, projection: { subscriptionPlan: 1, subscriptionExpiresAt: 1 } }
  );
  if (!owner) throw new AppError(409, 'Vendor unavailable.', 'INVALID_STATE');
  if (isPremiumVendor(owner)) return;
  const services = db.collection(COLLECTIONS.SERVICES);
  const count = await services.countDocuments(
    { vendorId, isActive: true },
    session ? { session } : undefined
  );
  if (count >= MAX_FREE_ACTIVE_SERVICES) {
    throw activeServiceLimitError();
  }
}

function isTransactionUnsupported(err) {
  if (!err) return false;
  const msg = String(err.message || '');
  return (
    err.code === 20 || // IllegalOperation (no replica set)
    err.codeName === 'IllegalOperation' ||
    /Transaction numbers are only allowed/i.test(msg) ||
    /replica set/i.test(msg) && /not supported/i.test(msg)
  );
}

async function withAdvisoryLock(db, vendorId, fn) {
  const locks = db.collection('vendor_service_locks');
  // Ensure unique index on vendorId for the lock collection.
  await locks.createIndex({ vendorId: 1 }, { unique: true });

  const owner = new ObjectId().toString();
  const now = new Date();
  const staleBefore = new Date(Date.now() - 30_000); // 30s stale lock

  // Acquire: upsert if not held or stale.
  const acquired = await locks.findOneAndUpdate(
    {
      vendorId,
      $or: [{ locked: { $ne: true } }, { lockedAt: { $lt: staleBefore } }, { lockedAt: { $exists: false } }],
    },
    { $set: { vendorId, locked: true, owner, lockedAt: now } },
    { upsert: true, returnDocument: 'after' }
  ).catch(error => {
    if (error.code !== 11000) throw error;
    return spinForLock(locks, vendorId, owner, staleBefore);
  });

  const lockDoc = acquired;
  if (lockDoc?.owner !== owner) throw new AppError(503, 'Please retry activation.', 'LOCK_BUSY');

  try {
    return await fn();
  } finally {
    await locks.updateOne({ vendorId, owner }, { $set: { locked: false }, $unset: { owner: '', lockedAt: '' } }).catch(() => {});
  }
}

async function spinForLock(locks, vendorId, owner, staleBefore) {
  const deadline = Date.now() + 5000;
  while (Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, 100));
    const staleCutoff = new Date(Date.now() - 30_000);
    const got = await locks.findOneAndUpdate(
      {
        vendorId,
        $or: [{ locked: { $ne: true } }, { lockedAt: { $lt: staleCutoff } }],
      },
      { $set: { locked: true, owner, lockedAt: new Date() } },
      { returnDocument: 'after' }
    );
    if (got) return got;
  }
  return null;
}

// Convenience: count active services for a vendor (no session).
async function countActiveServices(vendorId) {
  return getCollection(COLLECTIONS.SERVICES).countDocuments({ vendorId, isActive: true });
}

module.exports = { withActiveServiceLimit, countActiveServices };
