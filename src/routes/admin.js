'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const express = require('express');
const multer = require('multer');
const { rateLimit } = require('express-rate-limit');
const { transaction } = require('../db');
const {
  CMS, INBOX_STATUSES, cmsValues, csvCell, imageExtension
} = require('../validation');
const {
  createTotpSecret, generateBackupCodes, hashPassword, matchesBackupCode,
  matchingTotpStep, sha, verifyPassword
} = require('../auth');
const { esc } = require('../views');

const randomHex = bytes => crypto.randomBytes(bytes).toString('hex');
const slugify = value => String(value).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || randomHex(4);
const LOGIN_RATE_WINDOW = 9e5;

function createAdminRouter({ db, config, auth, views, mailer, qr, csrfGuard }) {
  const router = express.Router();
  const run = (sql, ...args) => db.prepare(sql).run(...args);
  const get = (sql, ...args) => db.prepare(sql).get(...args);
  const all = (sql, ...args) => db.prepare(sql).all(...args);
  const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 3e6, files: 1 } });
  const failureLimit = rateLimit({ windowMs: LOGIN_RATE_WINDOW, limit: 10, skipSuccessfulRequests: true });
  const mutationLimit = rateLimit({
    windowMs: 15 * 60_000,
    limit: 120,
    standardHeaders: true,
    legacyHeaders: false,
    message: 'Too many admin changes. Try again later.'
  });
  router.use((req, res, next) => {
    if (req.method !== 'POST' || req.path === '/login' || req.path === '/otp') return next();
    return mutationLimit(req, res, next);
  });

  let lastAttemptCleanup = 0;
  function adminAttemptLimit(scope) {
    return (req, res, next) => {
      const now = Date.now();
      const ip = req.ip || req.socket.remoteAddress || 'unknown';
      if (now - lastAttemptCleanup > 60_000) {
        run('DELETE FROM admin_attempts WHERE attempted<?', now - 3_600_000);
        lastAttemptCleanup = now;
      }
      const bucket = sha(`admin:${scope}:${ip}`);
      const accepted = get(
        'INSERT INTO admin_attempts(bucket,attempted) VALUES(?,?) ON CONFLICT(bucket) DO UPDATE SET attempted=excluded.attempted WHERE admin_attempts.attempted<=? RETURNING attempted',
        bucket, now, now - 60_000
      );
      if (!accepted) {
        const previous = get('SELECT attempted FROM admin_attempts WHERE bucket=?', bucket);
        const seconds = Math.max(1, Math.ceil((previous.attempted + 60_000 - now) / 1000));
        res.set('Retry-After', String(seconds));
        return res.status(429).send(`One ${scope} attempt is allowed per minute. Try again in about ${seconds} seconds.`);
      }
      return next();
    };
  }

  const adminForRequest = req => get('SELECT * FROM admin WHERE id=?', req.adminId);
  const backToLoginForm = req => `<form method="post" action="/admin/back" class="form">${views.hidden(req)}<button class="alt">Back to password login</button></form>`;
  const codeForm = (req, message = '') => `<p${message ? ' role="alert"' : ''}>${esc(message)}</p><form method="post" action="/admin/otp" class="form">${views.hidden(req)}<input name="code" placeholder="6-digit code or backup code" aria-label="Authenticator or backup code" required autocomplete="one-time-code"><button>Verify code</button></form>${backToLoginForm(req)}`;
  const deleteUpload = filename => {
    if (filename) fs.rmSync(path.join(config.uploadDir, path.basename(filename)), { force: true });
  };
  const audit = action => run('INSERT INTO audit(action) VALUES(?)', action);
  const authPage = (req, res, body) => views.viewAdmin(req, res, body);

  router.post('/back', adminAttemptLimit('2FA'), (req, res) => {
    if (req.session?.stage !== 'otp' || !req.adminId) return res.redirect('/admin');
    auth.endSession(req);
    auth.clearCookie(res, 'sid');
    return res.redirect('/admin');
  });

  router.post('/login', adminAttemptLimit('password'), (req, res) => {
    const admin = get('SELECT * FROM admin WHERE user=?', String(req.body.user || ''));
    if (!admin || !verifyPassword(String(req.body.pass || ''), admin.pass)) {
      return res.status(401).send('Wrong username or password.');
    }
    auth.startSession(req, res, 'otp', admin.id);
    return res.redirect('/admin');
  });

  router.post('/otp', adminAttemptLimit('2FA'), (req, res) => {
    if (req.session?.stage !== 'otp' || !req.adminId) return res.redirect('/admin');
    const admin = adminForRequest(req);
    if (!admin) return res.redirect('/admin');

    const code = String(req.body.code || '').replace(/\s/g, '').toLowerCase();
    const now = Math.floor(Date.now() / 30_000);
    let matchedStep = null;
    try {
      matchedStep = matchingTotpStep(admin.secret, code, now, admin.step);
    } catch (error) {
      if (!(error instanceof TypeError)) return res.status(500).send('Something went wrong.');
    }
    let backupHashes;
    try {
      backupHashes = JSON.parse(admin.codes || '[]');
      if (!Array.isArray(backupHashes)) throw new TypeError('Invalid backup-code state.');
    } catch {
      return res.status(500).send('Authenticator state is unavailable. Contact the site administrator.');
    }
    const usedBackup = Boolean(admin.enabled && matchesBackupCode(code, backupHashes));
    if (matchedStep === null && !usedBackup) {
      res.status(401);
      return authPage(req, res, codeForm(req, 'That code did not work. Check your phone time is automatic.'));
    }

    const fresh = admin.enabled ? null : generateBackupCodes();
    auth.startSession(req, res, 'ok', admin.id, () => {
      if (usedBackup) {
        const candidate = sha(code);
        const remaining = backupHashes.filter(hash => hash !== candidate);
        run('UPDATE admin SET codes=? WHERE id=?', JSON.stringify(remaining), admin.id);
      } else {
        run('UPDATE admin SET step=? WHERE id=?', matchedStep, admin.id);
      }
      if (fresh) {
        run('UPDATE admin SET enabled=1,codes=? WHERE id=?', JSON.stringify(fresh.hashes), admin.id);
      }
      audit('login');
    });

    if (admin.enabled) return res.redirect('/admin');
    return authPage(req, res, `<h1>Save your backup codes</h1><p>Each works once. They are not shown again.</p><pre>${fresh.codes.join('\n')}</pre><a class="btn" href="/admin">Open dashboard</a>`);
  });

  router.get('/', (req, res, next) => {
    if (req.session?.stage === 'ok') return auth.requireAuth(req, res, () => views.dashboard(req, res));
    if (req.session?.stage !== 'otp' || !req.adminId) {
      return authPage(req, res, `<h1>Admin login</h1><form method="post" action="/admin/login" class="form">${views.hidden(req)}<input name="user" placeholder="Username" aria-label="Username" required><input name="pass" type="password" placeholder="Password" aria-label="Password" required autocomplete="current-password"><button>Log in</button></form>`);
    }
    return next();
  }, async (req, res, next) => {
    try {
      const admin = adminForRequest(req);
      if (!admin) return res.redirect('/admin');
      if (admin.enabled) return authPage(req, res, '<h1>Enter your code</h1>' + codeForm(req));
      let secret = admin.secret;
      if (!secret) {
        secret = createTotpSecret();
        run('UPDATE admin SET secret=? WHERE id=? AND enabled=0', secret, admin.id);
      }
      const image = await qr.toDataURL(`otpauth://totp/Strivex:${encodeURIComponent(admin.user)}?secret=${secret}&issuer=Strivex`);
      return authPage(req, res, `<h1>Set up Google Authenticator</h1><img src="${image}" alt="QR code"><p>Or type this key: <code>${esc(secret)}</code></p>${codeForm(req)}`);
    } catch (error) {
      return next(error);
    }
  });

  router.post('/e/:table', auth.requireAuth, upload.single('image'), csrfGuard, (req, res, next) => {
    const { table } = req.params;
    if (!Object.hasOwn(CMS, table)) return res.sendStatus(404);
    const schema = CMS[table];
    const body = req.body;
    const id = body.id ? Number(body.id) : 0;
    if (body.id && (!Number.isSafeInteger(id) || id < 1)) return res.sendStatus(400);
    const old = id ? get(schema.selectById, id) : null;
    if (id && !old) return res.sendStatus(404);

    if (body.delete) {
      if (old) {
        if (table === 'categories' && old.name === 'Uncategorized') {
          return res.status(400).send('The Uncategorized category is protected.');
        }
        transaction(db, () => {
          if (table === 'categories') {
            run("INSERT OR IGNORE INTO categories(name,position) VALUES('Uncategorized',9999)");
            run('UPDATE products SET category=? WHERE category=?', 'Uncategorized', old.name);
          }
          run(schema.delete, old.id);
          audit(`delete ${table} #${old.id}`);
        });
        if (table === 'products') deleteUpload(old.image);
      }
      return res.redirect('/admin');
    }

    const { value, error } = cmsValues(table, body);
    if (error) return res.status(400).send(error);
    if (table === 'products' && (!value.name || !value.sku || !value.category || String(body.price || '').trim() === '')) {
      return res.status(400).send('Products need a name, SKU, category and price.');
    }
    if (['discount', 'bulk_discount'].some(field => value[field] !== undefined && value[field] > 100)) {
      return res.status(400).send('Discounts must be between 0 and 100.');
    }
    if (table === 'menu' && !/^(\/(?!\/)|https:\/\/)/.test(value.url)) {
      return res.status(400).send('Menu url must start with / or https://');
    }
    if (table === 'products' || table === 'pages') value.slug = slugify(value.slug || value.name || value.title);
    if (!(value.name || value.label || value.title)) return res.status(400).send('Name or title is required.');

    let newImage;
    if (table === 'products') {
      value.image = old?.image || '';
      if (req.file) {
        const extension = imageExtension(req.file.buffer);
        if (!extension) return res.status(400).send('Only JPG, PNG or WEBP.');
        newImage = `${randomHex(12)}.${extension}`;
        value.image = newImage;
        fs.writeFileSync(path.join(config.uploadDir, newImage), req.file.buffer, { flag: 'wx' });
      } else if (body.noimage) {
        value.image = '';
      }
    }

    const values = schema.fields.map(field => value[field]);
    if (table === 'products') values.push(value.image);
    try {
      transaction(db, () => {
        if (old) {
          run(schema.update, ...values, old.id);
        } else {
          run(schema.insert, ...values);
        }
        if (table === 'categories' && old) {
          run('UPDATE products SET category=? WHERE category=?', value.name, old.name);
        }
        audit(`${old ? 'update' : 'add'} ${table}: ${value.name || value.label || value.title}`);
      });
    } catch (error) {
      if (newImage) deleteUpload(newImage);
      if (error.errcode === 2067 || error.code === 'ERR_SQLITE_CONSTRAINT_UNIQUE' || error.code === 'SQLITE_CONSTRAINT_UNIQUE') {
        return res.status(400).send('Not saved: that name or slug already exists.');
      }
      return next(error);
    }
    if (old?.image && old.image !== value.image) deleteUpload(old.image);
    return res.redirect('/admin');
  });

  router.post('/inbox', auth.requireAuth, async (req, res, next) => {
    try {
      const id = Number(req.body.id);
      if (!Number.isSafeInteger(id) || id < 1) return res.sendStatus(400);
      const message = get('SELECT * FROM inbox WHERE id=?', id);
      if (!message) return res.sendStatus(404);
      const status = String(req.body.status || '');
      if (!INBOX_STATUSES.includes(status)) return res.status(400).send('Choose a valid request status.');
      transaction(db, () => {
        run('UPDATE inbox SET status=? WHERE id=?', status, message.id);
        audit(`lead #${message.id} updated`);
      });
      const reply = String(req.body.reply || '').trim();
      if (reply && !await mailer.send(message.email, 'Reply from Strivex', reply)) {
        return res.send('Status saved, but the email was NOT sent. Check SMTP settings and the terminal.');
      }
      return res.redirect('/admin');
    } catch (error) {
      return next(error);
    }
  });

  router.get('/export', auth.requireAuth, (req, res) => {
    const columns = ['id', 'kind', 'name', 'email', 'phone', 'product', 'qty', 'message', 'status', 'created'];
    const rows = all('SELECT * FROM inbox ORDER BY id DESC');
    res.attachment('strivex-leads.csv').send(`\uFEFF${[columns.join(','), ...rows.map(row => columns.map(key => csvCell(row[key])).join(','))].join('\r\n')}`);
  });

  router.post('/password', auth.requireAuth, failureLimit, (req, res) => {
    const admin = adminForRequest(req);
    if (!admin) return res.redirect('/admin');
    const current = String(req.body.current || '');
    const nextPassword = String(req.body.next || '');
    const confirmation = String(req.body.confirm || '');
    if (!verifyPassword(current, admin.pass)) return res.status(400).send('Current password is incorrect.');
    if (nextPassword.length < 16 || nextPassword !== confirmation) {
      return res.status(400).send('Use matching new passwords with at least 16 characters.');
    }
    transaction(db, () => {
      run('UPDATE admin SET pass=? WHERE id=?', hashPassword(nextPassword), admin.id);
      auth.revokeAdminSessions(admin.id);
      audit('admin password changed');
    });
    auth.clearCookie(res, 'sid');
    return res.send('<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>Password updated | Strivex</title><link rel="stylesheet" href="/style.css"></head><body class="admin-shell"><a class="skip-link" href="#main-content">Skip to content</a><main id="main-content"><h1>Password updated</h1><p>Your new admin password is active. Please sign in again.</p><a class="btn" href="/admin">Return to dashboard</a></main></body></html>');
  });

  router.post('/auth/rotate', auth.requireAuth, (req, res) => {
    const admin = adminForRequest(req);
    if (!admin) return res.redirect('/admin');
    if (!verifyPassword(String(req.body.password || ''), admin.pass)) {
      return res.status(401).send('Re-authentication failed.');
    }
    const code = String(req.body.code || '').replace(/\s/g, '').toLowerCase();
    const now = Math.floor(Date.now() / 30_000);
    let validTotp = null;
    try {
      validTotp = matchingTotpStep(admin.secret, code, now, admin.step);
    } catch (error) {
      if (!(error instanceof TypeError)) return res.status(500).send('Something went wrong.');
    }
    let backupHashes;
    try {
      backupHashes = JSON.parse(admin.codes || '[]');
      if (!Array.isArray(backupHashes)) throw new TypeError('Invalid backup-code state.');
    } catch {
      return res.status(500).send('Authenticator state is unavailable. Contact the site administrator.');
    }
    const validBackup = admin.enabled && matchesBackupCode(code, backupHashes);
    if (validTotp === null && !validBackup) return res.status(401).send('Re-authentication failed.');

    transaction(db, () => {
      run('UPDATE admin SET secret=NULL,enabled=0,codes=?,step=0 WHERE id=?', '[]', admin.id);
      auth.revokeAdminSessions(admin.id);
      audit('authenticator rotated; re-enrollment required');
    });
    auth.clearCookie(res, 'sid');
    return views.viewAdmin(req, res, '<h1>Authenticator reset</h1><p>Your sessions have been revoked. Sign in again, scan the new authenticator key, and save the new backup codes.</p><a class="btn" href="/admin">Continue to sign in</a>');
  });

  router.post('/media/cleanup', auth.requireAuth, (req, res) => {
    const used = new Set(all("SELECT image FROM products WHERE image IS NOT NULL AND image<>''").map(row => row.image));
    let removed = 0;
    for (const name of fs.readdirSync(config.uploadDir)) {
      if (!used.has(name)) {
        const file = path.join(config.uploadDir, name);
        if (fs.statSync(file).isFile()) {
          fs.rmSync(file);
          removed += 1;
        }
      }
    }
    audit(`media cleanup: removed ${removed} unused file(s)`);
    return res.redirect('/admin');
  });

  router.post('/logout', auth.requireAuth, (req, res) => {
    auth.endSession(req);
    auth.clearCookie(res, 'sid');
    return res.redirect('/admin');
  });

  return router;
}

module.exports = { createAdminRouter };
