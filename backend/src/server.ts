import { buildApp } from './app.js';
import { loadConfig } from './config.js';
import { createDb } from './db/db.js';

const cfg = loadConfig();
const db = createDb(cfg);
const app = await buildApp(db, cfg);

const shutdown = async (signal: string) => {
  app.log.info({ signal }, 'shutting down');
  await app.close();
  await db.destroy();
  process.exit(0);
};
process.on('SIGTERM', () => void shutdown('SIGTERM'));
process.on('SIGINT', () => void shutdown('SIGINT'));

await app.listen({ port: cfg.PORT, host: cfg.HOST });
