const { ObjectId } = require('mongodb');
const { getCollection, COLLECTIONS } = require('../config/db');
const AppError = require('../utils/AppError');
const { ok, assertObjectBody, parsePositiveInt, escapeRegex } = require('../utils/http');
const { toObjectId } = require('../utils/mongo');
const { shapeService, shapeBooking } = require('./serviceController');
const { withActiveServiceLimit } = require('../utils/serviceLimit');
const { isPremiumVendor, ensureCategory, parseBoolean, requireString } = require('../utils/domain');

async function getAdminOverview(req, res) {
  const usersCol = getCollection('user');
  const servicesCol = getCollection(COLLECTIONS.SERVICES);
  const bookingsCol = getCollection(COLLECTIONS.BOOKINGS);
  const txCol = getCollection(COLLECTIONS.TRANSACTIONS);

  const [userAgg, serviceAgg, bookingAgg, txCount, pendingServices, recentBookings] = await Promise.all([
    usersCol.aggregate([{ $group: { _id: { $ifNull: ['$role', 'customer'] }, count: { $sum: 1 } } }]).toArray(),
    servicesCol.aggregate([{ $group: { _id: '$status', count: { $sum: 1 } } }]).toArray(),
    bookingsCol.aggregate([{ $group: { _id: '$status', count: { $sum: 1 } } }]).toArray(),
    txCol.countDocuments({}),
    servicesCol.countDocuments({ status: 'pending' }),
    bookingsCol.find({}).sort({ createdAt: -1 }).limit(5).toArray(),
  ]);

  const roleCounts = { customer: 0, vendor: 0, admin: 0, total: 0 };
  for (const r of userAgg) { if (r._id) roleCounts[r._id] = r.count; roleCounts.total += r.count; }
  const serviceCounts = { pending: 0, approved: 0, rejected: 0, total: 0 };
  for (const r of serviceAgg) { if (r._id) serviceCounts[r._id] = r.count; serviceCounts.total += r.count; }
  const bookingCounts = { pending: 0, accepted: 0, rejected: 0, cancelled: 0, total: 0 };
  for (const r of bookingAgg) { if (r._id) bookingCounts[r._id] = r.count; bookingCounts.total += r.count; }

  return ok(res, {
    users: roleCounts,
    services: { ...serviceCounts, pendingApproval: pendingServices },
    bookings: bookingCounts,
    transactions: { total: txCount },
    recentBookings: recentBookings.map(shapeBooking),
  });
}

async function listUsers(req, res) {
  const usersCol = getCollection('user');
  const { role, status, q, search, page = 1, limit = 20 } = req.query || {};
  const filter = {};
  if (role && ['customer', 'vendor', 'admin'].includes(String(role).toLowerCase())) {
    filter.role = String(role).toLowerCase();
  }
  if (status === 'blocked') filter.isBlocked = true;
  if (status === 'active') filter.isBlocked = { $ne: true };
  const term = String(search || q || '').trim();
  if (term) {
    const rx = new RegExp(escapeRegex(term), 'i');
    filter.$or = [{ name: rx }, { email: rx }, { businessName: rx }];
  }
  const pageNum = parsePositiveInt(page, 1, { min: 1, max: 100000 });
  const limitNum = parsePositiveInt(limit, 20, { min: 1, max: 100 });
  const skip = (pageNum - 1) * limitNum;

  const [items, total] = await Promise.all([
    usersCol
      .find(filter, { projection: { name: 1, email: 1, role: 1, isBlocked: 1, businessName: 1, subscriptionPlan: 1, subscriptionExpiresAt: 1, roleSelected: 1, createdAt: 1 } })
      .sort({ createdAt: -1 })
      .skip(skip)
      .limit(limitNum)
      .toArray(),
    usersCol.countDocuments(filter),
  ]);

  return ok(res, {
    users: items.map((u) => ({
      id: String(u._id),
      name: u.name || '',
      email: u.email || '',
      role: u.role || 'customer',
      isBlocked: Boolean(u.isBlocked),
      businessName: u.businessName || '',
      subscriptionPlan: isPremiumVendor(u) ? 'premium' : 'free',
      subscriptionExpiresAt: u.subscriptionExpiresAt || null,
      roleSelected: Boolean(u.roleSelected),
      createdAt: u.createdAt || null,
    })),
    pagination: { total, page: pageNum, limit: limitNum, totalPages: Math.max(1, Math.ceil(total / limitNum)) },
  });
}

