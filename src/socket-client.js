'use strict';

const net = require('node:net');

class HerdrRequestError extends Error {
  constructor(method, error) {
    super(error?.message || error?.code || `Herdr request failed: ${method}`);
    this.name = 'HerdrRequestError';
    this.code = error?.code || 'herdr-request-failed';
    this.method = method;
  }
}

class HerdrSocketClient {
  constructor({ socketPath, timeoutMs = 30000 }) {
    if (!socketPath) throw new TypeError('socketPath is required');
    this.socketPath = socketPath;
    this.timeoutMs = timeoutMs;
    this.sequence = 0;
  }

  async layout(paneId) {
    const result = await this.request('pane.layout', { pane_id: paneId });
    if (!result?.layout) throw new Error('Herdr returned no pane layout');
    return result.layout;
  }

  async moveToNewTab(paneId, workspaceId) {
    const result = await this.request('pane.move', {
      pane_id: paneId,
      destination: {
        type: 'new_tab',
        workspace_id: workspaceId,
        label: 'column-layout staging',
      },
      focus: false,
    }, { mutating: true });
    if (!result?.move_result?.changed) {
      throw new Error(`Herdr did not move pane ${paneId}: ${result?.move_result?.reason || 'unknown reason'}`);
    }
    return result.move_result;
  }

  async moveToTab(paneId, tabId, split, targetPaneId, ratio = 0.5) {
    const result = await this.request('pane.move', {
      pane_id: paneId,
      destination: {
        type: 'tab',
        tab_id: tabId,
        split,
        target_pane_id: targetPaneId,
        ratio,
      },
      focus: false,
    }, { mutating: true });
    if (!result?.move_result?.changed) {
      throw new Error(`Herdr did not move pane ${paneId}: ${result?.move_result?.reason || 'unknown reason'}`);
    }
    return result.move_result;
  }

  async swap(sourcePaneId, targetPaneId) {
    const result = await this.request('pane.swap', {
      source_pane_id: sourcePaneId,
      target_pane_id: targetPaneId,
    }, { mutating: true });
    if (!result?.swap?.changed) throw new Error('Herdr did not swap panes');
    return result.swap;
  }

  async focus(paneId) {
    const result = await this.request('pane.focus', { pane_id: paneId });
    if (!result?.pane) throw new Error(`Herdr did not focus pane ${paneId}`);
    return result.pane;
  }

  async setSplitRatio({ tabId, path, ratio }) {
    const result = await this.request('layout.set_split_ratio', {
      tab_id: tabId,
      path,
      ratio,
    }, { mutating: true });
    if (!result?.layout) throw new Error('Herdr returned no layout after setting split ratio');
    return result.layout;
  }

  async listPanes(workspaceId) {
    const result = await this.request('pane.list', { workspace_id: workspaceId });
    if (!Array.isArray(result?.panes)) throw new Error('Herdr returned no pane list');
    return result.panes;
  }

  async notify(title, body) {
    const result = await this.request('notification.show', {
      title,
      body,
      sound: 'none',
    });
    return result?.shown === true;
  }

  request(method, params, { mutating = false } = {}) {
    const id = `column-layout:${process.pid}:${++this.sequence}`;
    return new Promise((resolve, reject) => {
      const socket = net.createConnection(this.socketPath);
      socket.setEncoding('utf8');
      let buffer = '';
      let settled = false;
      let sent = false;
      const transportError = (message, code) => {
        const error = new Error(message);
        error.code = code;
        error.ambiguous = mutating && sent;
        return error;
      };
      const timer = setTimeout(
        () => finish(transportError(`Herdr request timed out: ${method}`, 'request_timeout')),
        this.timeoutMs,
      );

      const finish = (error, result) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        socket.destroy();
        if (error) reject(error);
        else resolve(result);
      };

      socket.on('connect', () => {
        sent = true;
        socket.write(`${JSON.stringify({ id, method, params })}\n`);
      });
      socket.on('data', (chunk) => {
        buffer += chunk;
        const newline = buffer.indexOf('\n');
        if (newline < 0) return;
        try {
          const response = JSON.parse(buffer.slice(0, newline));
          if (response.id !== id) return finish(new Error('Herdr response id mismatch'));
          if (response.error) return finish(new HerdrRequestError(method, response.error));
          return finish(null, response.result);
        } catch (error) {
          return finish(error);
        }
      });
      socket.on('error', (cause) => {
        const error = transportError(cause.message, cause.code || 'socket_error');
        error.cause = cause;
        finish(error);
      });
      socket.on('end', () => {
        if (!settled) {
          finish(transportError(
            `Herdr closed the socket before responding: ${method}`,
            'socket_closed',
          ));
        }
      });
    });
  }
}

module.exports = {
  HerdrRequestError,
  HerdrSocketClient,
};
