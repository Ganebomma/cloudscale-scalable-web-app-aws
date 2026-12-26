'use strict';
/**
 * Netlify Functions entry point.
 * serverless-http adapts the Express app to the Lambda-style event that
 * Netlify Functions use. Store init + demo seed run once per warm instance.
 */
const serverless = require('serverless-http');
const { app, store, seedDemoUser } = require('../../src/app');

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

const handler = serverless(app);

exports.handler = async (event, context) => {
  await ensureReady();
  // Netlify rewrites /api/* to this function; restore the original path so
  // Express routing sees /api/... and /health exactly as in Docker/Render.
  if (event.path && event.path.startsWith('/.netlify/functions/api')) {
    event.path = event.path.replace('/.netlify/functions/api', '') || '/';
  }
  return handler(event, context);
};
