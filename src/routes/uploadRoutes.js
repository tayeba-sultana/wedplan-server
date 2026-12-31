const express = require('express');
const { requireAuth } = require('../middleware/auth');
const { asyncHandler } = require('../utils/http');
const { uploadImage } = require('../controllers/uploadController');

const router = express.Router();

router.post('/image', requireAuth,
  express.raw({ type: 'multipart/form-data', limit: '6mb' }),
  express.json({ limit: '7mb' }),
  asyncHandler(uploadImage));

module.exports = router;
