const express = require('express');
const { requireAuth, requireRole } = require('../middleware/auth');
const { asyncHandler } = require('../utils/http');
const {
  getVendorOverview,
  listVendorServices,
  createVendorService,
  updateVendorService,
  deleteVendorService,
} = require('../controllers/serviceController');
const { listVendorBookings, updateVendorBookingStatus } = require('../controllers/bookingController');

const router = express.Router();

router.use(requireAuth, requireRole('vendor'));

router.get('/overview', asyncHandler(getVendorOverview));

router.get('/services', asyncHandler(listVendorServices));
router.post('/services', asyncHandler(createVendorService));
router.patch('/services/:id', asyncHandler(updateVendorService));
router.delete('/services/:id', asyncHandler(deleteVendorService));

router.get('/bookings', asyncHandler(listVendorBookings));
router.patch('/bookings/:id/status', asyncHandler(updateVendorBookingStatus));

module.exports = router;
