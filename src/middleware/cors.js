const cors = require('cors');
const { allowedOrigins } = require('../config/env');

module.exports = cors({
  origin(origin, callback) {
    // Allow non-browser requests (no Origin header) and configured CLIENT_URL origins.
    if (!origin || allowedOrigins.includes(origin)) {
      return callback(null, true);
    }
    return callback(null, false);
  },
  credentials: true,
  methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
  allowedHeaders: ['Content-Type', 'Authorization'],
});
