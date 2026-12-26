'use strict';
/**
 * CloudScale - Scalable Web App Deployment on Cloud
 * SkillOrbit Cloud Computing Capstone Project
 * Author: Ganesh Bomma
 *
 * Modules covered:
 *  1. Web application      -> UI, register/login, form submission, REST API
 *  2. Cloud environment    -> env vars, PORT binding, health endpoints
 *  3. Database integration -> PostgreSQL via DATABASE_URL (src/db.js)
 *  4. Scalable deployment  -> stateless app, Docker, CI/CD, rate limiting
 *  5. Monitoring dashboard -> /api/metrics + dashboard UI (uptime, active
 *                             users, request logs, error count, latency)
 */
const express = require('express');
const path = require('path');
const crypto = require('crypto');
const { store } = require('./db');

const app = express();
const STARTED_AT = Date.now();
const SESSION_SECRET = process.env.SESSION_SECRET || 'dev-only-change-me-in-cloud-env-vars';
const TOKEN_TTL_MS = 1000 * 60 * 60 * 24; // 24 hours

app.disable('x-powered-by');
app.set('trust proxy', 1); // behind Render / load balancer
app.use(express.json({ limit: '100kb' }));
app.use(express.urlencoded({ extended: false, limit: '100kb' }));

/* ---------------- Monitoring state (Module 5) ---------------- */
const metrics = {
  totalRequests: 0,
  totalErrors: 0,
  totalResponseMs: 0,
  byStatus: {},
  recentLogs: [], // newest first, capped
  activeUsers: new Map(), // userId -> last seen timestamp
};

function recordLog(entry) {
  metrics.recentLogs.unshift(entry);
  if (metrics.recentLogs.length > 50) metrics.recentLogs.pop();
}

app.use((req, res, next) => {
  const started = process.hrtime.bigint();
  res.on('finish', () => {
    const ms = Number(process.hrtime.bigint() - started) / 1e6;
    metrics.totalRequests += 1;
    metrics.totalResponseMs += ms;
    if (res.statusCode >= 500) metrics.totalErrors += 1;
    metrics.byStatus[res.statusCode] = (metrics.byStatus[res.statusCode] || 0) + 1;
    const log = {
      time: new Date().toISOString(),
      method: req.method,
      path: req.path,
      status: res.statusCode,
      ms: Math.round(ms * 10) / 10,
    };
    recordLog(log);
    // Structured log line: cloud platforms (Render/AWS/Azure) collect stdout.
    console.log(JSON.stringify({ level: res.statusCode >= 500 ? 'error' : 'info', ...log }));
  });
  next();
});

/* ---------------- Security headers + basic rate limit ---------------- */
app.use((req, res, next) => {
  res.set({
    'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': 'DENY',
    'Referrer-Policy': 'same-origin',
    'Cache-Control': req.path.startsWith('/api/') ? 'no-store' : 'public, max-age=300',
  });
  next();
});

const rateBuckets = new Map(); // ip -> {count, resetAt}; use Redis in multi-instance prod
function rateLimit(maxPerMinute) {
  return (req, res, next) => {
    const now = Date.now();
    const key = req.ip || 'unknown';
    let bucket = rateBuckets.get(key);
    if (!bucket || now > bucket.resetAt) {
      bucket = { count: 0, resetAt: now + 60_000 };
      rateBuckets.set(key, bucket);
    }
    bucket.count += 1;
    if (bucket.count > maxPerMinute) {
      return res.status(429).json({ error: 'Too many requests. Please retry after a minute.' });
    }
    return next();
  };
}

/* ---------------- Auth helpers (scrypt + signed token) ---------------- */
function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = crypto.scryptSync(password, salt, 64).toString('hex');
  return `${salt}:${hash}`;
}

function verifyPassword(password, stored) {
  if (!stored || !stored.includes(':')) return false;
  const [salt, hash] = stored.split(':');
  const candidate = crypto.scryptSync(password, salt, 64);
  const expected = Buffer.from(hash, 'hex');
  return candidate.length === expected.length && crypto.timingSafeEqual(candidate, expected);
}

