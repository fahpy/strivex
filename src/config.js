'use strict';

const path = require('node:path');

function readConfig(env = process.env) {
  const port = env.PORT === undefined ? 3000 : Number(env.PORT);
  const nodeEnv = env.NODE_ENV || 'development';
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error('PORT must be an integer between 1 and 65535.');
  }
  if (!['development', 'production', 'test'].includes(nodeEnv)) {
    throw new Error('NODE_ENV must be development, production or test.');
  }

  const site = (env.SITE_URL || `http://localhost:${port}`).replace(/\/+$/, '');
  let siteUrl;
  try {
    siteUrl = new URL(site);
  } catch {
    throw new Error('SITE_URL must be an absolute HTTP or HTTPS URL.');
  }
  if (!['http:', 'https:'].includes(siteUrl.protocol) || siteUrl.pathname !== '/'
    || siteUrl.search || siteUrl.hash || siteUrl.username || siteUrl.password) {
    throw new Error('SITE_URL must be an HTTP or HTTPS origin without credentials, path, query or fragment.');
  }
  if (nodeEnv === 'production' && siteUrl.protocol !== 'https:') {
    throw new Error('Set SITE_URL to the public HTTPS address before starting in production.');
  }
  if (nodeEnv === 'production' && !env.ADMIN_PASS) {
    throw new Error('Set ADMIN_PASS before starting Strivex in production.');
  }
  if (env.ADMIN_PASS && env.ADMIN_PASS.length < 16) {
    throw new Error('ADMIN_PASS must be at least 16 characters.');
  }

  const smtpPort = env.SMTP_PORT === undefined ? 587 : Number(env.SMTP_PORT);
  if (!Number.isInteger(smtpPort) || smtpPort < 1 || smtpPort > 65535) {
    throw new Error('SMTP_PORT must be an integer between 1 and 65535.');
  }
  if ((env.SMTP_USER && !env.SMTP_PASS) || (!env.SMTP_USER && env.SMTP_PASS)) {
    throw new Error('Set both SMTP_USER and SMTP_PASS, or leave both blank.');
  }
  if ((env.SMTP_USER || env.SMTP_PASS) && !env.SMTP_HOST) {
    throw new Error('Set SMTP_HOST when SMTP credentials are configured.');
  }

  return Object.freeze({
    port,
    nodeEnv,
    production: nodeEnv === 'production',
    site,
    origin: siteUrl.origin,
    host: env.HOST || (nodeEnv === 'production' ? '0.0.0.0' : '127.0.0.1'),
    trustProxy: env.TRUST_PROXY || false,
    dbPath: path.resolve(env.DB_PATH || path.join(__dirname, '..', 'strivex.db')),
    uploadDir: path.resolve(env.UPLOAD_DIR || path.join(__dirname, '..', 'uploads')),
    adminUser: env.ADMIN_USER || 'admin',
    adminPass: env.ADMIN_PASS || '',
    notifyEmail: env.NOTIFY_EMAIL || '',
    smtp: {
      host: env.SMTP_HOST || '',
      port: smtpPort,
      user: env.SMTP_USER || '',
      pass: env.SMTP_PASS || '',
      from: env.SMTP_FROM || ''
    }
  });
}

module.exports = { readConfig };
