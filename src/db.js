'use strict';
/**
 * Database layer.
 *
 * Production (cloud): PostgreSQL through DATABASE_URL
 *   - Render Postgres / Neon / Supabase / AWS RDS all work with the same URL.
 * Local / demo fallback: a JSON file store, so the project runs anywhere
 *   with zero setup (used automatically when DATABASE_URL is not set).
 *
 * Both backends expose the exact same async interface, so the rest of the
 * application never needs to know which database is underneath. This is the
 * "stateless app + managed cloud database" pattern that lets the web tier
 * scale horizontally behind a load balancer.
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const DATABASE_URL = process.env.DATABASE_URL || '';
// Serverless platforms (Vercel / Netlify Functions / AWS Lambda) have a
// read-only project filesystem; only /tmp is writable. The JSON demo store
// therefore defaults to /tmp there. Production should set DATABASE_URL to a
// managed PostgreSQL instance so data survives instance restarts.
const IS_SERVERLESS = Boolean(
  process.env.VERCEL || process.env.NETLIFY || process.env.AWS_LAMBDA_FUNCTION_NAME
);
const DATA_FILE = process.env.DATA_FILE
  || (IS_SERVERLESS ? '/tmp/cloudscale-data.json' : path.join(__dirname, '..', 'data.json'));

function id() {
  return crypto.randomUUID();
}

/* ---------------- PostgreSQL backend ---------------- */
class PostgresStore {
  constructor(url) {
    const { Pool } = require('pg');
    const needsSsl = /sslmode=require|neon\.tech|supabase|render\.com/.test(url);
    this.pool = new Pool({
      connectionString: url,
      ssl: needsSsl ? { rejectUnauthorized: false } : undefined,
      max: Number(process.env.DB_POOL_MAX || 10),
    });
    this.kind = 'PostgreSQL (cloud)';
  }

  async init() {
    await this.pool.query(`
      CREATE TABLE IF NOT EXISTS users (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        email TEXT UNIQUE NOT NULL,
        password_hash TEXT NOT NULL,
        created_at TIMESTAMPTZ NOT NULL DEFAULT now()
      );
      CREATE TABLE IF NOT EXISTS submissions (
        id TEXT PRIMARY KEY,
        user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        title TEXT NOT NULL,
        category TEXT NOT NULL,
        priority TEXT NOT NULL DEFAULT 'Medium',
        message TEXT NOT NULL,
        created_at TIMESTAMPTZ NOT NULL DEFAULT now()
      );
      CREATE INDEX IF NOT EXISTS idx_submissions_user ON submissions(user_id);
    `);
  }

  async findUserByEmail(email) {
    const { rows } = await this.pool.query('SELECT * FROM users WHERE email=$1', [email]);
    return rows[0] || null;
  }

  async createUser({ name, email, passwordHash }) {
    const user = { id: id(), name, email };
    const { rows } = await this.pool.query(
      'INSERT INTO users(id,name,email,password_hash) VALUES($1,$2,$3,$4) RETURNING id,name,email,created_at',
      [user.id, name, email, passwordHash]
    );
    return rows[0];
  }

  async createSubmission({ userId, title, category, priority, message }) {
    const { rows } = await this.pool.query(
      `INSERT INTO submissions(id,user_id,title,category,priority,message)
       VALUES($1,$2,$3,$4,$5,$6) RETURNING *`,
      [id(), userId, title, category, priority, message]
    );
    return rows[0];
  }

  async listSubmissions(userId) {
    const { rows } = await this.pool.query(
      'SELECT * FROM submissions WHERE user_id=$1 ORDER BY created_at DESC LIMIT 100',
      [userId]
    );
    return rows;
  }

  async deleteSubmission(userId, submissionId) {
    const { rowCount } = await this.pool.query(
      'DELETE FROM submissions WHERE id=$1 AND user_id=$2',
      [submissionId, userId]
    );
    return rowCount > 0;
  }

  async counts() {
    const { rows } = await this.pool.query(
      'SELECT (SELECT COUNT(*)::int FROM users) AS users, (SELECT COUNT(*)::int FROM submissions) AS submissions'
    );
    return rows[0];
  }

  async ping() {
    await this.pool.query('SELECT 1');
    return true;
  }
}

/* ---------------- JSON file backend (local/demo) ---------------- */
class JsonStore {
  constructor(file) {
    this.file = file;
    this.kind = 'JSON file (local demo fallback)';
    this.data = { users: [], submissions: [] };
  }

  async init() {
    try {
      const raw = fs.readFileSync(this.file, 'utf8');
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed.users) && Array.isArray(parsed.submissions)) this.data = parsed;
    } catch (_) {
      this.save();
    }
  }

  save() {
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    const tmp = `${this.file}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(this.data, null, 2));
    fs.renameSync(tmp, this.file); // atomic replace, no half-written file
  }

  async findUserByEmail(email) {
    const u = this.data.users.find((x) => x.email === email);
    return u ? { ...u, password_hash: u.passwordHash } : null;
  }

  async createUser({ name, email, passwordHash }) {
    const user = { id: id(), name, email, passwordHash, created_at: new Date().toISOString() };
    this.data.users.push(user);
    this.save();
    return { id: user.id, name, email, created_at: user.created_at };
  }

  async createSubmission({ userId, title, category, priority, message }) {
    const row = {
      id: id(), user_id: userId, title, category, priority, message,
      created_at: new Date().toISOString(),
    };
    this.data.submissions.unshift(row);
    this.save();
    return row;
  }

  async listSubmissions(userId) {
    return this.data.submissions.filter((s) => s.user_id === userId).slice(0, 100);
  }

  async deleteSubmission(userId, submissionId) {
    const before = this.data.submissions.length;
    this.data.submissions = this.data.submissions.filter(
      (s) => !(s.id === submissionId && s.user_id === userId)
    );
    if (this.data.submissions.length !== before) { this.save(); return true; }
    return false;
  }

  async counts() {
    return { users: this.data.users.length, submissions: this.data.submissions.length };
  }

  async ping() { return true; }
}

const store = DATABASE_URL ? new PostgresStore(DATABASE_URL) : new JsonStore(DATA_FILE);

module.exports = { store };
