const express = require('express');
const { requireAuth } = require('../middleware/auth');
const { asyncHandler } = require('../utils/http');
const {
  listPublicServices,
  listServiceCategories,
  getPublicServiceById,
} = require('../controllers/serviceController');

const router = express.Router();

// Public
router.get('/', asyncHandler(listPublicServices));
router.get('/categories', asyncHandler(listServiceCategories));

// Authenticated service details (must be before any catch-all; :id is last)
router.get('/:id', requireAuth, asyncHandler(getPublicServiceById));

module.exports = router;