function signToken(user) {
  const payload = Buffer.from(JSON.stringify({
    sub: user.id, name: user.name, email: user.email, exp: Date.now() + TOKEN_TTL_MS,
  })).toString('base64url');
  const signature = crypto.createHmac('sha256', SESSION_SECRET).update(payload).digest('base64url');
  return `${payload}.${signature}`;
}

function verifyToken(token) {
  if (!token || !token.includes('.')) return null;
  const [payload, signature] = token.split('.');
  const expected = crypto.createHmac('sha256', SESSION_SECRET).update(payload).digest('base64url');
  const a = Buffer.from(signature);
  const b = Buffer.from(expected);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
  try {
    const data = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
    if (!data.exp || Date.now() > data.exp) return null;
    return data;
  } catch (_) {
    return null;
  }
}

function requireAuth(req, res, next) {
  const header = req.get('authorization') || '';
  const token = header.startsWith('Bearer ') ? header.slice(7) : null;
  const user = verifyToken(token);
  if (!user) return res.status(401).json({ error: 'Please log in first.' });
  req.user = user;
  metrics.activeUsers.set(user.sub, Date.now());
  return next();
}

const clean = (v, max) => String(v || '').trim().slice(0, max);
const isEmail = (v) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v);

/* ---------------- Health (used by cloud load balancer) ---------------- */
app.get('/health', async (req, res) => {
  let db = 'ok';
  try { await store.ping(); } catch (_) { db = 'error'; }
  res.status(db === 'ok' ? 200 : 503).json({
    status: db === 'ok' ? 'ok' : 'degraded',
    app: process.env.APP_NAME || 'CloudScale',
    database: store.kind,
    db,
    uptimeSeconds: Math.round((Date.now() - STARTED_AT) / 1000),
    timestamp: new Date().toISOString(),
  });
});
app.get('/ready', (req, res) => res.json({ ready: true }));

/* ---------------- Module 1: register / login / form ---------------- */
app.post('/api/register', rateLimit(30), async (req, res, next) => {
  try {
    const name = clean(req.body.name, 80);
    const email = clean(req.body.email, 120).toLowerCase();
    const password = String(req.body.password || '');
    if (name.length < 2) return res.status(400).json({ error: 'Please enter your full name.' });
    if (!isEmail(email)) return res.status(400).json({ error: 'Please enter a valid email address.' });
    if (password.length < 8) return res.status(400).json({ error: 'Password must be at least 8 characters.' });
    if (await store.findUserByEmail(email)) {
      return res.status(409).json({ error: 'This email is already registered. Please log in.' });
    }
    const user = await store.createUser({ name, email, passwordHash: hashPassword(password) });
    metrics.activeUsers.set(user.id, Date.now());
    return res.status(201).json({ token: signToken(user), user: { id: user.id, name, email } });
  } catch (err) { return next(err); }
});

app.post('/api/login', rateLimit(30), async (req, res, next) => {
  try {
    const email = clean(req.body.email, 120).toLowerCase();
    const password = String(req.body.password || '');
    const user = await store.findUserByEmail(email);
    if (!user || !verifyPassword(password, user.password_hash)) {
      return res.status(401).json({ error: 'Invalid email or password.' });
    }
    metrics.activeUsers.set(user.id, Date.now());
    return res.json({
      token: signToken(user),
      user: { id: user.id, name: user.name, email: user.email },
    });
  } catch (err) { return next(err); }
});

app.get('/api/me', requireAuth, (req, res) => {
  res.json({ user: { id: req.user.sub, name: req.user.name, email: req.user.email } });
});

