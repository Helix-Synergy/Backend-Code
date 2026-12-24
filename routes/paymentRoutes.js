const express = require('express');
const router = express.Router();
const paymentController = require('../controllers/paymentController');
const authMiddleware = require('../middlewares/authMiddleware'); // Your custom auth middleware
const { rateLimit } = require('express-rate-limit');

// Limit unauthenticated direct-registration order creation to reduce automated
// order spam. Other verified conference integrations retain their existing limits.
const directRegistrationPaymentLimiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    limit: 10,
    standardHeaders: true,
    legacyHeaders: false,
    message: { message: 'Too many payment attempts. Please wait 15 minutes and try again.' },
    skip: (req) => req.sourceTokenPayload?.sourceId !== 'DIRECT_REGISTRATION_SOURCE_ID',
});

// Route to initiate a payment
router.post('/initiate', authMiddleware, directRegistrationPaymentLimiter, paymentController.initiatePayment);

// Route to verify the Razorpay signature after checkout
router.post('/verify', paymentController.verifyPayment);

// Route for Razorpay Webhooks. Raw-body parsing is mounted before express.json() in server.js.
router.post('/webhook', paymentController.razorpayWebhook);

// Route to download the PDF receipt
router.get('/receipt/:registrationId', paymentController.downloadReceipt);

module.exports = router;