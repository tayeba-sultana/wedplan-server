const { ObjectId } = require('mongodb');
const { getCollection, COLLECTIONS } = require('../config/db');
const AppError = require('../utils/AppError');
const { ok, parsePositiveInt, escapeRegex, assertObjectBody } = require('../utils/http');
const { toObjectId } = require('../utils/mongo');
const {
  SERVICE_CATEGORIES,
  ensureCategory,
  parsePrice,
  requireString,
  optionalString,
  parseImages,
  parseBoolean,
  isPremiumVendor,
  toPublicId,
} = require('../utils/domain');
const { withActiveServiceLimit } = require('../utils/serviceLimit');

const PUBLIC_SERVICE_PROJECTION = {
  name: 1,
  category: 1,
  price: 1,
  currency: 1,
  location: 1,
  shortDescription: 1,

  images: 1,
  status: 1,
  isActive: 1,
  vendorId: 1,
  createdAt: 1,
  updatedAt: 1,
};

function shapeService(doc) {
  if (!doc) return doc;
  const { _id, vendorId, ...rest } = doc;
  return {
    id: String(_id),
    vendorId: toPublicId(vendorId),
    ...rest,
    images: Array.isArray(rest.images) ? rest.images : [],
  };
}

async function attachVendor(services) {
  if (!services.length) return services;
  const vendorIds = [...new Set(services.map((s) => String(s.vendorId)).filter(Boolean))];
  const objectIds = vendorIds.filter((id) => ObjectId.isValid(id)).map((id) => new ObjectId(id));
  if (objectIds.length === 0) {
    return services.map((s) => ({ ...s, vendor: null }));
  }
  const users = getCollection('user');
  const vendors = await users
    .find(
      { _id: { $in: objectIds } },
      { projection: { name: 1, email: 1, businessName: 1, subscriptionPlan: 1, subscriptionExpiresAt: 1 } }
    )
    .toArray();
  const byId = new Map(vendors.map((v) => [String(v._id), v]));
  return services.map((s) => {
    const v = byId.get(String(s.vendorId));
    return {
      ...s,
      vendor: v
        ? {
            id: String(v._id),
            name: v.name || '',
            businessName: v.businessName || '',
            subscriptionPlan: isPremiumVendor(v) ? 'premium' : 'free',
          }
        : null,
    };
  });
}

function buildServiceFilter(query) {
  const filter = { status: 'approved', isActive: true };

  const category = ensureCategory(query.category, { required: false });
  if (category) filter.category = category;

  const search = (query.search || query.q || '').toString().trim();
  const location = (query.location || '').toString().trim();
  const name = (query.name || '').toString().trim();

  const min = parsePrice(query.minPrice, { required: false });
  const max = parsePrice(query.maxPrice, { required: false });
  if (min > max) throw new AppError(400, 'Invalid price range.', 'VALIDATION_ERROR');
  if (min !== undefined || max !== undefined) {
    filter.price = {};
    if (min !== undefined) filter.price.$gte = min;
    if (max !== undefined) filter.price.$lte = max;
  }
  const and = [];
  if (search) {
    const rx = new RegExp(escapeRegex(search), 'i');
    and.push({ $or: [{ name: rx }, { category: rx }, { location: rx }, { description: rx }] });
  }
  if (location) {
    filter.location = { $regex: escapeRegex(location), $options: 'i' };
  }
  if (name) {
    filter.name = { $regex: escapeRegex(name), $options: 'i' };
  }
  if (and.length) filter.$and = and;
  // Don't compare legacy amounts with taka quotes.
  if (filter.price || buildSort(query).price) filter.currency = 'BDT';
  return filter;
}

function buildSort(query) {
  const raw = (query.sort || query.sortBy || query.priceSort || '').toString().trim().toLowerCase();
  const orderRaw = (query.order || '').toString().trim().toLowerCase();
  if (raw === 'price_desc' || raw === 'desc' || raw === '-price' || (raw === 'price' && orderRaw === 'desc')) {
    return { price: -1, createdAt: -1 };
  }
  if (raw === 'price_asc' || raw === 'asc' || raw === 'price' || orderRaw === 'asc') {
    return { price: 1, createdAt: -1 };
  }
  // Default: newest first (stable, predictable) but spec mentions price sorting; keep neutral default.
  return { createdAt: -1 };
}

async function listPublicServices(req, res) {
  const filter = buildServiceFilter(req.query || {});
  const sort = buildSort(req.query || {});
  const page = parsePositiveInt(req.query?.page, 1, { min: 1, max: 100000 });
  const limit = parsePositiveInt(req.query?.limit, 20, { min: 1, max: 100 });
  const skip = (page - 1) * limit;

  const servicesCol = getCollection(COLLECTIONS.SERVICES);
  const [items, total] = await Promise.all([
    servicesCol.find(filter, { projection: PUBLIC_SERVICE_PROJECTION }).sort({ ...sort, _id: -1 }).skip(skip).limit(limit).toArray(),
    servicesCol.countDocuments(filter),
  ]);

  const shaped = await attachVendor(items.map(shapeService));
  return ok(res, {
    services: shaped,
    pagination: {
      total,
      page,
      limit,
      totalPages: Math.max(1, Math.ceil(total / limit)),
    },
  });
}

