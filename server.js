import { createApp } from './src/app.js';

if (process.env.RENDER === 'true' && (process.env.HOST_PASSWORD?.trim().length ?? 0) < 12) {
  throw new Error('Set HOST_PASSWORD to a strong password of at least 12 characters in Render before deploying.');
}

const host = process.env.HOST || '0.0.0.0';
const port = Number(process.env.PORT || 8080);

const app = await createApp();
app.server.listen(port, host, () => {
  console.log(`pub quiz listening on http://${host}:${port} (data: ${app.store.persistent ? process.env.DATA_DIR : 'memory only'})`);
});

let stopping = false;
async function shutdown(signal) {
  if (stopping) return;
  stopping = true;
  console.log(`${signal}: saving and shutting down`);
  const force = setTimeout(() => process.exit(1), 8000);
  force.unref();
  try {
    await app.close();
  } catch (e) {
    console.error(e);
  }
  process.exit(0);
}
process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));
