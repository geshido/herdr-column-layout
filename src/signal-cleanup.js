'use strict';

function installSignalCleanup({
  processLike = process,
  executor,
  lock,
  logger = console,
  timeoutMs = 5000,
}) {
  let shuttingDown = false;
  const handlers = new Map();
  const exitCodes = { SIGINT: 130, SIGTERM: 143 };

  for (const [signal, exitCode] of Object.entries(exitCodes)) {
    const handler = () => {
      if (shuttingDown) return;
      shuttingDown = true;
      void (async () => {
        try {
          await withTimeout(
            Promise.resolve().then(() => executor.rollbackActive()),
            timeoutMs,
            'column-layout signal rollback timed out',
          );
        } catch (error) {
          logger.error?.(`column-layout signal cleanup failed: ${error.message}`);
        } finally {
          lock.release();
          processLike.exit(exitCode);
        }
      })();
    };
    handlers.set(signal, handler);
    processLike.once(signal, handler);
  }

  return () => {
    for (const [signal, handler] of handlers) {
      processLike.removeListener(signal, handler);
    }
  };
}

function withTimeout(promise, timeoutMs, message) {
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(message)), timeoutMs);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

module.exports = { installSignalCleanup };