async function listServiceCategories(req, res) {
  // Return the six required categories with counts of approved+active services.
  const servicesCol = getCollection(COLLECTIONS.SERVICES);
  const agg = await servicesCol
    .aggregate([
      { $match: { status: 'approved', isActive: true, category: { $in: SERVICE_CATEGORIES } } },
      { $group: { _id: '$category', count: { $sum: 1 } } },
    ])
    .toArray();
  const countMap = new Map(agg.map((r) => [r._id, r.count]));
  const categories = SERVICE_CATEGORIES.map((category) => ({
    category,
    count: countMap.get(category) || 0,
  }));
  return ok(res, { categories });
}

async function getPublicServiceById(req, res) {
  // Authenticated per spec ("Authenticated service details...") - route will be protected.
  const id = toObjectId(req.params.id, 'service id');
  const servicesCol = getCollection(COLLECTIONS.SERVICES);
  const doc = await servicesCol.findOne({ _id: id });
  if (!doc) {
    throw new AppError(404, 'Service not found.', 'NOT_FOUND');
  }
  // Only expose approved & active services publicly; owner/admin could see others via role-specific endpoints.
  const user = req.auth?.user;
  const isOwner = user && String(doc.vendorId) === String(user.id);
  const isAdmin = user && user.role === 'admin';
  if (!(doc.status === 'approved' && doc.isActive === true) && !isOwner && !isAdmin) {
    throw new AppError(404, 'Service is not available.', 'SERVICE_UNAVAILABLE');
  }
  const [shaped] = await attachVendor([shapeService(doc)]);
  return ok(res, { service: shaped });
}

// -------------------- Vendor handlers --------------------

function ensureVendorOwnership(service, user) {
  if (!service) throw new AppError(404, 'Service not found.', 'NOT_FOUND');
  if (String(service.vendorId) !== String(user.id)) {
    throw new AppError(403, 'You do not own this service.', 'FORBIDDEN');
  }
}

async function getVendorOverview(req, res) {
  const vendorId = req.auth.user.id;
  const servicesCol = getCollection(COLLECTIONS.SERVICES);
  const bookingsCol = getCollection(COLLECTIONS.BOOKINGS);

  const [serviceAgg, bookingAgg, recentBookings] = await Promise.all([
    servicesCol
      .aggregate([
        { $match: { vendorId } },
        {
          $group: {
            _id: null,
            total: { $sum: 1 },
            active: { $sum: { $cond: [{ $eq: ['$isActive', true] }, 1, 0] } },
            pendingApproval: { $sum: { $cond: [{ $eq: ['$status', 'pending'] }, 1, 0] } },
            approved: { $sum: { $cond: [{ $eq: ['$status', 'approved'] }, 1, 0] } },
            rejected: { $sum: { $cond: [{ $eq: ['$status', 'rejected'] }, 1, 0] } },
          },
        },
      ])
      .toArray(),
    bookingsCol
      .aggregate([
        { $match: { vendorId } },
        {
          $group: {
            _id: '$status',
            count: { $sum: 1 },
          },
        },
      ])
      .toArray(),
    bookingsCol.find({ vendorId }).sort({ createdAt: -1 }).limit(5).toArray(),
  ]);

  const s = serviceAgg[0] || {};
  const bookingCounts = { pending: 0, accepted: 0, rejected: 0, cancelled: 0, total: 0 };
  for (const row of bookingAgg) {
    bookingCounts[row._id] = row.count;
    bookingCounts.total += row.count;
  }

  return ok(res, {
    services: {
      total: s.total || 0,
      active: s.active || 0,
      pendingApproval: s.pendingApproval || 0,
      approved: s.approved || 0,
      rejected: s.rejected || 0,
      activeLimit: isPremiumVendor(req.auth.user) ? null : 3,
      plan: isPremiumVendor(req.auth.user) ? 'premium' : 'free',
    },
    bookings: bookingCounts,
    recentBookings: recentBookings.map(shapeBooking),
  });
}

function shapeBooking(doc) {
  if (!doc) return doc;
  const { _id, serviceId, customerId, vendorId, ...rest } = doc;
  return {
    id: String(_id),
    serviceId: toPublicId(serviceId),
    customerId: toPublicId(customerId),
    vendorId: toPublicId(vendorId),
    ...rest,
  };
}

async function listVendorServices(req, res) {
  const vendorId = req.auth.user.id;
  const servicesCol = getCollection(COLLECTIONS.SERVICES);
  const docs = await servicesCol.find({ vendorId }).sort({ createdAt: -1 }).toArray();
  return ok(res, { services: docs.map(shapeService) });
}

