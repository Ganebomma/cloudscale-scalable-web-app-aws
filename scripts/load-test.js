'use strict';
/**
 * Basic scalability check (Module 4).
 * Usage:  BASE_URL=http://localhost:3000 REQUESTS=200 CONCURRENCY=20 npm run load-test
 * Sends concurrent requests to /health and /api/metrics and reports
 * success rate, average latency and p95 latency.
 */
const BASE_URL = process.env.BASE_URL || 'http://localhost:3000';
const TOTAL = Number(process.env.REQUESTS || 200);
const CONCURRENCY = Number(process.env.CONCURRENCY || 20);

async function one(i) {
  const route = i % 2 === 0 ? '/health' : '/api/metrics';
  const started = Date.now();
  try {
    const res = await fetch(BASE_URL + route);
    await res.text();
    return { ok: res.ok, ms: Date.now() - started, status: res.status };
  } catch (err) {
    return { ok: false, ms: Date.now() - started, status: 0, error: err.message };
  }
}

async function main() {
  console.log(`Load test: ${TOTAL} requests, concurrency ${CONCURRENCY}, target ${BASE_URL}`);
  const results = [];
  let next = 0;
  async function worker() {
    while (next < TOTAL) {
      const i = next++;
      results.push(await one(i));
    }
  }
  const started = Date.now();
  await Promise.all(Array.from({ length: CONCURRENCY }, worker));
  const elapsed = (Date.now() - started) / 1000;
  const ok = results.filter((r) => r.ok);
  const times = results.map((r) => r.ms).sort((a, b) => a - b);
  const avg = times.reduce((a, b) => a + b, 0) / times.length;
  const p95 = times[Math.min(times.length - 1, Math.floor(times.length * 0.95))];
  console.log(`Completed in ${elapsed.toFixed(2)}s (${(TOTAL / elapsed).toFixed(1)} req/s)`);
  console.log(`Success: ${ok.length}/${TOTAL} (${((ok.length / TOTAL) * 100).toFixed(1)}%)`);
  console.log(`Latency avg ${avg.toFixed(1)} ms, p95 ${p95} ms, max ${times[times.length - 1]} ms`);
  if (ok.length !== TOTAL) process.exitCode = 1;
}

main();