async function updateUserStatus(req, res) {
  const body = assertObjectBody(req.body);
  const id = toObjectId(req.params.id, 'user id');
  const usersCol = getCollection('user');
  const user = await usersCol.findOne({ _id: id });
  if (!user) throw new AppError(404, 'User not found.', 'NOT_FOUND');

  if (String(user._id) === String(req.auth.user.id)) {
    throw new AppError(400, 'You cannot change your own account status.', 'INVALID_ACTION');
  }
  if (body.status !== undefined && body.isBlocked !== undefined) {
    throw new AppError(400, 'Supply one account status field.', 'VALIDATION_ERROR');
  }
  const updates = {};
  if (body.isBlocked !== undefined) {
    if (typeof body.isBlocked !== 'boolean') throw new AppError(400, 'isBlocked must be a boolean.', 'VALIDATION_ERROR');
    updates.isBlocked = body.isBlocked;
  }
  if (body.status !== undefined) {
    const s = requireString(body.status, 'status').toLowerCase();
    if (s === 'blocked') updates.isBlocked = true;
    else if (s === 'active' || s === 'unblocked') updates.isBlocked = false;
    else throw new AppError(400, "status must be 'active' or 'blocked'.", 'VALIDATION_ERROR');
  }
  if (Object.keys(updates).length === 0) {
    throw new AppError(400, 'Provide isBlocked (boolean) or status (active/blocked).', 'VALIDATION_ERROR');
  }
  updates.updatedAt = new Date();

  const filter = { _id: id };
  if (updates.isBlocked) filter.role = { $ne: 'admin' };
  const result = await usersCol.findOneAndUpdate(filter, { $set: updates }, { returnDocument: 'after' });
  if (!result) throw new AppError(409, 'Account cannot be blocked or has changed.', 'INVALID_ACTION');
  return ok(res, {
    user: {
      id: String(result._id),
      name: result.name || '',
      email: result.email || '',
      role: result.role || 'customer',
      isBlocked: Boolean(result.isBlocked),
      businessName: result.businessName || '',
      subscriptionPlan: isPremiumVendor(result) ? 'premium' : 'free',
    },
  });
}

async function listAdminServices(req, res) {
  const servicesCol = getCollection(COLLECTIONS.SERVICES);
  const { status, category, q, search, vendorId, isActive, page = 1, limit = 20 } = req.query || {};
  const filter = {};
  if (status && ['pending', 'approved', 'rejected'].includes(String(status).toLowerCase())) {
    filter.status = String(status).toLowerCase();
  }
  if (category) filter.category = ensureCategory(category);
  if (isActive === 'true') filter.isActive = true;
  if (isActive === 'false') filter.isActive = false;
  if (vendorId && ObjectId.isValid(String(vendorId))) filter.vendorId = String(vendorId);
  const term = String(search || q || '').trim();
  if (term) {
    const rx = new RegExp(escapeRegex(term), 'i');
    filter.$or = [{ name: rx }, { location: rx }, { category: rx }, { description: rx }];
  }

  const pageNum = parsePositiveInt(page, 1, { min: 1, max: 100000 });
  const limitNum = parsePositiveInt(limit, 20, { min: 1, max: 100 });
  const skip = (pageNum - 1) * limitNum;

  const [items, total] = await Promise.all([
    servicesCol.find(filter).sort({ createdAt: -1 }).skip(skip).limit(limitNum).toArray(),
    servicesCol.countDocuments(filter),
  ]);

  const vendorIds = [...new Set(items.map((s) => String(s.vendorId)).filter((id) => ObjectId.isValid(id)))].map((id) => new ObjectId(id));
  let vendorMap = new Map();
  if (vendorIds.length) {
    const vendors = await getCollection('user').find({ _id: { $in: vendorIds } }, { projection: { name: 1, email: 1, businessName: 1, subscriptionPlan: 1, subscriptionExpiresAt: 1 } }).toArray();
    vendorMap = new Map(vendors.map((v) => [String(v._id), v]));
  }

  return ok(res, {
    services: items.map((doc) => {
      const s = shapeService(doc);
      const v = vendorMap.get(String(doc.vendorId));
      return {
        ...s,
        vendor: v ? { id: String(v._id), name: v.name || '', email: v.email || '', businessName: v.businessName || '', subscriptionPlan: isPremiumVendor(v) ? 'premium' : 'free' } : null,
      };
    }),
    pagination: { total, page: pageNum, limit: limitNum, totalPages: Math.max(1, Math.ceil(total / limitNum)) },
  });
}

