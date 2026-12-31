const { env } = require('../config/env');

module.exports = {
  getRoot(req, res) {
    res.status(200).json({
      success: true,
      name: 'WedPlan API',
      message: 'Welcome to the WedPlan API',
      environment: env,
      endpoints: {
        health: '/health',
        me: '/api/auth/me (Bearer token required)',
      },
    });
  },
};
