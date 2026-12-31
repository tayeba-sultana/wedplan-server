const AppError = require('./AppError');

const ok = (res, data, status = 200) => res.status(status).json({ success: true, data });

const asyncHandler = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);

const parsePositiveInt = (value, fallback, { min = 1, max = 100 } = {}) => {
  const n = Number.parseInt(value, 10);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, n));
};

const escapeRegex = (value = '') => {
  if (value.length > 200 || value.includes('\0')) {
    throw new AppError(400, 'Invalid search term.', 'VALIDATION_ERROR');
  }
  return String(value).replace(/[.*+?^{}$()|[\]\\]/g, '\\$&');
};

const pickDefined = (obj) =>
  Object.fromEntries(Object.entries(obj).filter(([, v]) => v !== undefined));

const assertObjectBody = (body) => {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    throw new AppError(400, 'Request body must be a JSON object.', 'INVALID_BODY');
  }
  return body;
};

module.exports = { ok, asyncHandler, parsePositiveInt, escapeRegex, pickDefined, assertObjectBody };
