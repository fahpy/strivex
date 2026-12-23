'use strict';

const crypto = require('node:crypto');
const cookie = require('cookie');
const { transaction } = require('./db');

const B32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
const sha = value => crypto.createHash('sha256').update(value).digest('hex');
const randomHex = bytes => crypto.randomBytes(bytes).toString('hex');

function hashPassword(password, salt = randomHex(16)) {
  return `${salt}:${crypto.scryptSync(password, salt, 64).toString('hex')}`;
}

function verifyPassword(password, stored) {
  const [salt, expectedHex, extra] = String(stored || '').split(':');
  if (!salt || !expectedHex || extra !== undefined || !/^[a-f\d]{128}$/i.test(expectedHex)) return false;
  const actual = crypto.scryptSync(String(password), salt, 64);
  const expected = Buffer.from(expectedHex, 'hex');
  return actual.length === expected.length && crypto.timingSafeEqual(actual, expected);
}

function decodeBase32(secret) {
  if (typeof secret !== 'string' || !/^[A-Z2-7]+$/.test(secret) || [1, 3, 6].includes(secret.length % 8)) {
    throw new TypeError('Invalid Base32 TOTP secret.');
  }
  let bits = '';
  for (const character of secret) bits += B32.indexOf(character).toString(2).padStart(5, '0');
  const bytes = [];
  for (let offset = 0; offset + 8 <= bits.length; offset += 8) {
    bytes.push(Number.parseInt(bits.slice(offset, offset + 8), 2));
  }
  if (!bytes.length) throw new TypeError('Invalid Base32 TOTP secret.');
  return Buffer.from(bytes);
}

function encodeBase32(buffer) {
  let bits = '';
  for (const byte of buffer) bits += byte.toString(2).padStart(8, '0');
  let secret = '';
  for (let offset = 0; offset < bits.length; offset += 5) {
    secret += B32[Number.parseInt(bits.slice(offset, offset + 5).padEnd(5, '0'), 2)];
  }
  return secret;
}

function createTotpSecret() {
  return encodeBase32(crypto.randomBytes(32));
}

function totp(secret, step) {
  const key = decodeBase32(secret);
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(step));
  const digest = crypto.createHmac('sha1', key).update(counter).digest();
  const offset = digest[19] & 15;
  return String((digest.readUInt32BE(offset) & 0x7fffffff) % 1e6).padStart(6, '0');
}

function safeEqualText(left, right) {
  const a = Buffer.from(String(left));
  const b = Buffer.from(String(right));
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

function matchingTotpStep(secret, code, now, lastStep) {
  if (!/^\d{6}$/.test(code)) return null;
  for (const step of [now - 1, now, now + 1]) {
    if (step > lastStep && safeEqualText(totp(secret, step), code)) return step;
  }
  return null;
}

function generateBackupCodes(count = 8) {
  const codes = Array.from({ length: count }, () => randomHex(5));
  return { codes, hashes: codes.map(sha) };
}

function matchesBackupCode(code, hashes) {
  const candidate = sha(String(code).replace(/\s/g, '').toLowerCase());
  const candidateBuffer = Buffer.from(candidate, 'hex');
  let matched = false;
  for (const stored of hashes) {
    if (!/^[a-f\d]{64}$/i.test(stored)) continue;
    const storedBuffer = Buffer.from(stored, 'hex');
    matched = crypto.timingSafeEqual(candidateBuffer, storedBuffer) || matched;
  }
  return matched;
}

function parseCookies(header) {
  try {
    return cookie.parse(header || '');
  } catch {
    return {};
  }
}

function cookieOptions(config) {
  return { httpOnly: true, sameSite: 'strict', secure: config.production, path: '/' };
}

function setCookie(res, name, value, maxAge, config) {
  res.cookie(name, value, { ...cookieOptions(config), maxAge });
}

function clearCookie(res, name, config) {
  res.clearCookie(name, cookieOptions(config));
}

function createAuth({ db, config, log }) {
  const get = (sql, ...args) => db.prepare(sql).get(...args);
  const run = (sql, ...args) => db.prepare(sql).run(...args);

  function sessionMiddleware(req, res, next) {
    const cookies = parseCookies(req.headers.cookie);
    req.sid = cookies.sid;
    req.csrf = /^[a-f0-9]{48}$/.test(cookies.t || '') ? cookies.t : randomHex(24);
    if (req.csrf !== cookies.t) setCookie(res, 't', req.csrf, 864e5, config);
    req.session = req.sid ? get(
      'SELECT s.id,s.admin_id AS adminId,s.stage,s.expires FROM sessions s JOIN admin a ON a.id=s.admin_id WHERE s.id=? AND s.expires>?',
      sha(req.sid), Date.now()
    ) : null;
    req.adminId = req.session?.adminId || null;
    next();
  }

  function requireAuth(req, res, next) {
    if (req.session?.stage === 'ok' && req.adminId) return next();
    return res.redirect('/admin');
  }

  function startSession(req, res, stage, adminId, update = () => {}) {
    const token = randomHex(32);
    transaction(db, () => {
      if (req.sid && req.adminId) run('DELETE FROM sessions WHERE id=? AND admin_id=?', sha(req.sid), req.adminId);
      run('DELETE FROM sessions WHERE expires<?', Date.now());
      update();
      run('INSERT INTO sessions(id,admin_id,stage,expires) VALUES(?,?,?,?)', sha(token), adminId, stage, Date.now() + 4 * 36e5);
    });
    setCookie(res, 'sid', token, 4 * 36e5, config);
    req.sid = token;
    req.adminId = adminId;
    req.session = { adminId, stage, expires: Date.now() + 4 * 36e5 };
  }

  function endSession(req) {
    if (req.sid && req.adminId) run('DELETE FROM sessions WHERE id=? AND admin_id=?', sha(req.sid), req.adminId);
  }

  function revokeAdminSessions(adminId) {
    run('DELETE FROM sessions WHERE admin_id=?', adminId);
  }

  return {
    clearCookie: (res, name) => clearCookie(res, name, config),
    endSession,
    requireAuth,
    revokeAdminSessions,
    sessionMiddleware,
    startSession,
    setCookie: (res, name, value, maxAge) => setCookie(res, name, value, maxAge, config)
  };
}

module.exports = {
  B32,
  createAuth,
  createTotpSecret,
  cookieOptions,
  decodeBase32,
  generateBackupCodes,
  hashPassword,
  matchesBackupCode,
  matchingTotpStep,
  parseCookies,
  sha,
  totp,
  verifyPassword
};
