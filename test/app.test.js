'use strict';
const { test, before, after } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

// Isolated demo database for the test run.
process.env.DATA_FILE = path.join(os.tmpdir(), `cloudscale-test-${Date.now()}.json`);
process.env.SEED_DEMO = 'true';
delete process.env.DATABASE_URL;

const { app, store, seedDemoUser } = require('../src/app');

let server;
let base;
let token;

before(async () => {
  await store.init();
  await seedDemoUser();
  await new Promise((resolve) => { server = app.listen(0, '127.0.0.1', resolve); });
  base = `http://127.0.0.1:${server.address().port}`;
});

after(async () => {
  await new Promise((resolve) => server.close(resolve));
  try { fs.unlinkSync(process.env.DATA_FILE); } catch (_) {}
});

async function call(method, route, body, auth) {
  const res = await fetch(base + route, {
    method,
    headers: {
      'Content-Type': 'application/json',
      ...(auth ? { Authorization: `Bearer ${auth}` } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  return { status: res.status, data: await res.json().catch(() => ({})) };
}

test('health endpoint reports ok', async () => {
  const { status, data } = await call('GET', '/health');
  assert.equal(status, 200);
  assert.equal(data.status, 'ok');
});

test('register creates an account and returns a token', async () => {
  const { status, data } = await call('POST', '/api/register', {
    name: 'Test Student', email: 'student@example.com', password: 'Password@123',
  });
  assert.equal(status, 201);
  assert.ok(data.token);
  token = data.token;
});

test('duplicate email is rejected', async () => {
  const { status } = await call('POST', '/api/register', {
    name: 'Test Student', email: 'student@example.com', password: 'Password@123',
  });
  assert.equal(status, 409);
});

test('login works with correct password and fails with wrong password', async () => {
  const ok = await call('POST', '/api/login', { email: 'student@example.com', password: 'Password@123' });
  assert.equal(ok.status, 200);
  const bad = await call('POST', '/api/login', { email: 'student@example.com', password: 'wrong-password' });
  assert.equal(bad.status, 401);
});

test('form submission is saved and listed for the user', async () => {
  const created = await call('POST', '/api/submissions', {
    title: 'Scale my app', category: 'Cloud Deployment', priority: 'High',
    message: 'Please help me scale this application on the cloud.',
  }, token);
  assert.equal(created.status, 201);

  const listed = await call('GET', '/api/submissions', null, token);
  assert.equal(listed.status, 200);
  assert.equal(listed.data.submissions.length, 1);
  assert.equal(listed.data.submissions[0].title, 'Scale my app');
});

test('submissions require login', async () => {
  const { status } = await call('GET', '/api/submissions');
  assert.equal(status, 401);
});

test('metrics endpoint exposes monitoring data', async () => {
  const { status, data } = await call('GET', '/api/metrics');
  assert.equal(status, 200);
  assert.equal(data.status, 'online');
  assert.ok(data.totalUsers >= 2); // demo user + test student
  assert.ok(data.totalRequests > 0);
  assert.ok(Array.isArray(data.recentLogs));
});
