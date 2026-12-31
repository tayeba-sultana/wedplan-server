const { ObjectId } = require('mongodb');
const { getCollection, COLLECTIONS } = require('../config/db');
const AppError = require('../utils/AppError');
const { ok, assertObjectBody } = require('../utils/http');
const { toObjectId } = require('../utils/mongo');
const { parseEventDate, requireString, optionalString, ACTIVE_BOOKING_STATUSES } = require('../utils/domain');
const { shapeBooking } = require('./serviceController');

async function attachServiceAndParties(bookings) {
  if (!bookings.length) return bookings;
  const serviceIds = [...new Set(bookings.map((b) => String(b.serviceId)).filter((id) => ObjectId.isValid(id)))].map((id) => new ObjectId(id));
  const userIds = [...new Set(bookings.flatMap((b) => [b.customerId, b.vendorId]).filter((id) => ObjectId.isValid(String(id))))].map((id) => new ObjectId(id));
  const servicesCol = getCollection(COLLECTIONS.SERVICES);
  const usersCol = getCollection('user');
  const [services, users] = await Promise.all([
    serviceIds.length ? servicesCol.find({ _id: { $in: serviceIds } }, { projection: { name: 1, category: 1, price: 1, currency: 1, images: 1, location: 1, vendorId: 1 } }).toArray() : [],
    userIds.length ? usersCol.find({ _id: { $in: userIds } }, { projection: { name: 1, email: 1, businessName: 1 } }).toArray() : [],
  ]);
  const serviceMap = new Map(services.map((s) => [String(s._id), s]));
  const userMap = new Map(users.map((u) => [String(u._id), u]));
  return bookings.map((b) => {
    const s = serviceMap.get(String(b.serviceId));
    const c = userMap.get(String(b.customerId));
    const v = userMap.get(String(b.vendorId));
    return {
      ...b,
      service: s ? { id: String(s._id), name: s.name, category: s.category, price: s.price, currency: s.currency, location: s.location, image: Array.isArray(s.images) ? s.images[0] || null : null } : null,
      customer: c ? { id: String(c._id), name: c.name || '', email: c.email || '' } : null,
      vendor: v ? { id: String(v._id), name: v.name || '', businessName: v.businessName || '' } : null,
    };
  });
}

async function getCustomerOverview(req, res) {
  const customerId = req.auth.user.id;
  const bookingsCol = getCollection(COLLECTIONS.BOOKINGS);
  const agg = await bookingsCol.aggregate([
    { $match: { customerId } },
    { $group: { _id: '$status', count: { $sum: 1 } } },
  ]).toArray();
  const counts = { pending: 0, accepted: 0, rejected: 0, cancelled: 0, total: 0 };
  for (const row of agg) { counts[row._id] = row.count; counts.total += row.count; }
  const recent = await bookingsCol.find({ customerId }).sort({ createdAt: -1 }).limit(5).toArray();
  const enriched = await attachServiceAndParties(recent.map(shapeBooking));
  return ok(res, { bookings: counts, recentBookings: enriched });
}

async function listCustomerBookings(req, res) {
  const customerId = req.auth.user.id;
  const bookingsCol = getCollection(COLLECTIONS.BOOKINGS);
  const docs = await bookingsCol.find({ customerId }).sort({ createdAt: -1 }).toArray();
  const enriched = await attachServiceAndParties(docs.map(shapeBooking));
  return ok(res, { bookings: enriched });
}

