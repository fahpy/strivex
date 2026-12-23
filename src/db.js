'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');

const randomHex = bytes => crypto.randomBytes(bytes).toString('hex');
const hashPassword = (password, salt = randomHex(16)) =>
  `${salt}:${crypto.scryptSync(password, salt, 64).toString('hex')}`;

function createDatabase(dbPath) {
  const db = new DatabaseSync(dbPath);
  db.exec('PRAGMA foreign_keys = ON');
  db.exec('PRAGMA journal_mode = WAL');
  db.exec('PRAGMA busy_timeout = 5000');
  return db;
}

const transaction = (db, work) => {
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = work();
    db.exec('COMMIT');
    return result;
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
};

function initializeDatabase(db, config, logger = console) {
  const run = (sql, ...args) => db.prepare(sql).run(...args);
  const get = (sql, ...args) => db.prepare(sql).get(...args);
  let createdAdmin;

  transaction(db, () => {
    db.exec(`
      CREATE TABLE IF NOT EXISTS admin(
        id INTEGER PRIMARY KEY,
        user TEXT UNIQUE,
        pass TEXT,
        secret TEXT,
        enabled INTEGER DEFAULT 0,
        codes TEXT DEFAULT '[]',
        step INTEGER DEFAULT 0
      );
      CREATE TABLE IF NOT EXISTS sessions(
        id TEXT PRIMARY KEY,
        admin_id INTEGER NOT NULL REFERENCES admin(id) ON DELETE CASCADE,
        stage TEXT NOT NULL,
        expires INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS admin_attempts(
        bucket TEXT PRIMARY KEY,
        attempted INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS admin_attempts_attempted_idx ON admin_attempts(attempted);
      CREATE TABLE IF NOT EXISTS products(
        id INTEGER PRIMARY KEY,name TEXT,slug TEXT UNIQUE,sku TEXT,category TEXT,colors TEXT,
        price REAL,discount REAL,stock INTEGER,bulk_min INTEGER,bulk_discount REAL,
        b2c INTEGER,b2b INTEGER,can_order INTEGER,featured INTEGER,description TEXT,image TEXT,position INTEGER
      );
      CREATE TABLE IF NOT EXISTS categories(id INTEGER PRIMARY KEY,name TEXT UNIQUE,position INTEGER);
      CREATE TABLE IF NOT EXISTS menu(id INTEGER PRIMARY KEY,label TEXT,url TEXT,place TEXT,position INTEGER);
      CREATE TABLE IF NOT EXISTS pages(id INTEGER PRIMARY KEY,slug TEXT UNIQUE,title TEXT,meta TEXT,body TEXT,position INTEGER);
      CREATE TABLE IF NOT EXISTS inbox(
        id INTEGER PRIMARY KEY,kind TEXT,name TEXT,email TEXT,phone TEXT,product TEXT,qty INTEGER,
        message TEXT,status TEXT DEFAULT 'new',created TEXT DEFAULT CURRENT_TIMESTAMP,submission_token TEXT
      );
      CREATE TABLE IF NOT EXISTS audit(id INTEGER PRIMARY KEY,at TEXT DEFAULT CURRENT_TIMESTAMP,action TEXT);
    `);

    const sessionColumns = db.prepare('PRAGMA table_info(sessions)').all().map(row => row.name);
    if (!sessionColumns.includes('admin_id')) {
      db.exec('ALTER TABLE sessions ADD COLUMN admin_id INTEGER REFERENCES admin(id) ON DELETE CASCADE');
      db.exec('DELETE FROM sessions');
    }
    const inboxColumns = db.prepare('PRAGMA table_info(inbox)').all().map(row => row.name);
    if (!inboxColumns.includes('submission_token')) {
      db.exec('ALTER TABLE inbox ADD COLUMN submission_token TEXT');
    }
    db.exec('CREATE UNIQUE INDEX IF NOT EXISTS inbox_submission_token_idx ON inbox(submission_token) WHERE submission_token IS NOT NULL');

    if (!get('SELECT id FROM admin LIMIT 1')) {
      const password = config.adminPass || randomHex(8);
      run('INSERT INTO admin(user,pass) VALUES(?,?)', config.adminUser, hashPassword(password));
      createdAdmin = { user: config.adminUser, password: config.adminPass ? null : password };
    }

    if (!get('SELECT id FROM categories LIMIT 1')) {
      ['Soccer Grip', 'Performance', 'Training'].forEach((name, position) => {
        run('INSERT INTO categories(name,position) VALUES(?,?)', name, position);
      });
      [
        ['Strivex Grip Pro', 'Soccer Grip', 'Red, Black, Grey', 12, 60],
        ['Strivex Arch Run', 'Performance', 'Black, Grey', 9, 80],
        ['Strivex Squad Trainer', 'Training', 'Red, Black', 7, 8]
      ].forEach(([name, category, colors, price, stock], position) => {
        run(
          "INSERT INTO products(name,slug,sku,category,colors,price,discount,stock,bulk_min,bulk_discount,b2c,b2b,can_order,featured,description,image,position) VALUES(?,?,?,?,?,?,0,?,50,15,1,1,1,1,?,'',?)",
          name, name.toLowerCase().replaceAll(' ', '-'), `STX-00${position + 1}`,
          category, colors, price, stock, 'Sample product. Edit name, price, stock and photo in the admin.', position
        );
      });
      [
        ['Home', '/'], ['Products', '/products'], ['About', '/about'], ['Vision', '/vision'],
        ['Partnership', '/partnership'], ['Custom order', '/order'], ['Contact', '/contact']
      ].forEach(([label, url], position) => {
        run('INSERT INTO menu(label,url,place,position) VALUES(?,?,?,?)', label, url, 'header', position);
        if (position > 3) {
          run('INSERT INTO menu(label,url,place,position) VALUES(?,?,?,?)', label, url, 'footer', position);
        }
      });
    }
  });

  if (createdAdmin) {
    if (createdAdmin.password) {
      logger.log(`\n=== ADMIN LOGIN (shown once; save this password) ===\nUsername: ${createdAdmin.user}\nPassword: ${createdAdmin.password}\n`);
    } else {
      logger.log(`\nAdmin account created for ${createdAdmin.user}. Password was read from ADMIN_PASS.\n`);
    }
  }
  return { createdAdmin };
}

function ensureUploadDirectory(uploadDir) {
  fs.mkdirSync(uploadDir, { recursive: true });
}

module.exports = { createDatabase, ensureUploadDirectory, initializeDatabase, transaction, hashPassword };
