'use strict';

const crypto = require('node:crypto');
const path = require('node:path');
const express = require('express');
const helmet = require('helmet');
const QR = require('qrcode');
const { readConfig } = require('./src/config');
const { createDatabase, ensureUploadDirectory, initializeDatabase } = require('./src/db');
const { createAuth } = require('./src/auth');
const { createMailer } = require('./src/mailer');
const { createViews } = require('./src/views');
const { createStorefrontRouter } = require('./src/routes/storefront');
const { createAdminRouter } = require('./src/routes/admin');

function createApp(config, db, logger = console) {
  const app = express();
  const auth = createAuth({ db, config });
  const views = createViews({ db, config });
  const mailer = createMailer(config, logger);

  app.set('trust proxy', config.trustProxy);
  app.use((req, res, next) => {
    req.requestId = crypto.randomUUID();
    res.setHeader('X-Request-Id', req.requestId);
    if (req.path === '/admin' || req.path.startsWith('/admin/')) {
      res.setHeader('Cache-Control', 'no-store');
    }
    next();
  });
  app.use(helmet({
    contentSecurityPolicy: {
      directives: {
        imgSrc: ["'self'", 'data:'],
        styleSrc: ["'self'", 'https://fonts.googleapis.com'],
        fontSrc: ["'self'", 'https://fonts.gstatic.com', 'data:'],
        upgradeInsecureRequests: config.production ? [] : null
      }
    },
    hsts: config.production
  }));
  app.use(express.static(path.join(__dirname, 'public')));
  app.use('/uploads', (req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    next();
  }, express.static(config.uploadDir, { dotfiles: 'deny' }));
  app.use(express.urlencoded({ extended: false, limit: '100kb' }));
  app.use(auth.sessionMiddleware);
  const csrfGuard = (req, res, next) => {
    const submitted = String(req.body?._csrf || '');
    const token = String(req.csrf || '');
    const equal = /^[a-f0-9]{48}$/.test(submitted) && /^[a-f0-9]{48}$/.test(token)
      && crypto.timingSafeEqual(Buffer.from(submitted), Buffer.from(token));
    if (!equal) return res.status(403).send('Form expired. Go back, refresh and try again.');
    return next();
  };
  app.use((req, res, next) => {
    if (!['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method)) return next();
    const origin = req.get('origin');
    const fetchSite = req.get('sec-fetch-site');
    if (origin !== config.origin || (fetchSite && fetchSite !== 'same-origin')) {
      return res.status(403).send('Request origin rejected.');
    }
    if (req.is('multipart/form-data')) return next();
    return csrfGuard(req, res, next);
  });
  app.get('/health', (req, res) => {
    try {
      db.prepare('SELECT 1 AS ok').get();
      return res.json({ status: 'ok', requestId: req.requestId });
    } catch (error) {
      logger.error(JSON.stringify({
        level: 'error', event: 'health_check_failed', requestId: req.requestId, errorCode: error.code || null
      }));
      return res.status(503).json({ status: 'unavailable', requestId: req.requestId });
    }
  });

  app.use('/', createStorefrontRouter({ db, config, views, mailer }));
  app.use('/admin', (req, res, next) => {
    res.setHeader('Cache-Control', 'no-store');
    next();
  }, createAdminRouter({ db, config, auth, views, mailer, qr: QR, csrfGuard }));
  app.use((req, res) => {
    res.status(404);
    views.page(req, res, {
      title: 'Page not found',
      desc: 'Not found',
      noindex: true,
      body: '<h1>Page not found</h1><a class="btn" href="/">Go home</a>'
    });
  });
  app.use((error, req, res, next) => {
    if (res.headersSent) return next(error);
    logger.error(JSON.stringify({
      level: 'error',
      event: 'request_failed',
      requestId: req.requestId,
      method: req.method,
      path: req.path,
      errorName: error.name || 'Error',
      errorCode: error.code || null
    }));
    const status = error.code === 'LIMIT_FILE_SIZE' || error.status === 413 ? 413 : 500;
    return res.status(status).send(status === 413 ? 'Photo is over 3 MB.' : 'Something went wrong.');
  });
  return app;
}

function start({ init = false, logger = console } = {}) {
  const config = readConfig();
  ensureUploadDirectory(config.uploadDir);
  const db = createDatabase(config.dbPath);
  initializeDatabase(db, config, logger);
  if (init) {
    db.close();
    logger.log(JSON.stringify({ level: 'info', event: 'database_initialized', dbPath: config.dbPath }));
    return null;
  }

  if (process.env.NODE_ENV === undefined) {
    logger.warn(JSON.stringify({
      level: 'warn',
      event: 'implicit_development_mode',
      host: config.host,
      message: 'NODE_ENV is unset; development cookie policy is active on the configured bind address.'
    }));
  }

  const app = createApp(config, db, logger);
  const server = app.listen(config.port, config.host, () => {
    logger.log(JSON.stringify({
      level: 'info', event: 'server_listening', host: config.host, port: config.port, site: config.site
    }));
  });
  let stopping = false;
  const shutdown = signal => {
    if (stopping) return;
    stopping = true;
    logger.log(JSON.stringify({ level: 'info', event: 'shutdown_started', signal }));
    const forceClose = setTimeout(() => {
      logger.error(JSON.stringify({ level: 'error', event: 'shutdown_timeout', signal }));
      server.closeAllConnections();
    }, 10_000);
    forceClose.unref();
    server.close(error => {
      clearTimeout(forceClose);
      if (error) {
        logger.error(JSON.stringify({ level: 'error', event: 'server_close_failed', signal, errorCode: error.code || null }));
        process.exitCode = 1;
      }
      try {
        db.close();
      } catch (closeError) {
        logger.error(JSON.stringify({ level: 'error', event: 'database_close_failed', errorCode: closeError.code || null }));
        process.exitCode = 1;
      }
    });
    server.closeIdleConnections();
  };
  process.once('SIGINT', () => shutdown('SIGINT'));
  process.once('SIGTERM', () => shutdown('SIGTERM'));
  server.on('error', error => {
    logger.error(JSON.stringify({ level: 'error', event: 'server_error', errorCode: error.code || null }));
    if (server.listening) shutdown('server_error');
    else {
      db.close();
      process.exitCode = 1;
    }
  });
  return server;
}

if (require.main === module) start({ init: process.argv.includes('--init') });

module.exports = { createApp, start };
