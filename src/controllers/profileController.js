const { ObjectId } = require('mongodb');
const { getCollection } = require('../config/db');
const AppError = require('../utils/AppError');
const { ok, assertObjectBody } = require('../utils/http');
const { optionalString, requireString, parseImages } = require('../utils/domain');

const ALLOWED_PROFILE_FIELDS = new Set(['name', 'businessName', 'phone', 'location', 'bio', 'avatarUrl', 'image']);

async function updateProfile(req, res) {
  const body = assertObjectBody(req.body);
  const userId = req.auth.user.id;
  const usersCol = getCollection('user');

  // Never allow profile updates to change role or subscription.
  const forbidden = ['role', 'subscriptionPlan', 'subscriptionExpiresAt', 'isBlocked', 'email', '_id', 'id', 'roleSelected'];
  const presentForbidden = forbidden.filter((k) => Object.keys(body).includes(k));
  if (presentForbidden.length > 0) {
    throw new AppError(400, `These fields cannot be updated via profile: ${presentForbidden.join(', ')}`, 'FORBIDDEN_FIELD');
  }

  const updates = {};
  if (body.name !== undefined) updates.name = requireString(body.name, 'name', { min: 1, max: 100 });
  if (body.businessName !== undefined) updates.businessName = optionalString(body.businessName, 'businessName', { max: 150 }) || '';
  if (body.phone !== undefined) updates.phone = optionalString(body.phone, 'phone', { max: 40 }) || '';
  if (body.location !== undefined) updates.location = optionalString(body.location, 'location', { max: 200 }) || '';
  if (body.bio !== undefined) updates.bio = optionalString(body.bio, 'bio', { max: 1000 }) || '';
  if (body.avatarUrl !== undefined) updates.avatarUrl = optionalString(body.avatarUrl, 'avatarUrl', { max: 1000 }) || '';
  if (body.image !== undefined) updates.image = optionalString(body.image, 'image', { max: 1000 }) || '';

  if (updates.avatarUrl !== undefined || updates.image !== undefined) {
    const url = updates.avatarUrl ?? updates.image;
    if (url) parseImages([url]);
    updates.avatarUrl = updates.image = url;
  }

  // Reject unknown fields to avoid silent misuse (but be lenient about empty body)
  const unknown = Object.keys(body).filter((k) => !ALLOWED_PROFILE_FIELDS.has(k));
  if (unknown.length > 0) {
    throw new AppError(400, `Unknown profile fields: ${unknown.join(', ')}`, 'VALIDATION_ERROR');
  }

  if (Object.keys(updates).length === 0) {
    throw new AppError(400, 'No valid profile fields to update.', 'VALIDATION_ERROR');
  }

  updates.updatedAt = new Date();
  const _id = ObjectId.isValid(userId) ? new ObjectId(userId) : null;
  const filter = _id ? { _id } : { id: userId };
  const result = await usersCol.findOneAndUpdate(filter, { $set: updates }, { returnDocument: 'after' });
  if (!result) throw new AppError(404, 'User not found.', 'NOT_FOUND');

  return ok(res, {
    user: {
      id: String(result._id),
      name: result.name || '',
      email: result.email || '',
      role: result.role || 'customer',
      isBlocked: Boolean(result.isBlocked),
      roleSelected: Boolean(result.roleSelected),
      businessName: result.businessName || '',
      subscriptionPlan: result.subscriptionPlan || 'free',
      subscriptionExpiresAt: result.subscriptionExpiresAt || null,
      phone: result.phone || '',
      location: result.location || '',
      bio: result.bio || '',
      avatarUrl: result.avatarUrl || result.image || '',
    },
  });
}

module.exports = { updateProfile };
