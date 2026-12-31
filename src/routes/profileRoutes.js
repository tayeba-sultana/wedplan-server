const express = require('express');
const { requireAuth } = require('../middleware/auth');
const { asyncHandler } = require('../utils/http');
const { updateProfile } = require('../controllers/profileController');

const router = express.Router();

router.patch('/', requireAuth, asyncHandler(updateProfile));

module.exports = router;
