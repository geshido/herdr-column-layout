'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { HerdrCliClient } = require('../src/cli-client');

function commandFixture(handler) {
  const calls = [];
  return {
    calls,
    runCommand: async (args) => {
      calls.push(args);
      return handler(args);
    },
  };
}

test('maps column-layout operations to exact public Herdr CLI commands', async () => {
  const fixture = commandFixture((args) => {
    const command = args.slice(0, 2).join(' ');
    if (command === 'api snapshot') {
      return { result: { snapshot: { layouts: [], panes: [] } } };
    }
    if (command === 'pane layout') {
      return { result: { layout: { tab_id: 't1' } } };
    }
    if (command === 'pane list') {
      return { result: { panes: [{ pane_id: 'p1' }] } };
    }
    if (command === 'pane move') {
      return {
        result: {
          move_result: {
            changed: true,
            pane: { pane_id: args[2] },
            created_tab: args.includes('--new-tab') ? { tab_id: 'stage' } : null,
          },
        },
      };
    }
    if (command === 'pane swap') {
      return { result: { swap: { changed: true, layout: { tab_id: 't1' } } } };
    }
    if (command === 'notification show') {
      return { result: { shown: true } };
    }
    throw new Error(`unexpected command ${args.join(' ')}`);
  });
  const ratioCalls = [];
  const ratioClient = {
    async setSplitRatio(input) { ratioCalls.push(['ratio', input]); return {}; },
    async focus(paneId) { ratioCalls.push(['focus', paneId]); return { pane_id: paneId }; },
  };
  const client = new HerdrCliClient({ runCommand: fixture.runCommand, ratioClient });

  assert.deepEqual(await client.snapshot(), { layouts: [], panes: [] });
  assert.equal((await client.layout('p1')).tab_id, 't1');
  assert.deepEqual(await client.listPanes('w1'), [{ pane_id: 'p1' }]);
  assert.equal((await client.moveToNewTab('p1', 'w1')).created_tab.tab_id, 'stage');
  await client.moveToTab('p1', 't1', 'down', 'p2', 1 / 3, { focus: true });
  await client.swap('p1', 'p2');
  assert.equal(await client.notify('Column move', 'Invalid layout'), true);
  await client.setSplitRatio({ tabId: 't1', path: [false], ratio: 1 / 3 });
  await client.focus('p1');

  assert.deepEqual(fixture.calls, [
    ['api', 'snapshot'],
    ['pane', 'layout', '--pane', 'p1'],
    ['pane', 'list', '--workspace', 'w1'],
    ['pane', 'move', 'p1', '--new-tab', '--workspace', 'w1', '--label', 'column-layout staging', '--no-focus'],
    ['pane', 'move', 'p1', '--tab', 't1', '--split', 'down', '--target-pane', 'p2', '--ratio', String(1 / 3), '--focus'],
    ['pane', 'swap', '--source-pane', 'p1', '--target-pane', 'p2'],
    ['notification', 'show', 'Column move', '--body', 'Invalid layout', '--sound', 'none'],
  ]);
  assert.deepEqual(ratioCalls, [
    ['ratio', { tabId: 't1', path: [false], ratio: 1 / 3 }],
    ['focus', 'p1'],
  ]);
});

test('marks failed mutating CLI commands as ambiguous for reconciliation', async () => {
  const client = new HerdrCliClient({
    runCommand: async () => {
      const error = new Error('CLI transport failed');
      error.code = 'cli_failed';
      throw error;
    },
    ratioClient: {},
  });

  await assert.rejects(
    () => client.moveToNewTab('p1', 'w1'),
    (error) => error.code === 'cli_failed' && error.ambiguous === true,
  );
  await assert.rejects(
    () => client.layout('p1'),
    (error) => error.code === 'cli_failed' && error.ambiguous === false,
  );
});
