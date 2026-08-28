'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { ColumnMoveExecutor } = require('../src/executor');
const { planMove } = require('../src/move-planner');
const { planRebuild } = require('../src/rebuild-planner');

function oneColumn(twoIds) {
  return {
    area: { x: 0, y: 0, width: 100, height: 100 },
    tab_id: 't1', workspace_id: 'w1',
    panes: [
      { pane_id: twoIds[0], rect: { x: 0, y: 0, width: 100, height: 50 } },
      { pane_id: twoIds[1], rect: { x: 0, y: 50, width: 100, height: 50 } },
    ],
    splits: [
      { id: 'root', direction: 'down', ratio: 0.5, rect: { x: 0, y: 0, width: 100, height: 100 } },
    ],
  };
}

function twoColumnsWithThreeLeft() {
  return {
    area: { x: 0, y: 0, width: 100, height: 90 },
    tab_id: 't1', workspace_id: 'w1',
    panes: [
      { pane_id: 'p1', rect: { x: 0, y: 0, width: 50, height: 30 } },
      { pane_id: 'p2', rect: { x: 0, y: 30, width: 50, height: 30 } },
      { pane_id: 'p4', rect: { x: 0, y: 60, width: 50, height: 30 } },
      { pane_id: 'p3', rect: { x: 50, y: 0, width: 50, height: 90 } },
    ],
    splits: [
      { id: 'root', direction: 'right', ratio: 0.5, rect: { x: 0, y: 0, width: 100, height: 90 } },
      { id: 'left', direction: 'down', ratio: 1 / 3, rect: { x: 0, y: 0, width: 50, height: 90 } },
      { id: 'left-rest', direction: 'down', ratio: 0.5, rect: { x: 0, y: 30, width: 50, height: 60 } },
    ],
  };
}

function rowFirstGridLayout() {
  return {
    area: { x: 0, y: 0, width: 100, height: 100 },
    tab_id: 't1', workspace_id: 'w1', focused_pane_id: 'p4',
    panes: [
      { pane_id: 'p1', rect: { x: 0, y: 0, width: 50, height: 50 } },
      { pane_id: 'p2', rect: { x: 50, y: 0, width: 50, height: 50 } },
      { pane_id: 'p3', rect: { x: 0, y: 50, width: 50, height: 50 } },
      { pane_id: 'p4', rect: { x: 50, y: 50, width: 50, height: 50 } },
    ],
    splits: [
      { id: 'root', direction: 'down', ratio: 0.5, rect: { x: 0, y: 0, width: 100, height: 100 } },
      { id: 'top', direction: 'right', ratio: 0.5, rect: { x: 0, y: 0, width: 100, height: 50 } },
      { id: 'bottom', direction: 'right', ratio: 0.5, rect: { x: 0, y: 50, width: 100, height: 50 } },
    ],
  };
}

class FakeClient {
  constructor(finalLayout) {
    this.finalLayout = finalLayout;
    this.calls = [];
  }

  async moveToNewTab(paneId, workspaceId) {
    this.calls.push(['moveToNewTab', paneId, workspaceId]);
    return { pane: { pane_id: paneId }, created_tab: { tab_id: 'stage' } };
  }

  async moveToTab(paneId, tabId, split, targetPaneId, ratio, options = {}) {
    this.calls.push(['moveToTab', paneId, tabId, split, targetPaneId, ratio, options]);
    return {
      pane: { pane_id: paneId },
      created_tab: null,
      focused_pane_id: options.focus ? paneId : this.finalLayout?.focused_pane_id,
      target_layout: this.finalLayout,
    };
  }

  async swap(sourcePaneId, targetPaneId) {
    this.calls.push(['swap', sourcePaneId, targetPaneId]);
    return {
      changed: true,
      focused_pane_id: sourcePaneId,
      layout: { ...this.finalLayout, focused_pane_id: sourcePaneId },
    };
  }

  async layout(paneId) {
    this.calls.push(['layout', paneId]);
    return this.finalLayout;
  }

  async setSplitRatio(input) {
    this.calls.push(['setSplitRatio', input]);
    return {};
  }

  async listPanes() {
    return (this.finalLayout?.panes || []).map((pane) => ({
      pane_id: pane.pane_id,
      terminal_id: `term-${pane.pane_id}`,
      tab_id: this.finalLayout.tab_id,
    }));
  }

