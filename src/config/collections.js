// Better Auth will own the users collection in a later stage.
const COLLECTIONS = Object.freeze({
  SERVICES: 'services',
  BOOKINGS: 'bookings',
  TRANSACTIONS: 'transactions',
});

// Indexes are intentionally idempotent. createIndexes is safe to call repeatedly.
const INDEXES = Object.freeze({
  [COLLECTIONS.SERVICES]: [
    { key: { category: 1, status: 1, isActive: 1 } },
    { key: { vendorId: 1, createdAt: -1 } },
    { key: { vendorId: 1, isActive: 1 } },
    { key: { status: 1, isActive: 1, createdAt: -1 } },
    { key: { price: 1 } },
    { key: { location: 1 } },
  ],
  [COLLECTIONS.BOOKINGS]: [
    { key: { serviceId: 1 } },
    { key: { customerId: 1, createdAt: -1 } },
    { key: { vendorId: 1, createdAt: -1 } },
    { key: { status: 1, eventDate: 1 } },
    // Prevent duplicate active booking requests (pending/accepted) for same customer+service.
    // Partial unique index: only applies when status is pending or accepted.
    {
      key: { customerId: 1, serviceId: 1 },
      unique: true,
      partialFilterExpression: { status: { $in: ['pending', 'accepted'] } },
      name: 'uniq_active_booking_per_customer_service',
    },
  ],
  [COLLECTIONS.TRANSACTIONS]: [
    { key: { bookingId: 1 } },
    { key: { status: 1, createdAt: -1 } },
    { key: { vendorId: 1, createdAt: -1 } },
    { key: { customerId: 1, createdAt: -1 } },
  ],
});

const NAMESPACE_EXISTS = 48;

async function initializeCollections(db) {
  const existing = new Set(
    (await db.listCollections({}, { nameOnly: true }).toArray()).map((item) => item.name)
  );

  for (const name of Object.values(COLLECTIONS)) {
    if (existing.has(name)) continue;
    try {
      await db.createCollection(name);
    } catch (error) {
      // Another process may have created the collection concurrently.
      if (error.code !== NAMESPACE_EXISTS) throw error;
    }
  }

  for (const [name, specs] of Object.entries(INDEXES)) {
    if (specs.length > 0) {
      await db.collection(name).createIndexes(specs);
    }
  }
}

module.exports = { COLLECTIONS, INDEXES, initializeCollections };
