'use strict';

const { execFile } = require('node:child_process');

class HerdrCliClient {
  constructor({
    binPath = 'herdr',
    socketPath,
    timeoutMs = 30000,
    runCommand,
    ratioClient,
  } = {}) {
    if (!ratioClient) throw new TypeError('ratioClient is required');
    this.ratioClient = ratioClient;
    this.runCommand = runCommand || createCommandRunner({ binPath, socketPath, timeoutMs });
  }

  async snapshot() {
    const result = await this.invoke(['api', 'snapshot']);
    if (!result?.snapshot) throw new Error('Herdr returned no session snapshot');
    return result.snapshot;
  }

  async layout(paneId) {
    const result = await this.invoke(['pane', 'layout', '--pane', paneId]);
    if (!result?.layout) throw new Error('Herdr returned no pane layout');
    return result.layout;
  }

  async listPanes(workspaceId) {
    const result = await this.invoke(['pane', 'list', '--workspace', workspaceId]);
    if (!Array.isArray(result?.panes)) throw new Error('Herdr returned no pane list');
    return result.panes;
  }

  async moveToNewTab(paneId, workspaceId) {
    const result = await this.invoke([
      'pane', 'move', paneId,
      '--new-tab',
      '--workspace', workspaceId,
      '--label', 'column-layout staging',
      '--no-focus',
    ], { mutating: true });
    return requireChangedMove(result, paneId);
  }

  async moveToTab(
    paneId,
    tabId,
    split,
    targetPaneId,
    ratio = 0.5,
    { focus = false } = {},
  ) {
    const result = await this.invoke([
      'pane', 'move', paneId,
      '--tab', tabId,
      '--split', split,
      '--target-pane', targetPaneId,
      '--ratio', String(ratio),
      focus ? '--focus' : '--no-focus',
    ], { mutating: true });
    return requireChangedMove(result, paneId);
  }

  async swap(sourcePaneId, targetPaneId) {
    const result = await this.invoke([
      'pane', 'swap',
      '--source-pane', sourcePaneId,
      '--target-pane', targetPaneId,
    ], { mutating: true });
    if (!result?.swap?.changed) throw new Error('Herdr did not swap panes');
    return result.swap;
  }

  focus(paneId) {
    return this.ratioClient.focus(paneId);
  }

  setSplitRatio(input) {
    return this.ratioClient.setSplitRatio(input);
  }

  async notify(title, body) {
    const result = await this.invoke([
      'notification', 'show', title,
      '--body', body,
      '--sound', 'none',
    ]);
    return result?.shown === true;
  }

  async invoke(args, { mutating = false } = {}) {
    try {
      const envelope = await this.runCommand(args, { mutating });
      if (envelope?.error) {
        const error = new Error(envelope.error.message || envelope.error.code || 'Herdr command failed');
        error.code = envelope.error.code || 'herdr-command-failed';
        error.ambiguous = false;
        throw error;
      }
      if (!envelope || typeof envelope.result !== 'object') {
        throw new Error(`Herdr CLI returned an invalid response for: ${args.join(' ')}`);
      }
      return envelope.result;
    } catch (error) {
      if (typeof error.ambiguous !== 'boolean') error.ambiguous = mutating;
      throw error;
    }
  }
}

function requireChangedMove(result, paneId) {
  if (!result?.move_result?.changed) {
    throw new Error(
      `Herdr did not move pane ${paneId}: ${result?.move_result?.reason || 'unknown reason'}`,
    );
  }
  return result.move_result;
}

function createCommandRunner({ binPath, socketPath, timeoutMs }) {
  const env = { ...process.env };
  if (socketPath) env.HERDR_SOCKET_PATH = socketPath;
  return (args) => new Promise((resolve, reject) => {
    execFile(binPath, args, {
      env,
      timeout: timeoutMs,
      maxBuffer: 16 * 1024 * 1024,
      encoding: 'utf8',
    }, (error, stdout, stderr) => {
      if (error) {
        const wrapped = new Error(stderr.trim() || error.message);
        wrapped.code = error.code || 'cli_failed';
        wrapped.cause = error;
        reject(wrapped);
        return;
      }
      try {
        resolve(JSON.parse(stdout));
      } catch (cause) {
        const wrapped = new Error(`Herdr CLI returned invalid JSON: ${cause.message}`);
        wrapped.code = 'invalid_cli_json';
        wrapped.cause = cause;
        reject(wrapped);
      }
    });
  });
}

module.exports = {
  HerdrCliClient,
  createCommandRunner,
};
