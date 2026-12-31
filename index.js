const { env, port } = require('./src/config/env');
const { configureDns } = require('./src/config/dns');
const { connectDatabase, closeDatabase } = require('./src/config/db');
const { redact } = require('./src/utils/redact');
const app = require('./src/app');

async function startServer() {
  try {
    // Configure DNS for SRV lookups, then connect and initialize collections before accepting requests.
    configureDns();
    await connectDatabase();

    const { expireSubscriptions } = require('./src/controllers/billingController');
    let sweeping = false;
    async function reconcile() {
      if (sweeping) return;
      sweeping = true;
      try { await expireSubscriptions(); }
      catch { console.error('[wedplan-server] Subscription reconciliation failed. Retrying in one minute.'); }
      finally { sweeping = false; }
    }
    await reconcile();
    const timer = setInterval(reconcile, 60000);
    timer.unref();

    const server = app.listen(port, () => {
      console.log(`[wedplan-server] Running in ${env} mode on http://localhost:${port}`);
      console.log('[wedplan-server] Collections ready: services, bookings, transactions');
    });

    const shutdown = (signal) => {
      console.log(`[wedplan-server] Received ${signal}; shutting down gracefully...`);
      clearInterval(timer);
      server.close(async (error) => {
        if (error) console.error('[wedplan-server] HTTP shutdown error:', redact(error.message));
        await closeDatabase().catch((dbError) =>
          console.error('[wedplan-server] Database shutdown error:', redact(dbError.message))
        );
        process.exit(error ? 1 : 0);
      });
    };

    process.on('SIGINT', () => shutdown('SIGINT'));
    process.on('SIGTERM', () => shutdown('SIGTERM'));
  } catch (error) {
    console.error('[wedplan-server] Failed to start:', redact(error.message));
    process.exit(1);
  }
}

startServer();
