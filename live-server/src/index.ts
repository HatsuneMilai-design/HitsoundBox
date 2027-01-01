import { loadConfig } from './config';
import { createLiveServer } from './server';

const config = loadConfig();
const server = createLiveServer(config);

const info = await server.start();
console.log(`[live-server] listening on http://${info.host}:${info.port}`);

let shuttingDown = false;
const shutdown = async (signal: string) => {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log(`[live-server] received ${signal}, shutting down...`);
  await server.stop();
  process.exit(0);
};

process.on('SIGTERM', () => void shutdown('SIGTERM'));
process.on('SIGINT', () => void shutdown('SIGINT'));