app.post('/api/submissions', requireAuth, rateLimit(60), async (req, res, next) => {
  try {
    const title = clean(req.body.title, 120);
    const category = clean(req.body.category, 40) || 'General';
    const priority = ['Low', 'Medium', 'High'].includes(req.body.priority) ? req.body.priority : 'Medium';
    const message = clean(req.body.message, 2000);
    if (title.length < 3) return res.status(400).json({ error: 'Please enter a title (min 3 characters).' });
    if (message.length < 10) return res.status(400).json({ error: 'Please write a message (min 10 characters).' });
    const row = await store.createSubmission({
      userId: req.user.sub, title, category, priority, message,
    });
    return res.status(201).json({ submission: row });
  } catch (err) { return next(err); }
});

app.get('/api/submissions', requireAuth, async (req, res, next) => {
  try {
    const rows = await store.listSubmissions(req.user.sub);
    return res.json({ submissions: rows });
  } catch (err) { return next(err); }
});

app.delete('/api/submissions/:id', requireAuth, async (req, res, next) => {
  try {
    const removed = await store.deleteSubmission(req.user.sub, req.params.id);
    if (!removed) return res.status(404).json({ error: 'Submission not found.' });
    return res.json({ deleted: true });
  } catch (err) { return next(err); }
});

/* ---------------- Module 5: monitoring dashboard data ---------------- */
app.get('/api/metrics', async (req, res, next) => {
  try {
    const counts = await store.counts();
    const now = Date.now();
    let active = 0;
    for (const [userId, seen] of metrics.activeUsers) {
      if (now - seen <= 15 * 60 * 1000) active += 1;
      else metrics.activeUsers.delete(userId);
    }
    const mem = process.memoryUsage();
    return res.json({
      status: 'online',
      startedAt: new Date(STARTED_AT).toISOString(),
      uptimeSeconds: Math.round((now - STARTED_AT) / 1000),
      totalUsers: counts.users,
      totalSubmissions: counts.submissions,
      activeUsers15Min: active,
      totalRequests: metrics.totalRequests,
      totalErrors: metrics.totalErrors,
      errorRatePercent: metrics.totalRequests
        ? Math.round((metrics.totalErrors / metrics.totalRequests) * 10000) / 100
        : 0,
      avgResponseMs: metrics.totalRequests
        ? Math.round((metrics.totalResponseMs / metrics.totalRequests) * 10) / 10
        : 0,
      byStatus: metrics.byStatus,
      database: store.kind,
      nodeVersion: process.version,
      memoryMb: Math.round(mem.rss / 1024 / 1024),
      environment: process.env.NODE_ENV || 'development',
      recentLogs: metrics.recentLogs.slice(0, 20),
    });
  } catch (err) { return next(err); }
});

/* ---------------- Frontend + error handling ---------------- */
app.use(express.static(path.join(__dirname, '..', 'public')));
app.get('*', (req, res, next) => {
  if (req.path.startsWith('/api/')) return next();
  return res.sendFile(path.join(__dirname, '..', 'public', 'index.html'));
});

app.use((req, res) => res.status(404).json({ error: 'Not found.' }));

// Central error handler: log the real error, never leak internals to users.
// eslint-disable-next-line no-unused-vars
app.use((err, req, res, next) => {
  console.error(JSON.stringify({ level: 'error', message: err.message, path: req.path }));
  res.status(500).json({ error: 'Something went wrong on the server. Please try again.' });
});

async function seedDemoUser() {
  if (process.env.SEED_DEMO === 'false') return;
  const email = 'demo@cloudscale.local';
  if (!(await store.findUserByEmail(email))) {
    const user = await store.createUser({
      name: 'Demo User', email, passwordHash: hashPassword('Demo@12345'),
    });
    await store.createSubmission({
      userId: user.id,
      title: 'Welcome to CloudScale',
      category: 'General',
      priority: 'Medium',
      message: 'This is a seeded demo submission stored in the database. Log in and add your own submission from the form.',
    });
    console.log(JSON.stringify({ level: 'info', message: 'Demo user seeded', email }));
  }
}

module.exports = { app, store, seedDemoUser, metrics };
