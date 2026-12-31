const { createRemoteJWKSet, jwtVerify } = require('jose');
const { ObjectId } = require('mongodb');
const { jwtIssuer, jwtAudience, authJwksUrl } = require('../config/env');
const { getDb } = require('../config/db');
const { isPremiumVendor } = require('../utils/domain');
const AppError = require('../utils/AppError');

let jwks = null;
function getJwks() {
  if (!jwks) {
    jwks = createRemoteJWKSet(new URL(authJwksUrl));
  }
  return jwks;
}

async function findUserById(id) {
  const db = getDb();
  const users = db.collection('user');
  // Better Auth Mongo adapter stores _id as ObjectId (string id) by default.
  if (ObjectId.isValid(id)) {
    const byObjectId = await users.findOne({ _id: new ObjectId(id) });
    if (byObjectId) return byObjectId;
  }
  // Fallback for adapters/configs that store string IDs in `id`.
  return users.findOne({ id });
}

function extractBearerToken(req) {
  const header = req.headers.authorization;
  if (!header || typeof header !== 'string') return null;
  const [scheme, token] = header.split(' ');
  if (scheme !== 'Bearer' || !token) return null;
  return token.trim();
}

async function requireAuth(req, res, next) {
  try {
    const token = extractBearerToken(req);
    if (!token) {
      return next(new AppError(401, 'Authentication required.', 'UNAUTHORIZED'));
    }

    let payload;
    try {
      const verified = await jwtVerify(token, getJwks(), {
        issuer: jwtIssuer,
        audience: jwtAudience,
      });
      payload = verified.payload;
    } catch (err) {
      const message =
        err && err.code === 'ERR_JWT_EXPIRED'
          ? 'Authentication token has expired.'
          : 'Invalid authentication token.';
      return next(new AppError(401, message, 'INVALID_TOKEN'));
    }

    const subject = payload.sub;
    if (!subject || typeof subject !== 'string') {
      return next(new AppError(401, 'Invalid authentication token.', 'INVALID_TOKEN'));
    }

    const user = await findUserById(subject);
    if (!user) {
      return next(new AppError(401, 'Authenticated user not found.', 'UNAUTHORIZED'));
    }

    if (user.isBlocked) {
      return next(new AppError(403, 'This account is blocked.', 'FORBIDDEN_BLOCKED'));
    }

    req.auth = {
      tokenPayload: payload,
      user: {
        id: String(user._id || user.id),
        email: user.email,
        name: user.name,
        role: user.role || 'customer',
        isBlocked: Boolean(user.isBlocked),
        roleSelected: Boolean(user.roleSelected),
        phone: user.phone || '',
        bio: user.bio || '',
        location: user.location || '',
        avatarUrl: user.avatarUrl || user.image || '',
        businessName: user.businessName || '',
        subscriptionPlan: isPremiumVendor(user) ? 'premium' : 'free',
        subscriptionExpiresAt: user.subscriptionExpiresAt || null,
      },
    };

    return next();
  } catch (error) {
    return next(error);
  }
}

function requireRole(...allowedRoles) {
  const allowed = new Set(allowedRoles);
  return (req, res, next) => {
    if (!req.auth || !req.auth.user) {
      return next(new AppError(401, 'Authentication required.', 'UNAUTHORIZED'));
    }
    if (!allowed.has(req.auth.user.role)) {
      return next(
        new AppError(403, 'You do not have permission to access this resource.', 'FORBIDDEN')
      );
    }
    return next();
  };
}

module.exports = { requireAuth, requireRole, getJwks, findUserById };