  async focus(paneId) {
    this.calls.push(['focus', paneId]);
    return { pane_id: paneId };
  }

  async notify(title, body) {
    this.calls.push(['notify', title, body]);
    return true;
  }
}

test('append uses one staging tab and adds the pane to destination bottom', async () => {
  const client = new FakeClient(oneColumn(['p2', 'p1']));
  const executor = new ColumnMoveExecutor({ client });
  const plan = planMove([['p1'], ['p2']], 'p1', 'right');

  const result = await executor.execute({
    layout: { tab_id: 't1', workspace_id: 'w1' },
    originalColumns: [['p1'], ['p2']],
    plan,
  });

  assert.deepEqual(result, { changed: true, paneId: 'p1', columns: [['p2', 'p1']] });
  assert.deepEqual(client.calls, [
    ['moveToNewTab', 'p1', 'w1'],
    ['moveToTab', 'p1', 't1', 'down', 'p2', 0.5, { focus: true }],
  ]);
});

test('normalization writes only split ratios that differ from the returned layout', async () => {
  const layout = oneColumn(['p2', 'p1']);
  layout.splits[0].ratio = 0.6;
  const client = new FakeClient(layout);
  const executor = new ColumnMoveExecutor({ client });

  await executor.execute({
    layout: { tab_id: 't1', workspace_id: 'w1' },
    originalColumns: [['p1'], ['p2']],
    plan: planMove([['p1'], ['p2']], 'p1', 'right'),
  });

  assert.deepEqual(client.calls, [
    ['moveToNewTab', 'p1', 'w1'],
    ['moveToTab', 'p1', 't1', 'down', 'p2', 0.5, { focus: true }],
    ['setSplitRatio', { tabId: 't1', path: [], ratio: 0.5 }],
  ]);
});

test('create-edge stages extras once, creates a full-height right column, and restores order', async () => {
  const client = new FakeClient(twoColumnsWithThreeLeft());
  const executor = new ColumnMoveExecutor({ client });
  const plan = planMove([['p1', 'p2', 'p3', 'p4']], 'p3', 'right');

  const result = await executor.execute({
    layout: { tab_id: 't1', workspace_id: 'w1' },
    originalColumns: [['p1', 'p2', 'p3', 'p4']],
    plan,
  });

  assert.deepEqual(result.columns, [['p1', 'p2', 'p4'], ['p3']]);
  assert.deepEqual(client.calls, [
    ['moveToNewTab', 'p3', 'w1'],
    ['moveToTab', 'p2', 'stage', 'down', 'p3', 0.5, {}],
    ['moveToTab', 'p4', 'stage', 'down', 'p2', 0.5, {}],
    ['moveToTab', 'p3', 't1', 'right', 'p1', 0.5, { focus: true }],
    ['moveToTab', 'p2', 't1', 'down', 'p1', 1 / 3, {}],
    ['moveToTab', 'p4', 't1', 'down', 'p2', 0.5, {}],
  ]);
});

test('create-edge on the left swaps the newly split panes', async () => {
  const client = new FakeClient({
    area: { x: 0, y: 0, width: 100, height: 100 },
    tab_id: 't1', workspace_id: 'w1',
    panes: [
      { pane_id: 'p2', rect: { x: 0, y: 0, width: 50, height: 100 } },
      { pane_id: 'p1', rect: { x: 50, y: 0, width: 50, height: 100 } },
    ],
    splits: [{ id: 'root', direction: 'right', ratio: 0.5, rect: { x: 0, y: 0, width: 100, height: 100 } }],
  });
  const executor = new ColumnMoveExecutor({ client });

  await executor.execute({
    layout: { tab_id: 't1', workspace_id: 'w1' },
    originalColumns: [['p1', 'p2']],
    plan: planMove([['p1', 'p2']], 'p2', 'left'),
  });

  assert.deepEqual(client.calls, [
    ['moveToNewTab', 'p2', 'w1'],
    ['moveToTab', 'p2', 't1', 'right', 'p1', 0.5, { focus: true }],
    ['swap', 'p2', 'p1'],
  ]);
});

