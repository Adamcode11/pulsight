const bcrypt = require('bcrypt');
const jwt = require('jsonwebtoken');
const crypto = require('crypto');
const { stmts } = require('./db');

const attempts = new Map();
const JWT_SECRET = process.env.PULSIGHT_JWT_SECRET || crypto.randomBytes(32).toString('hex');

function createUser(username, password, role = 'admin') {
  const hash = bcrypt.hashSync(password, 12);
  const apiKey = crypto.randomBytes(24).toString('hex');
  stmts.upsertUser.run({ username, password_hash: hash, role, api_key: apiKey });
  return { username, role, apiKey };
}

function authenticateUser(username, password) {
  const user = stmts.getUser.get(username);
  if (!user) return null;
  const ok = bcrypt.compareSync(password, user.password_hash);
  if (!ok) return null;
  const token = jwt.sign({ sub: username, role: user.role }, JWT_SECRET, { expiresIn: '24h' });
  return { token, user: { username: user.username, role: user.role } };
}

function verifyToken(token) {
  try {
    return jwt.verify(token, JWT_SECRET);
  } catch (_err) {
    return null;
  }
}

function requireAuth(req) {
  const authHeader = req.headers.authorization || '';
  const apiKey = req.headers['x-api-key'];
  if (apiKey) {
    const users = stmts.getAllUsers.all();
    for (const user of users) {
      if (user.api_key === apiKey) return { username: user.username, role: user.role };
    }
  }
  if (authHeader.startsWith('Bearer ')) {
    const token = authHeader.slice(7);
    const decoded = verifyToken(token);
    if (decoded) return decoded;
  }
  return null;
}

function checkRateLimit(ip) {
  const now = Date.now();
  const key = ip || 'unknown';
  const windowMs = 5 * 60 * 1000;
  const limit = 10;
  const entry = attempts.get(key) || { count: 0, start: now };
  if (now - entry.start > windowMs) {
    entry.count = 0;
    entry.start = now;
  }
  entry.count += 1;
  attempts.set(key, entry);
  return entry.count <= limit;
}

module.exports = {
  createUser,
  authenticateUser,
  verifyToken,
  requireAuth,
  checkRateLimit,
};