async function updateAdminServiceStatus(req, res) {
  const body = assertObjectBody(req.body);
  const id = toObjectId(req.params.id, 'service id');
  const status = requireString(body.status, 'status').toLowerCase().trim();
  if (!['approved', 'rejected', 'pending'].includes(status)) {
    throw new AppError(400, "status must be 'pending', 'approved', or 'rejected'.", 'VALIDATION_ERROR');
  }
  const servicesCol = getCollection(COLLECTIONS.SERVICES);
  const existing = await servicesCol.findOne({ _id: id });
  if (!existing) throw new AppError(404, 'Service not found.', 'NOT_FOUND');

  const active = body.isActive === undefined
    ? status === 'approved' && existing.isActive
    : parseBoolean(body.isActive, 'isActive');
  if (active && status !== 'approved') {
    throw new AppError(400, 'Only approved services can be active.', 'INVALID_STATE');
  }
  const filter = { _id: id, vendorId: existing.vendorId, status: existing.status, isActive: existing.isActive };
  const save = session => servicesCol.findOneAndUpdate(filter,
    { $set: { status, isActive: active, updatedAt: new Date() } },
    { session, returnDocument: 'after' });
  let result;
  if (active && !existing.isActive) {
    const owner = await getCollection('user').findOne({
      _id: toObjectId(existing.vendorId, 'vendor id'), role: 'vendor', isBlocked: { $ne: true }
    });
    if (!owner) throw new AppError(409, 'Vendor unavailable.', 'INVALID_STATE');
    result = await withActiveServiceLimit({ ...owner, id: existing.vendorId }, save);
  } else {
    result = await save();
  }
  if (!result) throw new AppError(409, 'Service changed. Refresh and retry.', 'INVALID_STATE');
  return ok(res, { service: shapeService(result) });
}

async function deleteAdminService(req, res) {
  const id = toObjectId(req.params.id, 'service id');
  const servicesCol = getCollection(COLLECTIONS.SERVICES);
  const existing = await servicesCol.findOne({ _id: id });
  if (!existing) throw new AppError(404, 'Service not found.', 'NOT_FOUND');
  await servicesCol.deleteOne({ _id: id });
  return ok(res, { deleted: true, id: String(id) });
}

async function listAdminTransactions(req, res) {
  const txCol = getCollection(COLLECTIONS.TRANSACTIONS);
  const { page = 1, limit = 20, status, q, search } = req.query || {};
  const filter = {};
  if (status) filter.status = String(status).toLowerCase().trim();
  const term = String(search || q || '').trim();
  if (term) {
    const rx = new RegExp(escapeRegex(term), 'i');
    filter.$or = [{ provider: rx }, { transactionId: rx }, { bookingId: rx }, { customerId: rx }, { vendorId: rx }];
  }
  const pageNum = parsePositiveInt(page, 1, { min: 1, max: 100000 });
  const limitNum = parsePositiveInt(limit, 20, { min: 1, max: 100 });
  const skip = (pageNum - 1) * limitNum;
  const [items, total] = await Promise.all([
    txCol.find(filter, { projection: {
      transactionId: 1, provider: 1, bookingId: 1, vendorId: 1, customerId: 1, plan: 1,
      amount: 1, currency: 1, status: 1, createdAt: 1, updatedAt: 1
    } }).sort({ createdAt: -1 }).skip(skip).limit(limitNum).toArray(),
    txCol.countDocuments(filter),
  ]);
  const vendorIds = [...new Set(items.map(t => t.vendorId).filter(Boolean))];
  const vendors = vendorIds.length ? await getCollection('user').find(
    { _id: { $in: vendorIds.map(id => new ObjectId(id)) } },
    { projection: { name: 1, email: 1, businessName: 1 } }
  ).toArray() : [];
  const vendorMap = new Map(vendors.map(v => [String(v._id), v]));
  return ok(res, {
    transactions: items.map((t) => {
      const { _id, ...rest } = t;
      const vendor = vendorMap.get(String(t.vendorId));
      return { id: String(_id), ...rest, vendor: vendor ? {
        id: String(vendor._id), name: vendor.businessName || vendor.name || '', email: vendor.email || '',
      } : null };
    }),
    pagination: { total, page: pageNum, limit: limitNum, totalPages: Math.max(1, Math.ceil(total / limitNum)) },
  });
}

module.exports = {
  getAdminOverview,
  listUsers,
  updateUserStatus,
  listAdminServices,
  updateAdminServiceStatus,
  deleteAdminService,
  listAdminTransactions,
};
