const express = require('express');
const { requireAuth, requireRole } = require('../middleware/auth');
const { asyncHandler } = require('../utils/http');
const {
  getAdminOverview,
  listUsers,
  updateUserStatus,
  listAdminServices,
  updateAdminServiceStatus,
  deleteAdminService,
  listAdminTransactions,
} = require('../controllers/adminController');

const router = express.Router();

router.use(requireAuth, requireRole('admin'));

router.get('/overview', asyncHandler(getAdminOverview));

router.get('/users', asyncHandler(listUsers));
router.patch('/users/:id/status', asyncHandler(updateUserStatus));

router.get('/services', asyncHandler(listAdminServices));
router.patch('/services/:id/status', asyncHandler(updateAdminServiceStatus));
router.delete('/services/:id', asyncHandler(deleteAdminService));

router.get('/transactions', asyncHandler(listAdminTransactions));

module.exports = router;