async function createCustomerBooking(req, res) {
  const body = assertObjectBody(req.body);
  const serviceId = toObjectId(body.serviceId, 'serviceId');
  const eventDate = parseEventDate(body.eventDate);
  const eventLocation = requireString(body.eventLocation, 'eventLocation', { min: 2, max: 300 });
  const message = optionalString(body.message, 'message', { max: 2000 }) || '';
  const servicesCol = getCollection(COLLECTIONS.SERVICES);
  const bookingsCol = getCollection(COLLECTIONS.BOOKINGS);
  const service = await servicesCol.findOne({ _id: serviceId });
  if (!service) throw new AppError(404, 'Service not found.', 'NOT_FOUND');
  if (!(service.status === 'approved' && service.isActive === true)) {
    throw new AppError(400, 'This service is not available for booking.', 'SERVICE_UNAVAILABLE');
  }
  const customerId = req.auth.user.id;
  const vendorId = String(service.vendorId);
  if (customerId === vendorId) {
    throw new AppError(400, 'You cannot book your own service.', 'OWN_SERVICE_BOOKING');
  }
  const existingActive = await bookingsCol.findOne({
    customerId,
    serviceId: String(serviceId),
    eventDate,
    status: { $in: ACTIVE_BOOKING_STATUSES },
  });
  if (existingActive) {
    throw new AppError(409, 'You already have an active booking request for this service.', 'DUPLICATE_BOOKING');
  }
  const now = new Date();
  const doc = { serviceId: String(serviceId), customerId, vendorId, eventDate, eventLocation, message, status: 'pending', createdAt: now, updatedAt: now };
  try {
    const result = await bookingsCol.insertOne(doc);
    const created = await bookingsCol.findOne({ _id: result.insertedId });
    const [enriched] = await attachServiceAndParties([shapeBooking(created)]);
    return ok(res, { booking: enriched }, 201);
  } catch (err) {
    if (err && err.code === 11000) {
      throw new AppError(409, 'You already have an active booking request for this service.', 'DUPLICATE_BOOKING');
    }
    throw err;
  }
}

async function cancelCustomerBooking(req, res) {
  const bookingId = toObjectId(req.params.id, 'booking id');
  const customerId = req.auth.user.id;
  const bookingsCol = getCollection(COLLECTIONS.BOOKINGS);
  const result = await bookingsCol.findOneAndUpdate(
    { _id: bookingId, customerId, status: 'pending' },
    { $set: { status: 'cancelled', updatedAt: new Date() } },
    { returnDocument: 'after' }
  );
  if (result) {
    const [enriched] = await attachServiceAndParties([shapeBooking(result)]);
    return ok(res, { booking: enriched });
  }
  const existing = await bookingsCol.findOne({ _id: bookingId });
  if (!existing) throw new AppError(404, 'Booking not found.', 'NOT_FOUND');
  if (String(existing.customerId) !== String(customerId)) {
    throw new AppError(403, 'You do not have access to this booking.', 'FORBIDDEN');
  }
  throw new AppError(409, `Only pending bookings can be cancelled. Current status: ${existing.status}.`, 'INVALID_STATE');
}

async function listVendorBookings(req, res) {
  const vendorId = req.auth.user.id;
  const bookingsCol = getCollection(COLLECTIONS.BOOKINGS);
  const docs = await bookingsCol.find({ vendorId }).sort({ createdAt: -1 }).toArray();
  const enriched = await attachServiceAndParties(docs.map(shapeBooking));
  return ok(res, { bookings: enriched });
}

async function updateVendorBookingStatus(req, res) {
  const body = assertObjectBody(req.body);
  const bookingId = toObjectId(req.params.id, 'booking id');
  const vendorId = req.auth.user.id;
  const status = requireString(body.status, 'status').trim().toLowerCase();
  if (!['accepted', 'rejected'].includes(status)) {
    throw new AppError(400, "Status must be 'accepted' or 'rejected'.", 'VALIDATION_ERROR');
  }
  const bookingsCol = getCollection(COLLECTIONS.BOOKINGS);
  const result = await bookingsCol.findOneAndUpdate(
    { _id: bookingId, vendorId, status: 'pending' },
    { $set: { status, updatedAt: new Date() } },
    { returnDocument: 'after' }
  );
  if (result) {
    const [enriched] = await attachServiceAndParties([shapeBooking(result)]);
    return ok(res, { booking: enriched });
  }
  const existing = await bookingsCol.findOne({ _id: bookingId });
  if (!existing) throw new AppError(404, 'Booking not found.', 'NOT_FOUND');
  if (String(existing.vendorId) !== String(vendorId)) {
    throw new AppError(403, 'You do not have access to this booking.', 'FORBIDDEN');
  }
  throw new AppError(409, `Only pending bookings can be ${status}. Current status: ${existing.status}.`, 'INVALID_STATE');
}

module.exports = {
  getCustomerOverview,
  listCustomerBookings,
  createCustomerBooking,
  cancelCustomerBooking,
  listVendorBookings,
  updateVendorBookingStatus,
  attachServiceAndParties,
};
