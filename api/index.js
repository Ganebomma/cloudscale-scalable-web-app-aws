'use strict';
/**
 * Vercel serverless entry point.
 * Vercel invokes this file as a function; the Express app handles every
 * route (see vercel.json rewrites). Store init + demo seed run once per
 * warm instance, not on every request.
 */
const { app, store, seedDemoUser } = require('../src/app');

let ready = null;
function ensureReady() {
  if (!ready) {
    ready = (async () => {
      await store.init();
      await seedDemoUser();
    })();
  }
  return ready;
}

module.exports = async (req, res) => {
  await ensureReady();
  return app(req, res);
};
