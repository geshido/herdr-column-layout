'use strict';

const { InvalidColumnLayoutError, parseColumns } = require('./layout-model');
const { assertColumnTree, buildLayoutTree } = require('./layout-tree');
const { planMove } = require('./move-planner');
const { planRebuild } = require('./rebuild-planner');

class ColumnLayoutApp {
  constructor({ client, executor, lock }) {
    if (!client || !executor || !lock) {
      throw new TypeError('client, executor, and lock are required');
    }
    this.client = client;
    this.executor = executor;
    this.lock = lock;
  }

  async rebuild(paneId, columnCount) {
    return this.lock.runExclusive(async () => {
      const { layout, panes } = await this.snapshotContext(paneId);
      const plan = planRebuild(layout, columnCount);
      return this.executor.execute({
        layout,
        originalColumns: null,
        plan,
        initialPanes: panes,
      });
    });
  }

  async snapshotContext(paneId) {
    const snapshot = await this.client.snapshot();
    const pane = snapshot.panes.find((candidate) => candidate.pane_id === paneId);
    if (!pane) throw new Error(`pane not found in session snapshot: ${paneId}`);
    const layout = snapshot.layouts.find((candidate) => candidate.tab_id === pane.tab_id);
    if (!layout) throw new Error(`layout not found in session snapshot: ${pane.tab_id}`);
    return { layout, panes: snapshot.panes };
  }

  async move(paneId, direction) {
    try {
      return await this.lock.runExclusive(async () => {
        const { layout, panes } = await this.snapshotContext(paneId);
        const originalColumns = parseColumns(layout);
        assertColumnTree(buildLayoutTree(layout));
        const plan = planMove(originalColumns, paneId, direction);
        return this.executor.execute({
          layout,
          originalColumns,
          plan,
          initialPanes: panes,
        });
      });
    } catch (error) {
      if (!(error instanceof InvalidColumnLayoutError)) throw error;
      await this.client.notify(
        'Column move unavailable',
        `The current tab is not a valid column layout: ${error.message}`,
      );
      return { changed: false, reason: error.code };
    }
  }
}

function rebuildColumnCountFromAction(action) {
  const match = /^rebuild-([1-4])$/.exec(action);
  if (!match) throw new Error(`unknown action: ${action}`);
  return Number(match[1]);
}

function directionFromAction(action) {
  const directions = {
    'move-left': 'left',
    'move-right': 'right',
    'move-up': 'up',
    'move-down': 'down',
  };
  const direction = directions[action];
  if (!direction) throw new Error(`unknown action: ${action}`);
  return direction;
}

module.exports = {
  ColumnLayoutApp,
  directionFromAction,
  rebuildColumnCountFromAction,
};
