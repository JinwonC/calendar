// Shared passcode check for the calendar APIs.
// The browser sends the passcode in the x-calendar-key header. When
// CALENDAR_PASSWORD is not set, the calendar is open (handy for local testing).
const crypto = require('crypto');

module.exports = function checkPasscode(req, res) {
  const expected = process.env.CALENDAR_PASSWORD;
  if (!expected) return true;
  const given = String(req.headers['x-calendar-key'] || '');
  const a = crypto.createHash('sha256').update(given).digest();
  const b = crypto.createHash('sha256').update(expected).digest();
  if (crypto.timingSafeEqual(a, b)) return true;
  res.setHeader('Cache-Control', 'no-store');
  res.status(401).json({ error: 'locked', message: '비밀번호가 필요해요.' });
  return false;
};
