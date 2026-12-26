'use strict';
const { app, store, seedDemoUser } = require('./src/app');

// Cloud platforms inject PORT; never hard-code it in production.
const PORT = Number(process.env.PORT || 3000);

async function start() {
  await store.init();
  await seedDemoUser();
  const server = app.listen(PORT, '0.0.0.0', () => {
    console.log(JSON.stringify({
      level: 'info',
      message: 'CloudScale started',
      port: PORT,
      database: store.kind,
      environment: process.env.NODE_ENV || 'development',
    }));
  });

  // Graceful shutdown: cloud platforms send SIGTERM during redeploys/scaling.
  for (const signal of ['SIGTERM', 'SIGINT']) {
    process.on(signal, () => {
      console.log(JSON.stringify({ level: 'info', message: `${signal} received, shutting down` }));
      server.close(() => process.exit(0));
      setTimeout(() => process.exit(0), 10_000).unref();
    });
  }
}

start().catch((err) => {
  console.error(JSON.stringify({ level: 'error', message: err.message }));
  process.exit(1);
});
