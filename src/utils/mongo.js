const { ObjectId } = require('mongodb');
const AppError = require('./AppError');

const toObjectId = (value, field = 'id') => {
  if (typeof value !== 'string' || !ObjectId.isValid(value)) {
    throw new AppError(400, `Invalid ${field}.`, 'INVALID_ID');
  }
  return new ObjectId(value);
};

const isDuplicateKeyError = (error) => error && error.code === 11000;

module.exports = { toObjectId, isDuplicateKeyError };
