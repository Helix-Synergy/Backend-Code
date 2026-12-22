const { verifyToken } = require("../utils/jwt");

function requireAdmin(req, res, next) {
  const header = req.headers.authorization || "";
  const token = header.startsWith("Bearer ") ? header.slice(7) : "";

  if (!token) {
    return res.status(401).json({ success: false, message: "Admin authentication required." });
  }

  const payload = verifyToken(token);
  if (!payload || payload.role !== "admin") {
    return res.status(401).json({ success: false, message: "Invalid or expired admin session." });
  }

  req.admin = { role: payload.role };
  return next();
}

module.exports = requireAdmin;
