'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const { HerdrSocketClient } = require('../src/socket-client');

async function socketServer(handler) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'herdr-column-socket-'));
  const socketPath = path.join(dir, 'herdr.sock');
  const requests = [];
  const server = net.createServer((connection) => {
    connection.setEncoding('utf8');
    let buffer = '';
    connection.on('data', async (chunk) => {
      buffer += chunk;
      const newline = buffer.indexOf('\n');
      if (newline < 0) return;
      const request = JSON.parse(buffer.slice(0, newline));
      requests.push(request);
      const response = await handler(request);
      const envelope = response?.error
        ? { id: request.id, error: response.error }
        : { id: request.id, result: response };
      connection.end(`${JSON.stringify(envelope)}\n`);
    });
  });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(socketPath, resolve);
  });
  return {
    socketPath,
    requests,
    close: async () => {
      await new Promise((resolve) => server.close(resolve));
      fs.rmSync(dir, { recursive: true, force: true });
    },
  };
}

test('sends exact Herdr requests for column layout operations', async () => {
  const fixture = await socketServer((request) => {
    switch (request.method) {
      case 'pane.layout':
        return { type: 'pane_layout', layout: { tab_id: 't1', panes: [], splits: [] } };
      case 'pane.move':
        return {
          type: 'pane_move',
          move_result: {
            changed: true,
            pane: { pane_id: request.params.pane_id, tab_id: 'target' },
            created_tab: request.params.destination.type === 'new_tab' ? { tab_id: 'stage' } : null,
          },
        };
      case 'pane.swap':
        return { type: 'pane_swap', swap: { changed: true } };
      case 'pane.focus':
        return { type: 'pane_info', pane: { pane_id: request.params.pane_id } };
      case 'layout.set_split_ratio':
        return { type: 'layout_split_ratio_set', layout: {} };
      case 'pane.list':
        return { type: 'pane_list', panes: [{ pane_id: 'p1' }] };
      case 'notification.show':
        return { type: 'notification_show', shown: true, reason: 'shown' };
      default:
        throw new Error(`unexpected method ${request.method}`);
    }
  });

  try {
    const client = new HerdrSocketClient({ socketPath: fixture.socketPath, timeoutMs: 1000 });
    assert.equal((await client.layout('p1')).tab_id, 't1');
    assert.equal((await client.moveToNewTab('p1', 'w1')).created_tab.tab_id, 'stage');
    await client.moveToTab('p1', 't1', 'down', 'p2', 0.5);
    await client.swap('p1', 'p2');
    await client.focus('p1');
    await client.setSplitRatio({ tabId: 't1', path: [false, true], ratio: 1 / 3 });
    assert.deepEqual(await client.listPanes('w1'), [{ pane_id: 'p1' }]);
    assert.equal(await client.notify('Column move', 'Invalid layout'), true);

    assert.deepEqual(
      fixture.requests.map(({ method, params }) => ({ method, params })),
      [
        { method: 'pane.layout', params: { pane_id: 'p1' } },
        {
          method: 'pane.move',
          params: {
            pane_id: 'p1',
            destination: { type: 'new_tab', workspace_id: 'w1', label: 'column-layout staging' },
            focus: false,
          },
        },
        {
          method: 'pane.move',
          params: {
            pane_id: 'p1',
            destination: {
              type: 'tab', tab_id: 't1', split: 'down', target_pane_id: 'p2', ratio: 0.5,
            },
            focus: false,
          },
        },
        {
          method: 'pane.swap',
          params: { source_pane_id: 'p1', target_pane_id: 'p2' },
        },
        { method: 'pane.focus', params: { pane_id: 'p1' } },
        {
          method: 'layout.set_split_ratio',
          params: { tab_id: 't1', path: [false, true], ratio: 1 / 3 },
        },
        { method: 'pane.list', params: { workspace_id: 'w1' } },
        {
          method: 'notification.show',
          params: { title: 'Column move', body: 'Invalid layout', sound: 'none' },
        },
      ],
    );
  } finally {
    await fixture.close();
  }
});

test('preserves Herdr error code on rejected requests', async () => {
  const fixture = await socketServer(() => ({
    error: { code: 'same_tab', message: 'cannot move within same tab' },
  }));
  try {
    const client = new HerdrSocketClient({ socketPath: fixture.socketPath, timeoutMs: 1000 });
    await assert.rejects(
      () => client.moveToNewTab('p1', 'w1'),
      (error) => error.code === 'same_tab' && /cannot move/.test(error.message),
    );
  } finally {
    await fixture.close();
  }
});

test('marks a mutating request timeout as an ambiguous outcome', async () => {
  const fixture = await socketServer(() => new Promise(() => {}));
  try {
    const client = new HerdrSocketClient({ socketPath: fixture.socketPath, timeoutMs: 20 });
    await assert.rejects(
      () => client.moveToNewTab('p1', 'w1'),
      (error) => error.code === 'request_timeout' && error.ambiguous === true,
    );
  } finally {
    await fixture.close();
  }
});

test('does not mark a read-only request timeout as ambiguous', async () => {
  const fixture = await socketServer(() => new Promise(() => {}));
  try {
    const client = new HerdrSocketClient({ socketPath: fixture.socketPath, timeoutMs: 20 });
    await assert.rejects(
      () => client.layout('p1'),
      (error) => error.code === 'request_timeout' && error.ambiguous === false,
    );
  } finally {
    await fixture.close();
  }
});
