import { loadConfig } from './config.js';
import { createStore } from './store/index.js';
import { startServer } from './bootstrap.js';

const config = loadConfig();
const store = await createStore(config);
const app = await startServer(config, { store });
console.log(`[server] Krikbuzz Live listening on port ${app.port}`);

// Graceful shutdown so Render restarts do not cut connections abruptly
for (const sig of ['SIGTERM', 'SIGINT']) {
  process.on(sig, async () => {
    console.log(`[server] ${sig} received, shutting down`);
    await app.close();
    process.exit(0);
  });
}
process.on('unhandledRejection', (err) => console.error('[server] unhandled rejection', err));
