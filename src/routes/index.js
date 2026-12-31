const express = require('express');
const { getRoot } = require('../controllers/rootController');
const healthRoutes = require('./healthRoutes');
const authRoutes = require('./authRoutes');

const router = express.Router();

router.get('/', getRoot);
router.use('/health', healthRoutes);
router.use('/api/auth', authRoutes);

module.exports = router;
