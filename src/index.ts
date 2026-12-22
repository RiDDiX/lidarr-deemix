import { fastify } from './app.js';

const start = async () => {
  try {
    const port = parseInt(process.env.PROXY_PORT || '7171');
    // mitmproxy and the healthcheck reach the proxy inside the container
    const host = process.env.HOST || '127.0.0.1';

    await fastify.listen({ port, host });
    fastify.log.info(`🚀 Lidarr-Deemix proxy server started on ${host}:${port}`);
    fastify.log.info('📡 Proxying to: https://api.lidarr.audio');
  } catch (err) {
    fastify.log.error({ err }, 'Failed to start server');
    process.exit(1);
  }
};

// Graceful shutdown
for (const signal of ['SIGTERM', 'SIGINT'] as const) {
  process.on(signal, async () => {
    fastify.log.info(`Received ${signal}, shutting down gracefully...`);
    await fastify.close();
    process.exit(0);
  });
}

// Handle uncaught exceptions
process.on('uncaughtException', (err) => {
  fastify.log.fatal({ err }, 'Uncaught exception');
  process.exit(1);
});

// a stray rejected promise should not take down the proxy
process.on('unhandledRejection', (reason) => {
  fastify.log.error({ reason }, 'Unhandled rejection');
});

start();
