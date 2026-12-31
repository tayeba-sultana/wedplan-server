const express = require('express');
const { getRoot } = require('../controllers/rootController');
const healthRoutes = require('./healthRoutes');

const router = express.Router();

router.get('/', getRoot);
router.use('/health', healthRoutes);

module.exports = router;
