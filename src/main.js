#!/usr/bin/env node
'use strict';

const {
  ColumnLayoutApp,
  directionFromAction,
  rebuildColumnCountFromAction,
} = require('./app');
const { HerdrCliClient } = require('./cli-client');
const { ColumnMoveExecutor } = require('./executor');
const { ActionLock } = require('./file-lock');
const { HerdrSocketClient } = require('./socket-client');
const { installSignalCleanup } = require('./signal-cleanup');

async function main() {
  const action = process.argv[2];
  const socketPath = process.env.HERDR_SOCKET_PATH;
  const stateDir = process.env.HERDR_PLUGIN_STATE_DIR;
  const paneId = process.env.HERDR_ACTIVE_PANE_ID || process.env.HERDR_PANE_ID;
  if (!socketPath || !stateDir || !paneId) {
    throw new Error(
      'HERDR_SOCKET_PATH, HERDR_PLUGIN_STATE_DIR, and an active pane id are required',
    );
  }

  const ratioClient = new HerdrSocketClient({ socketPath });
  const client = new HerdrCliClient({
    binPath: process.env.HERDR_BIN_PATH || 'herdr',
    socketPath,
    ratioClient,
  });
  const executor = new ColumnMoveExecutor({ client });
  const lock = new ActionLock({ stateDir, socketPath });
  const app = new ColumnLayoutApp({ client, executor, lock });
  const disposeSignalCleanup = installSignalCleanup({ executor, lock });
  try {
    if (action?.startsWith('rebuild-')) {
      await app.rebuild(paneId, rebuildColumnCountFromAction(action));
    } else {
      await app.move(paneId, directionFromAction(action));
    }
  } finally {
    disposeSignalCleanup();
  }
}

main().catch((error) => {
  const rollback = error.rollbackError ? `; rollback failed: ${error.rollbackError.message}` : '';
  process.stderr.write(`column-layout: ${error.message}${rollback}\n`);
  process.exitCode = 1;
});
