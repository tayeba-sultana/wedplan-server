const { ObjectId } = require('mongodb');
const AppError = require('./AppError');
const { toObjectId } = require('./mongo');

const SERVICE_CATEGORIES = Object.freeze([
  'photography',
  'makeup',
  'venue',
  'decor',
  'catering',
  'wedding-fashion',
]);

const SERVICE_STATUSES = Object.freeze(['pending', 'approved', 'rejected']);
const BOOKING_STATUSES = Object.freeze(['pending', 'accepted', 'rejected', 'cancelled']);
const ACTIVE_BOOKING_STATUSES = Object.freeze(['pending', 'accepted']);

const MAX_FREE_ACTIVE_SERVICES = 3;

const normalizeCategory = (value) => {
  if (typeof value !== 'string') return '';
  return value.trim().toLowerCase();
};

const ensureCategory = (value, { required = true } = {}) => {
  const category = normalizeCategory(value);
  if (!category) {
    if (required) throw new AppError(400, 'Category is required.', 'VALIDATION_ERROR');
    return undefined;
  }
  if (!SERVICE_CATEGORIES.includes(category)) {
    throw new AppError(
      400,
      `Invalid category. Allowed: ${SERVICE_CATEGORIES.join(', ')}`,
      'VALIDATION_ERROR'
    );
  }
  return category;
};

const parsePrice = (value, { required = true } = {}) => {
  if (value === undefined || value === null || value === '') {
    if (required) throw new AppError(400, 'Price is required.', 'VALIDATION_ERROR');
    return undefined;
  }
  if (typeof value !== 'number' && !(typeof value === 'string' && /^\d+(?:\.\d+)?$/.test(value.trim()))) {
    throw new AppError(400, 'Invalid price.', 'VALIDATION_ERROR');
  }
  const num = Number(value);
  if (!Number.isFinite(num) || num < 0) {
    throw new AppError(400, 'Price must be a non-negative number.', 'VALIDATION_ERROR');
  }
  return num;
};

const normalizeString = (value) => (typeof value === 'string' ? value.trim() : '');

const requireString = (value, field, { min = 1, max = 500 } = {}) => {
  const str = normalizeString(value);
  if (!str) throw new AppError(400, `${field} is required.`, 'VALIDATION_ERROR');
  if (str.length < min || str.length > max) {
    throw new AppError(400, `${field} must be between ${min} and ${max} characters.`, 'VALIDATION_ERROR');
  }
  return str;
};

const optionalString = (value, field, { max = 1000 } = {}) => {
  if (value === undefined) return undefined;
  if (typeof value !== 'string') throw new AppError(400, field + ' must be text.', 'VALIDATION_ERROR');
  const str = normalizeString(value);
  if (str.length > max) {
    throw new AppError(400, `${field} must be at most ${max} characters.`, 'VALIDATION_ERROR');
  }
  return str;
};

const parseImages = (value, { required = false } = {}) => {
  if (value === undefined) {
    if (required) throw new AppError(400, 'images is required.', 'VALIDATION_ERROR');
    return undefined;
  }
  if (!Array.isArray(value)) {
    throw new AppError(400, 'images must be an array of URLs.', 'VALIDATION_ERROR');
  }
  const images = value.map((v) => normalizeString(v));
  if (required && images.length === 0) {
    throw new AppError(400, 'At least one image is required.', 'VALIDATION_ERROR');
  }
  if (images.length > 10) {
    throw new AppError(400, 'A maximum of 10 images is allowed.', 'VALIDATION_ERROR');
  }
  // Basic URL sanity check
  for (const url of images) {
    if (SERVICE_CATEGORIES.some(category => url === '/weddings/' + category + '.webp')) continue;
    if (url.length > 2048 || !URL.canParse(url) || !/^https?:\/\/.+/i.test(url)) {
      throw new AppError(400, 'Each image must be a valid http(s) URL.', 'VALIDATION_ERROR');
    }
  }
  return images;
};

const parseBoolean = (value, field) => {
  if (typeof value === 'boolean') return value;
  throw new AppError(400, `${field} must be a boolean.`, 'VALIDATION_ERROR');
};

const parseEventDate = (value) => {
  const str = normalizeString(value);
  if (!str) throw new AppError(400, 'eventDate is required.', 'VALIDATION_ERROR');
  const date = new Date(str);
  if (!/^\d{4}-\d{2}-\d{2}(?:T.*)?$/.test(str) || Number.isNaN(date.getTime()) ||
      new Date(str.slice(0, 10)).toJSON()?.slice(0, 10) !== str.slice(0, 10)) {
    throw new AppError(400, 'eventDate must be a valid date.', 'VALIDATION_ERROR');
  }
  return date;
};

const parseServiceId = (value) => toObjectId(value, 'serviceId');

const isActiveVendorLimitExceededError = (err) =>
  err && err.code === 'ACTIVE_SERVICE_LIMIT';

const activeServiceLimitError = () =>
  new AppError(
    403,
    `Free vendors can have at most ${MAX_FREE_ACTIVE_SERVICES} active services. Upgrade to premium for unlimited active services.`,
    'ACTIVE_SERVICE_LIMIT'
  );

const isPremiumVendor = (user) => user?.subscriptionPlan === 'premium' &&
  (!user.subscriptionExpiresAt || new Date(user.subscriptionExpiresAt) > new Date());

const serializeId = (doc) => {
  if (!doc) return doc;
  const { _id, ...rest } = doc;
  return { id: _id ? String(_id) : undefined, ...rest };
};

const toPublicId = (value) => (value instanceof ObjectId ? String(value) : value ? String(value) : value);

module.exports = {
  SERVICE_CATEGORIES,
  SERVICE_STATUSES,
  BOOKING_STATUSES,
  ACTIVE_BOOKING_STATUSES,
  MAX_FREE_ACTIVE_SERVICES,
  normalizeCategory,
  ensureCategory,
  parsePrice,
  normalizeString,
  requireString,
  optionalString,
  parseImages,
  parseBoolean,
  parseEventDate,
  parseServiceId,
  isActiveVendorLimitExceededError,
  activeServiceLimitError,
  isPremiumVendor,
  serializeId,
  toPublicId,
};
