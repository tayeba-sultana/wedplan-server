const express = require('express');
const { getRoot } = require('../controllers/rootController');
const healthRoutes = require('./healthRoutes');
const authRoutes = require('./authRoutes');
const serviceRoutes = require('./serviceRoutes');
const vendorRoutes = require('./vendorRoutes');
const customerRoutes = require('./customerRoutes');
const adminRoutes = require('./adminRoutes');
const profileRoutes = require('./profileRoutes');

const router = express.Router();

router.get('/', getRoot);
router.use('/health', healthRoutes);
router.use('/api/auth', authRoutes);
router.use('/api/services', serviceRoutes);
router.use('/api/vendor', vendorRoutes);
router.use('/api/customer', customerRoutes);
router.use('/api/admin', adminRoutes);
router.use('/api/profile', profileRoutes);

module.exports = router;
