const { dbName } = require('../config/env');
const { pingDatabase } = require('../config/db');
const AppError = require('../utils/AppError');

module.exports = {
  async getHealth(req, res, next) {
    try {
      await pingDatabase();
      res.status(200).json({
        success: true,
        status: 'ok',
        database: {
          status: 'connected',
          name: dbName,
        },
        timestamp: new Date().toISOString(),
      });
    } catch (error) {
      next(new AppError(503, 'Database is unavailable', 'DATABASE_UNAVAILABLE'));
    }
  },
};