async function createVendorService(req, res) {
  const body = assertObjectBody(req.body);
  const name = requireString(body.name, 'name', { min: 2, max: 120 });
  const category = ensureCategory(body.category);
  const price = parsePrice(body.price);
  const location = requireString(body.location, 'location', { min: 2, max: 200 });
  const description = requireString(body.description, 'description', { min: 10, max: 5000 });
  const shortDescription = optionalString(body.shortDescription, 'shortDescription', { max: 300 }) || description.slice(0, 160);
  const images = parseImages(body.images, { required: true });

  // New services: pending approval by default, inactive by default (cannot be active until approved).
  const wantsActive = body.isActive !== undefined && parseBoolean(body.isActive, 'isActive');
  const now = new Date();
  const doc = {
    vendorId: req.auth.user.id,
    name,
    category,
    price,
    currency: 'BDT',
    location,
    description,
    shortDescription,
    images,
    status: 'pending',
    isActive: false,
    createdAt: now,
    updatedAt: now,
  };

  const servicesCol = getCollection(COLLECTIONS.SERVICES);

  if (wantsActive) {
    // A service cannot be active unless approved; reject this inconsistent request clearly.
    throw new AppError(400, 'A service cannot be active until it is approved.', 'INVALID_STATE');
  }

  const result = await servicesCol.insertOne(doc);
  const created = await servicesCol.findOne({ _id: result.insertedId });
  return ok(res, { service: shapeService(created) }, 201);
}

async function updateVendorService(req, res) {
  const body = assertObjectBody(req.body);
  const id = toObjectId(req.params.id, 'service id');
  const servicesCol = getCollection(COLLECTIONS.SERVICES);
  const existing = await servicesCol.findOne({ _id: id });
  ensureVendorOwnership(existing, req.auth.user);

  const updates = {};
  if (body.name !== undefined) updates.name = requireString(body.name, 'name', { min: 2, max: 120 });
  if (body.category !== undefined) updates.category = ensureCategory(body.category);
  if (body.price !== undefined) {
    updates.price = parsePrice(body.price);
    if (body.currency === 'BDT') updates.currency = 'BDT';
  }
  if (body.location !== undefined) updates.location = requireString(body.location, 'location', { min: 2, max: 200 });
  if (body.description !== undefined) updates.description = requireString(body.description, 'description', { min: 10, max: 5000 });
  if (body.shortDescription !== undefined) updates.shortDescription = optionalString(body.shortDescription, 'shortDescription', { max: 300 }) || '';
  if (body.images !== undefined) updates.images = parseImages(body.images, { required: true });

  // Handle isActive toggle. Only approved services can be activated.
  let wantsActiveToggle = null;
  if (body.isActive !== undefined) {
    wantsActiveToggle = parseBoolean(body.isActive, 'isActive');
  }

  // Disallow vendor from changing status/ownership via this endpoint.
  const forbidden = ['status', 'vendorId', '_id', 'id', 'createdAt'].filter((k) => body[k] !== undefined);
  if (forbidden.length) {
    throw new AppError(400, `Fields cannot be updated: ${forbidden.join(', ')}`, 'INVALID_UPDATE');
  }

  if (Object.keys(updates).length === 0 && wantsActiveToggle === null) {
    throw new AppError(400, 'No valid fields to update.', 'VALIDATION_ERROR');
  }

  const now = new Date();

  const filter = { _id: id, vendorId: req.auth.user.id, status: existing.status, isActive: existing.isActive };
  if (wantsActiveToggle === true && existing.status !== 'approved') {
    throw new AppError(409, 'Only approved services can be activated.', 'INVALID_STATE');
  }
  if (wantsActiveToggle !== null) updates.isActive = wantsActiveToggle;
  if (existing.status === 'rejected' && Object.keys(updates).some(key => key !== 'isActive')) {
    updates.status = 'pending';
  }
  updates.updatedAt = now;
  const save = session => servicesCol.findOneAndUpdate(
    filter, { $set: updates }, { session, returnDocument: 'after' }
  );
  const result = wantsActiveToggle && !existing.isActive
    ? await withActiveServiceLimit(req.auth.user, save)
    : await save();
  if (!result) throw new AppError(409, 'Service changed. Refresh and retry.', 'INVALID_STATE');
  return ok(res, { service: shapeService(result) });
}

async function deleteVendorService(req, res) {
  const id = toObjectId(req.params.id, 'service id');
  const servicesCol = getCollection(COLLECTIONS.SERVICES);
  const existing = await servicesCol.findOne({ _id: id });
  ensureVendorOwnership(existing, req.auth.user);

  await servicesCol.deleteOne({ _id: id, vendorId: req.auth.user.id });
  return ok(res, { deleted: true, id: String(id) });
}

module.exports = {
  listPublicServices,
  listServiceCategories,
  getPublicServiceById,
  getVendorOverview,
  listVendorServices,
  createVendorService,
  updateVendorService,
  deleteVendorService,
  shapeService,
  shapeBooking,
  attachVendor,
};
