const AppError = require('../utils/AppError');
const { redact } = require('../utils/redact');

const isDatabaseError = (error) => /^Mongo/.test(error.name || '');

module.exports = function errorHandler(err, req, res, next) {
  let statusCode = Number.isInteger(err.statusCode) ? err.statusCode : 500;
  let code = err.code || 'INTERNAL_SERVER_ERROR';
  let message = err.message || 'Internal server error';

  if (statusCode < 400 || statusCode > 599) statusCode = 500;

  if (!(err instanceof AppError)) {
    if (err.type === 'entity.parse.failed') {
      statusCode = 400;
      code = 'INVALID_JSON';
      message = 'Invalid JSON payload';
    } else if (err.type === 'entity.too.large') {
      statusCode = 413;
      code = 'PAYLOAD_TOO_LARGE';
      message = 'Request payload too large';
    } else if (isDatabaseError(err)) {
      statusCode = 503;
      code = 'DATABASE_ERROR';
      message = 'Database service unavailable';
    } else {
      // Never expose unexpected internal error details to clients.
      message = 'Internal server error';
      code = typeof code === 'string' ? code : 'INTERNAL_SERVER_ERROR';
    }
  }

  if (statusCode >= 500) {
    console.error(
      `[error] ${req.method} ${req.originalUrl} :: ${err.name || 'Error'} (${code}): ${redact(err.message)}`
    );
  }

  const payload = {
    success: false,
    error: {
      code,
      message,
      ...(err.details !== undefined ? { details: err.details } : {}),
    },
  };

  res.status(statusCode).json(payload);
};
