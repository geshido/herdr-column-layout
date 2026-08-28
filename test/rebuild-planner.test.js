'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  buildColumnTree,
  columnsForCount,
  firstPaneId,
  paneIds,
  planRebuild,
  planTreeInsertions,
  readingOrderPaneIds,
  swapPaneIds,
} = require('../src/rebuild-planner');

function rowFirstGrid() {
  return {
    area: { x: 0, y: 0, width: 100, height: 100 },
    workspace_id: 'w1', tab_id: 't1', focused_pane_id: 'p4',
    panes: [
      { pane_id: 'p4', rect: { x: 50, y: 50, width: 50, height: 50 } },
      { pane_id: 'p1', rect: { x: 0, y: 0, width: 50, height: 50 } },
      { pane_id: 'p3', rect: { x: 0, y: 50, width: 50, height: 50 } },
      { pane_id: 'p2', rect: { x: 50, y: 0, width: 50, height: 50 } },
    ],
    splits: [
      { id: 'root', direction: 'down', ratio: 0.5, rect: { x: 0, y: 0, width: 100, height: 100 } },
      { id: 'top', direction: 'right', ratio: 0.5, rect: { x: 0, y: 0, width: 100, height: 50 } },
      { id: 'bottom', direction: 'right', ratio: 0.5, rect: { x: 0, y: 50, width: 100, height: 50 } },
    ],
  };
}

test('orders arbitrary panes top-to-bottom and left-to-right', () => {
  assert.deepEqual(readingOrderPaneIds(rowFirstGrid()), ['p1', 'p2', 'p3', 'p4']);
});

test('distributes reading order row-major across the requested columns', () => {
  assert.deepEqual(columnsForCount(['p1', 'p2', 'p3', 'p4', 'p5'], 3), [
    ['p1', 'p4'],
    ['p2', 'p5'],
    ['p3'],
  ]);
  assert.deepEqual(columnsForCount(['p1', 'p2'], 4), [['p1'], ['p2']]);
  assert.throws(() => columnsForCount(['p1'], 0), /between 1 and 4/);
});

test('builds a canonical equal-ratio column-first tree and insertion sequence', () => {
  const tree = buildColumnTree([['p1', 'p3'], ['p2', 'p4']]);

  assert.equal(firstPaneId(tree), 'p1');
  assert.deepEqual(paneIds(tree), ['p1', 'p3', 'p2', 'p4']);
  assert.deepEqual(planTreeInsertions(tree), [
    { paneId: 'p2', targetPaneId: 'p1', direction: 'right', ratio: 0.5 },
    { paneId: 'p3', targetPaneId: 'p1', direction: 'down', ratio: 0.5 },
    { paneId: 'p4', targetPaneId: 'p2', direction: 'down', ratio: 0.5 },
  ]);
});

test('swaps logical leaf positions without changing tree shape or ratios', () => {
  const tree = buildColumnTree([['p1', 'p3'], ['p2']]);
  const swapped = swapPaneIds(tree, 'p1', 'p2');
  assert.deepEqual(paneIds(swapped), ['p2', 'p3', 'p1']);
  assert.equal(swapped.direction, tree.direction);
  assert.equal(swapped.ratio, tree.ratio);
});

test('plans row-first grid rebuild into a supported two-column tree', () => {
  const plan = planRebuild(rowFirstGrid(), 2);
  assert.equal(plan.kind, 'rebuild');
  assert.equal(plan.paneId, 'p4');
  assert.deepEqual(plan.columns, [['p1', 'p3'], ['p2', 'p4']]);
  assert.equal(plan.changed, true);
  assert.deepEqual(paneIds(plan.originalTree), ['p1', 'p2', 'p3', 'p4']);
});
