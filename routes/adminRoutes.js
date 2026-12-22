const express = require("express");
const crypto = require("crypto");
const { rateLimit } = require("express-rate-limit");
const { signToken } = require("../utils/jwt");

const router = express.Router();

const loginLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 5,
  standardHeaders: true,
  legacyHeaders: false,
  message: { success: false, message: "Too many login attempts. Please try again later." },
});

router.post("/login", loginLimiter, (req, res) => {
  const configuredPassword = process.env.ADMIN_PASSWORD;
  const submittedPassword = typeof req.body?.password === "string" ? req.body.password : "";

  if (!configuredPassword || !process.env.JWT_SECRET) {
    return res.status(503).json({ success: false, message: "Admin authentication is not configured." });
  }

  const expected = Buffer.from(configuredPassword, "utf8");
  const actual = Buffer.from(submittedPassword, "utf8");
  const matches = expected.length === actual.length && crypto.timingSafeEqual(expected, actual);

  if (!matches) {
    return res.status(401).json({ success: false, message: "Invalid credentials." });
  }

  const token = signToken({ role: "admin" }, "8h");
  return res.status(200).json({ success: true, token, expiresIn: 28800 });
});

module.exports = router;
