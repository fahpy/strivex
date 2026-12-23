'use strict';

const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { after, test } = require('node:test');
const {
  cookieOptions, createAuth, createTotpSecret, decodeBase32, hashPassword, sha, totp, verifyPassword
} = require('../src/auth');
const { createDatabase } = require('../src/db');
const { readConfig } = require('../src/config');
const { cleanHeader } = require('../src/mailer');

const project = path.resolve(__dirname, '..');
const testRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'strivex-security-'));
const dbPath = path.join(testRoot, 'test.db');
const uploadDir = path.join(testRoot, 'uploads');
const password = 'TestAdminPassword!2026';
const originHost = '127.0.0.1';
let child;
let output = '';

function openPort() {
  return new Promise((resolve, reject) => {
    const listener = net.createServer();
    listener.once('error', reject);
    listener.listen(0, originHost, () => {
      const { port } = listener.address();
      listener.close(error => error ? reject(error) : resolve(port));
    });
  });
}

async function waitForHealth(url) {
  for (let attempt = 0; attempt < 60; attempt += 1) {
    if (child.exitCode !== null) throw new Error(`Test server exited early:\n${output}`);
    try {
      const response = await fetch(`${url}/health`, { signal: AbortSignal.timeout(500) });
      if (response.ok) return;
    } catch {}
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  throw new Error(`Test server did not become ready:\n${output}`);
}

class Client {
  constructor(origin, forwardedFor = '198.51.100.10') {
    this.origin = origin;
    this.forwardedFor = forwardedFor;
    this.cookies = new Map();
  }

  cookieHeader() {
    return [...this.cookies.entries()].map(([key, value]) => `${key}=${value}`).join('; ');
  }

  async request(route, options = {}) {
    const headers = new Headers(options.headers || {});
    if (this.cookies.size) headers.set('cookie', this.cookieHeader());
    if (this.forwardedFor) headers.set('x-forwarded-for', this.forwardedFor);
    if (options.method && options.method !== 'GET') {
      if (!headers.has('origin')) headers.set('origin', this.origin);
      if (!headers.has('sec-fetch-site')) headers.set('sec-fetch-site', 'same-origin');
    }
    const response = await fetch(`${this.origin}${route}`, {
      ...options,
      headers,
      redirect: 'manual'
    });
    for (const value of response.headers.getSetCookie()) {
      const pair = value.split(';', 1)[0];
      const separator = pair.indexOf('=');
      const key = pair.slice(0, separator);
      const cookieValue = pair.slice(separator + 1);
      if (/max-age=0/i.test(value) || /expires=Thu, 01 Jan 1970/i.test(value)) this.cookies.delete(key);
      else this.cookies.set(key, cookieValue);
    }
    return response;
  }

  async get(route) {
    return this.request(route);
  }

  async post(route, values, extraHeaders = {}) {
    const headers = new Headers(extraHeaders);
    if (!(values instanceof FormData)) headers.set('content-type', 'application/x-www-form-urlencoded');
    const body = values instanceof FormData ? values : new URLSearchParams(values);
    return this.request(route, { method: 'POST', headers, body });
  }
}

function csrfFrom(html) {
  const token = html.match(/name="_csrf" value="([a-f0-9]{48})"/)?.[1];
  assert.ok(token, 'CSRF token should be rendered in the form');
  return token;
}

function storeSession(db, adminId, stage = 'ok') {
  const raw = crypto.randomBytes(32).toString('hex');
  db.prepare('INSERT INTO sessions(id,admin_id,stage,expires) VALUES(?,?,?,?)')
    .run(sha(raw), adminId, stage, Date.now() + 60_000);
  return raw;
}

after(async () => {
  if (child && child.exitCode === null) {
    child.kill('SIGTERM');
    await new Promise(resolve => {
      const timer = setTimeout(resolve, 3000);
      child.once('exit', () => {
        clearTimeout(timer);
        resolve();
      });
    });
  }
  fs.rmSync(testRoot, { recursive: true, force: true });
});

test('validates security configuration and exact cookie policy', () => {
  assert.throws(() => decodeBase32('INVALID!'));
  assert.throws(() => readConfig({
    NODE_ENV: 'production',
    SITE_URL: 'http://strivex.example',
    ADMIN_PASS: password
  }), /HTTPS/);
  const production = readConfig({
    NODE_ENV: 'production',
    SITE_URL: 'https://strivex.example',
    ADMIN_PASS: password
  });
  assert.deepEqual(cookieOptions(production), {
    httpOnly: true, sameSite: 'strict', secure: true, path: '/'
  });
  const calls = [];
  const response = {
    cookie: (...args) => calls.push(['set', ...args]),
    clearCookie: (...args) => calls.push(['clear', ...args])
  };
  const auth = createAuth({ db: {}, config: production });
  auth.setCookie(response, 'sid', 'opaque', 1000);
  auth.clearCookie(response, 'sid');
  assert.deepEqual(calls[0][3], { ...cookieOptions(production), maxAge: 1000 });
  assert.deepEqual(calls[1][2], cookieOptions(production));
  assert.equal(cleanHeader('alert\r\nBcc: victim@example.test'), 'alertBcc: victim@example.test');
});

test('security and auth integration contracts', { timeout: 120_000 }, async t => {
  const port = await openPort();
  const origin = `http://${originHost}:${port}`;
  child = spawn(process.execPath, ['server.js'], {
    cwd: project,
    env: {
      ...process.env,
      NODE_ENV: 'test',
      HOST: originHost,
      PORT: String(port),
      SITE_URL: origin,
      DB_PATH: dbPath,
      UPLOAD_DIR: uploadDir,
      ADMIN_USER: 'test-admin',
      ADMIN_PASS: password,
      TRUST_PROXY: 'loopback',
      SMTP_HOST: '',
      SMTP_USER: '',
      SMTP_PASS: ''
    },
    stdio: ['ignore', 'pipe', 'pipe']
  });
  child.stdout.on('data', chunk => { output += chunk.toString(); });
  child.stderr.on('data', chunk => { output += chunk.toString(); });
  await waitForHealth(origin);

  const db = createDatabase(dbPath);
  t.after(() => db.close());
  assert.equal(db.prepare('PRAGMA foreign_keys').get().foreign_keys, 1);
  assert.equal(db.prepare('PRAGMA journal_mode').get().journal_mode, 'wal');
  assert.equal(db.prepare('PRAGMA busy_timeout').get().timeout, 5000);

  await t.test('rejects unauthenticated admin access and cross-origin state changes', async () => {
    const client = new Client(origin, '198.51.100.10');
    const loginPage = await client.get('/admin');
    const html = await loginPage.text();
    const csrf = csrfFrom(html);
    assert.equal(loginPage.status, 200);
    assert.equal(loginPage.headers.get('cache-control'), 'no-store');

    const exportResponse = await client.get('/admin/export');
    assert.equal(exportResponse.status, 302);
    const idor = await client.post('/admin/e/products', { _csrf: csrf });
    assert.equal(idor.status, 302);

    const badOrigin = await client.post('/admin/login', { _csrf: csrf, user: 'test-admin', pass: password }, {
      origin: 'https://attacker.example'
    });
    assert.equal(badOrigin.status, 403);
    const badFetchSite = await client.post('/admin/login', { _csrf: csrf, user: 'test-admin', pass: password }, {
      'sec-fetch-site': 'cross-site'
    });
    assert.equal(badFetchSite.status, 403);
    const missingCsrf = await client.post('/admin/login', { user: 'test-admin', pass: password });
    assert.equal(missingCsrf.status, 403);
    assert.match(client.cookieHeader(), /(?:^|;\s*)t=/);
  });

  const owner = new Client(origin, '198.51.100.10');
  const loginPage = await owner.get('/admin');
  const login = await owner.post('/admin/login', {
    _csrf: csrfFrom(await loginPage.text()),
    user: 'test-admin',
    pass: password
  });
  assert.equal(login.status, 302);
  assert.match(login.headers.get('set-cookie'), /HttpOnly/);
  assert.match(login.headers.get('set-cookie'), /SameSite=Strict/i);
  assert.match(login.headers.get('set-cookie'), /Path=\//i);
  assert.doesNotMatch(login.headers.get('set-cookie'), /Secure/i);
  const setupPage = await owner.get('/admin');
  assert.equal(setupPage.status, 200);
  const setupHtml = await setupPage.text();
  const originalSecret = setupHtml.match(/<code>([A-Z2-7]+)<\/code>/)?.[1];
  assert.ok(originalSecret, 'first authenticated session should present a valid TOTP secret');
  assert.doesNotThrow(() => require('../src/auth').decodeBase32(originalSecret));

  const setupOtp = await owner.post('/admin/otp', {
    _csrf: csrfFrom(setupHtml),
    code: totp(originalSecret, Math.floor(Date.now() / 30_000))
  });
  assert.equal(setupOtp.status, 200);
  assert.equal(setupOtp.headers.get('cache-control'), 'no-store');
  const backupHtml = await setupOtp.text();
  const backupCodes = backupHtml.match(/<pre>([\s\S]+?)<\/pre>/)?.[1].trim().split('\n');
  assert.equal(backupCodes?.length, 8);

  const dashboard = await owner.get('/admin');
  const dashboardHtml = await dashboard.text();
  assert.equal(dashboard.status, 200);
  assert.match(dashboardHtml, /Rotate authenticator/);

  await t.test('creates CMS records through fixed allowlisted queries', async () => {
    const form = {
      _csrf: csrfFrom(dashboardHtml),
      id: '',
      name: 'Temporary integration sock',
      slug: 'temporary-integration-sock',
      sku: 'TEST-CMS-001',
      category: 'Soccer Grip',
      colors: 'Black',
      price: '12',
      discount: '0',
      stock: '25',
      bulk_min: '50',
      bulk_discount: '15',
      b2c: '1',
      b2b: '1',
      can_order: '1',
      featured: '0',
      description: 'Temporary test record',
      position: '20'
    };
    const created = await owner.post('/admin/e/products', form);
    assert.equal(created.status, 302);
    assert.equal(db.prepare('SELECT name FROM products WHERE sku=?').get('TEST-CMS-001').name, form.name);
    const auditCount = db.prepare('SELECT count(*) AS count FROM audit').get().count;
    const duplicate = await owner.post('/admin/e/products', form);
    assert.equal(duplicate.status, 400);
    assert.equal(db.prepare('SELECT count(*) AS count FROM audit').get().count, auditCount);
  });

  await t.test('rejects invalid upload magic bytes and serves uploads with nosniff', async () => {
    const form = new FormData();
    form.set('_csrf', csrfFrom(dashboardHtml));
    form.set('id', '');
    form.set('name', 'Rejected image');
    form.set('slug', 'rejected-image');
    form.set('sku', 'REJECT-IMAGE');
    form.set('category', 'Soccer Grip');
    form.set('colors', 'Black');
    form.set('price', '10');
    form.set('discount', '0');
    form.set('stock', '1');
    form.set('bulk_min', '50');
    form.set('bulk_discount', '15');
    form.set('position', '1');
    form.set('image', new Blob(['not an image']), 'fake.png');
    const rejected = await owner.post('/admin/e/products', form);
    assert.equal(rejected.status, 400);
    assert.match(await rejected.text(), /Only JPG, PNG or WEBP/);
    const asset = await owner.get('/uploads/not-present.svg');
    assert.equal(asset.headers.get('x-content-type-options'), 'nosniff');
  });

  await t.test('deduplicates public submissions and escapes CSV formulas deterministically', async () => {
    const tokenOne = 'a'.repeat(48);
    const tokenTwo = 'b'.repeat(48);
    const values = token => ({
      _csrf: csrfFrom(dashboardHtml),
      _submission: token,
      kind: 'Contact',
      name: '=2+2',
      email: 'formula@example.test',
      phone: '',
      product: '',
      qty: '',
      message: 'CSV formula test',
      website: ''
    });
    assert.equal((await owner.post('/submit', values(tokenOne))).status, 200);
    assert.equal((await owner.post('/submit', values(tokenOne))).status, 200);
    const second = values(tokenTwo);
    second.name = '+3+4';
    assert.equal((await owner.post('/submit', second)).status, 200);
    assert.equal(db.prepare('SELECT count(*) AS count FROM inbox WHERE submission_token=?').get(sha(tokenOne)).count, 1);
    db.prepare('INSERT INTO inbox(kind,name,email,qty,message) VALUES(?,?,?,?,?)')
      .run('Contact', '  =SUM(1,1)', 'spaced-formula@example.test', 0, 'CSV whitespace formula test');

    const csvResponse = await owner.get('/admin/export');
    assert.equal(csvResponse.status, 200);
    const bytes = Buffer.from(await csvResponse.arrayBuffer());
    assert.deepEqual([...bytes.subarray(0, 3)], [0xef, 0xbb, 0xbf]);
    const csv = bytes.subarray(3).toString('utf8');
    const rows = csv.split('\r\n');
    assert.match(rows[1], /"'  =SUM\(1,1\)"/);
    assert.match(rows[2], /"'\+3\+4"/);
    assert.match(rows[3], /"'=2\+2"/);
  });

  await t.test('scopes OTP and password updates to the session admin row', async () => {
    const otherHash = hashPassword('OtherAdminPassword!2026');
    const other = db.prepare('INSERT INTO admin(user,pass,secret,enabled,codes,step) VALUES(?,?,?,?,?,?)')
      .run('other-admin', otherHash, createTotpSecret(), 1, '[]', 0);
    const otherId = Number(other.lastInsertRowid);

    const pending = new Client(origin, '198.51.100.21');
    await pending.get('/admin');
    pending.cookies.set('sid', storeSession(db, otherId, 'otp'));
    const pendingResponse = await pending.post('/admin/otp', {
      _csrf: pending.cookies.get('t'),
      code: totp(originalSecret, Math.floor(Date.now() / 30_000) + 1)
    });
    assert.equal(pendingResponse.status, 401);

    const otherClient = new Client(origin, '198.51.100.22');
    await otherClient.get('/admin');
    otherClient.cookies.set('sid', storeSession(db, otherId));
    const changed = await otherClient.post('/admin/password', {
      _csrf: otherClient.cookies.get('t'),
      current: 'OtherAdminPassword!2026',
      next: 'OtherAdminChanged!2026',
      confirm: 'OtherAdminChanged!2026'
    });
    assert.equal(changed.status, 200);
    assert.equal(changed.headers.get('cache-control'), 'no-store');
    const accounts = db.prepare('SELECT id,pass FROM admin ORDER BY id').all();
    assert.equal(verifyPassword(password, accounts[0].pass), true);
    assert.equal(verifyPassword('OtherAdminChanged!2026', accounts[1].pass), true);
    assert.equal(db.prepare('SELECT count(*) AS count FROM sessions WHERE admin_id=?').get(otherId).count, 0);
  });

  await t.test('consumes backup code and re-authenticates authenticator rotation', async () => {
    const backupLogin = new Client(origin, '198.51.100.30');
    const first = await backupLogin.get('/admin');
    const passwordStep = await backupLogin.post('/admin/login', {
      _csrf: csrfFrom(await first.text()),
      user: 'test-admin',
      pass: password
    });
    assert.equal(passwordStep.status, 302);
    const otpPage = await backupLogin.get('/admin');
    const otpHtml = await otpPage.text();
    const otp = await backupLogin.post('/admin/otp', {
      _csrf: csrfFrom(otpHtml),
      code: backupCodes[0]
    });
    assert.equal(otp.status, 302);
    assert.equal(db.prepare('SELECT count(*) AS count FROM admin WHERE id=1 AND codes LIKE ?').get(`%${sha(backupCodes[0])}%`).count, 0);

    const currentDashboard = await backupLogin.get('/admin');
    const rotateResponse = await backupLogin.post('/admin/auth/rotate', {
      _csrf: csrfFrom(await currentDashboard.text()),
      password,
      code: totp(originalSecret, Math.floor(Date.now() / 30_000) + 1)
    });
    assert.equal(rotateResponse.status, 200);
    const clearedSession = rotateResponse.headers.getSetCookie().find(value => value.startsWith('sid='));
    assert.match(clearedSession, /HttpOnly/);
    assert.match(clearedSession, /SameSite=Strict/i);
    assert.match(clearedSession, /Path=\//i);
    const state = db.prepare('SELECT secret,enabled,codes FROM admin WHERE id=1').get();
    assert.equal(state.secret, null);
    assert.equal(state.enabled, 0);
    assert.equal(JSON.parse(state.codes).length, 0);
    assert.equal(db.prepare('SELECT count(*) AS count FROM sessions WHERE admin_id=1').get().count, 0);

    const reauth = new Client(origin, '198.51.100.31');
    const page = await reauth.get('/admin');
    const loginAgain = await reauth.post('/admin/login', {
      _csrf: csrfFrom(await page.text()),
      user: 'test-admin',
      pass: password
    });
    assert.equal(loginAgain.status, 302);
    const reenrollment = await reauth.get('/admin');
    const reenrollmentHtml = await reenrollment.text();
    const newSecret = reenrollmentHtml.match(/<code>([A-Z2-7]+)<\/code>/)?.[1];
    assert.ok(newSecret);
    assert.notEqual(newSecret, originalSecret);
    const newOtp = await reauth.post('/admin/otp', {
      _csrf: csrfFrom(reenrollmentHtml),
      code: totp(newSecret, Math.floor(Date.now() / 30_000))
    });
    assert.equal(newOtp.status, 200);
    const newBackups = (await newOtp.text()).match(/<pre>([\s\S]+?)<\/pre>/)?.[1].trim().split('\n');
    assert.equal(newBackups.length, 8);
    assert.notDeepEqual(newBackups, backupCodes);
  });

  await t.test('health route reports database readiness', async () => {
    const response = await owner.get('/health');
    assert.equal(response.status, 200);
    assert.equal((await response.json()).status, 'ok');
    assert.ok(response.headers.get('x-request-id'));
  });
});