test('vertical move is a direct swap without staging', async () => {
  const client = new FakeClient(oneColumn(['p2', 'p1']));
  const executor = new ColumnMoveExecutor({ client });

  await executor.execute({
    layout: { tab_id: 't1', workspace_id: 'w1' },
    originalColumns: [['p1', 'p2']],
    plan: planMove([['p1', 'p2']], 'p2', 'up'),
  });

  assert.deepEqual(client.calls, [['swap', 'p2', 'p1']]);
});

test('rebuild stages arbitrary row-first panes and constructs the canonical target tree', async () => {
  const sourceLayout = rowFirstGridLayout();
  const finalLayout = {
    area: sourceLayout.area,
    tab_id: 't1', workspace_id: 'w1', focused_pane_id: 'p4',
    panes: [
      { pane_id: 'p1', rect: { x: 0, y: 0, width: 50, height: 50 } },
      { pane_id: 'p3', rect: { x: 0, y: 50, width: 50, height: 50 } },
      { pane_id: 'p2', rect: { x: 50, y: 0, width: 50, height: 50 } },
      { pane_id: 'p4', rect: { x: 50, y: 50, width: 50, height: 50 } },
    ],
    splits: [
      { id: 'root', direction: 'right', ratio: 0.5, rect: sourceLayout.area },
      { id: 'left', direction: 'down', ratio: 0.5, rect: { x: 0, y: 0, width: 50, height: 100 } },
      { id: 'right', direction: 'down', ratio: 0.5, rect: { x: 50, y: 0, width: 50, height: 100 } },
    ],
  };
  const client = new FakeClient(finalLayout);
  const executor = new ColumnMoveExecutor({ client });
  const plan = planRebuild(sourceLayout, 2);

  const result = await executor.execute({
    layout: sourceLayout,
    originalColumns: null,
    plan,
    initialPanes: sourceLayout.panes.map((pane) => ({
      pane_id: pane.pane_id,
      terminal_id: `term-${pane.pane_id}`,
      tab_id: 't1',
    })),
  });

  assert.deepEqual(result.columns, [['p1', 'p3'], ['p2', 'p4']]);
  assert.deepEqual(client.calls, [
    ['moveToNewTab', 'p3', 'w1'],
    ['moveToTab', 'p2', 'stage', 'down', 'p3', 0.5, {}],
    ['moveToTab', 'p4', 'stage', 'down', 'p2', 0.5, {}],
    ['moveToTab', 'p2', 't1', 'right', 'p1', 0.5, {}],
    ['moveToTab', 'p3', 't1', 'down', 'p1', 0.5, {}],
    ['moveToTab', 'p4', 't1', 'down', 'p2', 0.5, { focus: true }],
  ]);
});

test('arbitrary-tree rollback reconstructs the saved source topology', async () => {
  const originalLayout = rowFirstGridLayout();
  const client = new FakeClient(originalLayout);
  client.listPanes = async () => originalLayout.panes.map((pane) => ({
    pane_id: pane.pane_id,
    terminal_id: `term-${pane.pane_id}`,
    tab_id: 't1',
  }));
  const executor = new ColumnMoveExecutor({ client });
  const originalTree = planRebuild(originalLayout, 2).originalTree;

  await executor.rollback({
    layout: originalLayout,
    originalColumns: null,
    originalTree,
    ids: new Map(originalLayout.panes.map((pane) => [pane.pane_id, pane.pane_id])),
    focusLogicalId: 'p4',
  });

  assert.deepEqual(client.calls, [
    ['moveToNewTab', 'p2', 'w1'],
    ['moveToTab', 'p3', 'stage', 'down', 'p2', 0.5, {}],
    ['moveToTab', 'p4', 'stage', 'down', 'p3', 0.5, {}],
    ['moveToTab', 'p3', 't1', 'down', 'p1', 0.5, {}],
    ['moveToTab', 'p2', 't1', 'right', 'p1', 0.5, {}],
    ['moveToTab', 'p4', 't1', 'right', 'p3', 0.5, { focus: true }],
  ]);
});

test('no-op performs no socket operations', async () => {
  const client = new FakeClient(null);
  const executor = new ColumnMoveExecutor({ client });
  const result = await executor.execute({
    layout: { tab_id: 't1', workspace_id: 'w1' },
    originalColumns: [['p1']],
    plan: planMove([['p1']], 'p1', 'right'),
  });

  assert.deepEqual(result, { changed: false, paneId: 'p1', columns: [['p1']] });
  assert.deepEqual(client.calls, []);
});

