const jwt = require('jsonwebtoken');

module.exports = function adminDashboardAuth(req, res, next) {
  const match = (req.get('Authorization') || '').match(/^Bearer\s+(.+)$/i);
  if (!match) return res.status(401).json({ success: false, message: 'Dashboard session required.' });
  if (!process.env.JWT_SECRET || process.env.JWT_SECRET.length < 32) {
    return res.status(503).json({ success: false, message: 'Dashboard authentication is not configured.' });
  }
  try {
    const payload = jwt.verify(match[1], process.env.JWT_SECRET);
    if (payload.sub !== 'helix-admin-dashboard' || payload.scope !== 'admin-dashboard') {
      return res.status(403).json({ success: false, message: 'Dashboard administrator access required.' });
    }
    req.dashboardAdmin = { subject: payload.sub };
    return next();
  } catch (error) {
    return res.status(401).json({ success: false, message: 'Dashboard session is invalid or expired.' });
  }
};
