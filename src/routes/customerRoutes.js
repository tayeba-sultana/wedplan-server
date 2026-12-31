const express = require('express');
const { requireAuth, requireRole } = require('../middleware/auth');
const { asyncHandler } = require('../utils/http');
const {
  getCustomerOverview,
  listCustomerBookings,
  createCustomerBooking,
  cancelCustomerBooking,
} = require('../controllers/bookingController');

const router = express.Router();

router.use(requireAuth, requireRole('customer'));

router.get('/overview', asyncHandler(getCustomerOverview));
router.get('/bookings', asyncHandler(listCustomerBookings));
router.post('/bookings', asyncHandler(createCustomerBooking));
router.patch('/bookings/:id/cancel', asyncHandler(cancelCustomerBooking));

module.exports = router;