test('failure runs best-effort rollback, notifies, and rethrows the original error', async () => {
  const client = new FakeClient(oneColumn(['p2', 'p1']));
  client.moveToTab = async (...args) => {
    client.calls.push(['moveToTab', ...args]);
    const error = new Error('injected move failure');
    error.ambiguous = true;
    throw error;
  };
  class RecordingExecutor extends ColumnMoveExecutor {
    async reconcileAfterAmbiguousFailure(context) {
      client.calls.push(['reconcile', context.layout.workspace_id]);
      return [
        { pane_id: 'p1', terminal_id: 'term-p1', tab_id: 'stage' },
        { pane_id: 'p2', terminal_id: 'term-p2', tab_id: 't1' },
      ];
    }
    async rollback(context) {
      client.calls.push(['rollback', context.originalColumns]);
    }
  }
  const executor = new RecordingExecutor({ client });

  await assert.rejects(
    () => executor.execute({
      layout: { tab_id: 't1', workspace_id: 'w1' },
      originalColumns: [['p1'], ['p2']],
      plan: planMove([['p1'], ['p2']], 'p1', 'right'),
    }),
    /injected move failure/,
  );

  assert.deepEqual(client.calls.slice(-3), [
    ['reconcile', 'w1'],
    ['rollback', [['p1'], ['p2']]],
    ['notify', 'Column move failed', 'injected move failure'],
  ]);
});

test('unstable ambiguous outcome is not followed by rollback mutations', async () => {
  const client = new FakeClient(oneColumn(['p2', 'p1']));
  client.moveToTab = async () => {
    const error = new Error('ambiguous move');
    error.ambiguous = true;
    throw error;
  };
  const calls = [];
  class UnstableExecutor extends ColumnMoveExecutor {
    async reconcileAfterAmbiguousFailure() { throw new Error('never stabilized'); }
    async rollback() { calls.push('rollback'); }
  }
  const executor = new UnstableExecutor({ client, logger: { error() {} } });

  await assert.rejects(
    () => executor.execute({
      layout: { tab_id: 't1', workspace_id: 'w1' },
      originalColumns: [['p1'], ['p2']],
      plan: planMove([['p1'], ['p2']], 'p1', 'right'),
    }),
    (error) => error.message === 'ambiguous move'
      && error.reconciliationError?.message === 'never stabilized',
  );
  assert.deepEqual(calls, []);
});

test('stable reconciliation remaps pane ids by terminal identity before rollback', async () => {
  const client = new FakeClient(null);
  const calls = [];
  class RemappingExecutor extends ColumnMoveExecutor {
    async reconcileAfterAmbiguousFailure() {
      return [
        { pane_id: 'new-p1', terminal_id: 'term-p1', tab_id: 'stage' },
        { pane_id: 'p2', terminal_id: 'term-p2', tab_id: 't1' },
      ];
    }
    async rollback(context) { calls.push([...context.ids.entries()]); }
  }
  const executor = new RemappingExecutor({ client });
  const transaction = {
    layout: { workspace_id: 'w1' },
    originalColumns: [['p1'], ['p2']],
    ids: new Map([['p1', 'p1'], ['p2', 'p2']]),
    terminalIds: new Map([['p1', 'term-p1'], ['p2', 'term-p2']]),
    focusLogicalId: 'p1',
    rollbackPromise: null,
    reconciliationError: null,
  };

  await executor.rollbackTransaction(transaction, { reconcile: true });
  assert.deepEqual(calls, [[['p1', 'new-p1'], ['p2', 'p2']]]);
});

test('ambiguous failure reconciliation waits for three stable live-pane snapshots', async () => {
  const client = new FakeClient(null);
  const snapshots = [
    [{ pane_id: 'p1', tab_id: 'stage' }],
    [{ pane_id: 'p1', tab_id: 't1' }],
    [{ pane_id: 'p1', tab_id: 't1' }],
    [{ pane_id: 'p1', tab_id: 't1' }],
  ];
  client.listPanes = async (workspaceId) => {
    client.calls.push(['listPanes', workspaceId]);
    return snapshots.shift();
  };
  const executor = new ColumnMoveExecutor({
    client,
    settleDelayMs: 0,
    settleConsecutive: 3,
    settleAttempts: 10,
  });

  await executor.reconcileAfterAmbiguousFailure({ layout: { workspace_id: 'w1' } });
  assert.equal(client.calls.length, 4);
});

