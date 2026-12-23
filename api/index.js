'use strict';
const { createApp } = require('../server');
const { readConfig } = require('../src/config');
const { createDatabase, ensureUploadDirectory, initializeDatabase } = require('../src/db');

let app;
let ready = false;

module.exports = async (req, res) => {
  if (!app) {
    const config = readConfig();
    const db = createDatabase(config);
    ensureUploadDirectory(config);
    if (typeof initializeDatabase === 'function') await initializeDatabase(db, config);
    app = createApp(config, db);
    ready = true;
  }
  return app(req, res);
};