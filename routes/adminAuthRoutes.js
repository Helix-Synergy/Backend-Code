const express = require('express');
const crypto = require('crypto');
const jwt = require('jsonwebtoken');
const rateLimit = require('express-rate-limit');
const adminDashboardAuth = require('../middlewares/adminDashboardAuth');

const router = express.Router();
const loginLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 5,
  standardHeaders: 'draft-8',
  legacyHeaders: false,
  message: { success: false, message: 'Too many login attempts. Please try again later.' }
});

router.post('/login', loginLimiter, (req, res) => {
  const configuredPassword = process.env.ADMIN_DASHBOARD_PASSWORD;
  const jwtSecret = process.env.JWT_SECRET;
  const suppliedPassword = typeof req.body?.password === 'string' ? req.body.password : '';

  if (!configuredPassword || configuredPassword.length < 16 || !jwtSecret || jwtSecret.length < 32) {
    return res.status(503).json({ success: false, message: 'Dashboard login is not configured on the server.' });
  }

  const expected = Buffer.from(configuredPassword);
  const supplied = Buffer.from(suppliedPassword);
  if (expected.length !== supplied.length || !crypto.timingSafeEqual(expected, supplied)) {
    return res.status(401).json({ success: false, message: 'Invalid dashboard credentials.' });
  }

  const token = jwt.sign(
    { scope: 'admin-dashboard' },
    jwtSecret,
    { subject: 'helix-admin-dashboard', expiresIn: '2h' }
  );
  return res.status(200).json({ success: true, token, expiresIn: 7200 });
});

router.get('/session', adminDashboardAuth, (req, res) => {
  return res.status(200).json({ success: true, authenticated: true });
});

module.exports = router;