test('rollback restores focus even when ratio normalization fails', async () => {
  const client = new FakeClient(null);
  client.listPanes = async () => [
    { pane_id: 'p1', tab_id: 't1' },
    { pane_id: 'p2', tab_id: 't1' },
  ];
  class RatioFailingExecutor extends ColumnMoveExecutor {
    async normalize() { throw new Error('ratio repair failed'); }
  }
  const executor = new RatioFailingExecutor({ client });

  await assert.rejects(
    () => executor.rollback({
      layout: { tab_id: 't1', workspace_id: 'w1' },
      originalColumns: [['p1'], ['p2']],
      ids: new Map([['p1', 'p1'], ['p2', 'p2']]),
      focusLogicalId: 'p2',
    }),
    /ratio repair failed/,
  );
  assert.equal(client.calls.some(([name, paneId]) => name === 'focus' && paneId === 'p2'), true);
});

test('rollbackActive uses the current transaction and clears it after execution', async () => {
  const client = new FakeClient(null);
  let finish;
  const calls = [];
  class HoldingExecutor extends ColumnMoveExecutor {
    executeChanged() {
      return new Promise((resolve) => { finish = resolve; });
    }
    async rollback(context) { calls.push(context.originalColumns); }
    async reconcileAfterAmbiguousFailure() { return []; }
  }
  const executor = new HoldingExecutor({ client });
  const execution = executor.execute({
    layout: { tab_id: 't1', workspace_id: 'w1' },
    originalColumns: [['p1'], ['p2']],
    plan: planMove([['p1'], ['p2']], 'p1', 'right'),
  });
  await new Promise((resolve) => setImmediate(resolve));

  const cleanup = executor.rollbackActive();
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(calls, []);
  finish({ changed: true });
  assert.equal(await cleanup, true);
  assert.deepEqual(calls, [[['p1'], ['p2']]]);
  await execution;
  assert.equal(await executor.rollbackActive(), false);
});

test('abort during a mutation quiesces forward execution before rollback', async () => {
  const client = new FakeClient(oneColumn(['p2', 'p1']));
  let finishMove;
  let moveStarted;
  const started = new Promise((resolve) => { moveStarted = resolve; });
  client.moveToNewTab = async () => {
    moveStarted();
    return new Promise((resolve) => { finishMove = resolve; });
  };
  const calls = [];
  class AbortAwareExecutor extends ColumnMoveExecutor {
    async reconcileAfterAmbiguousFailure() {
      return [
        { pane_id: 'p1', terminal_id: 'term-p1', tab_id: 'stage' },
        { pane_id: 'p2', terminal_id: 'term-p2', tab_id: 't1' },
      ];
    }
    async rollback() { calls.push('rollback'); }
  }
  const executor = new AbortAwareExecutor({ client });
  const execution = executor.execute({
    layout: { tab_id: 't1', workspace_id: 'w1' },
    originalColumns: [['p1'], ['p2']],
    plan: planMove([['p1'], ['p2']], 'p1', 'right'),
  });
  await started;

  const cleanup = executor.rollbackActive();
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(calls, []);
  finishMove({ pane: { pane_id: 'p1' }, created_tab: { tab_id: 'stage' } });

  await assert.rejects(() => execution, /aborted/i);
  assert.equal(await cleanup, true);
  assert.deepEqual(calls, ['rollback']);
  assert.equal(client.calls.some(([name]) => name === 'moveToTab'), false);
});

test('rollback failure does not mask the original operation error', async () => {
  const client = new FakeClient(oneColumn(['p2', 'p1']));
  client.moveToNewTab = async () => { throw new Error('original failure'); };
  class BrokenRollbackExecutor extends ColumnMoveExecutor {
    async rollback() { throw new Error('rollback failure'); }
  }
  const executor = new BrokenRollbackExecutor({ client, logger: { error() {} } });

  await assert.rejects(
    () => executor.execute({
      layout: { tab_id: 't1', workspace_id: 'w1' },
      originalColumns: [['p1'], ['p2']],
      plan: planMove([['p1'], ['p2']], 'p1', 'right'),
    }),
    (error) => error.message === 'original failure'
      && error.rollbackError?.message === 'rollback failure',
  );
});
