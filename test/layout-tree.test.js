'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { assertColumnTree, buildLayoutTree, planEqualRatios } = require('../src/layout-tree');

const layout = {
  area: { x: 0, y: 0, width: 120, height: 60 },
  panes: [
    { pane_id: 'p4', rect: { x: 80, y: 30, width: 40, height: 30 } },
    { pane_id: 'p1', rect: { x: 0, y: 0, width: 40, height: 60 } },
    { pane_id: 'p3', rect: { x: 80, y: 0, width: 40, height: 30 } },
    { pane_id: 'p2', rect: { x: 40, y: 0, width: 40, height: 60 } },
  ],
  splits: [
    { id: 'opaque-root', direction: 'right', ratio: 1 / 3, rect: { x: 0, y: 0, width: 120, height: 60 } },
    { id: 'opaque-rest', direction: 'right', ratio: 0.5, rect: { x: 40, y: 0, width: 80, height: 60 } },
    { id: 'opaque-column', direction: 'down', ratio: 0.5, rect: { x: 80, y: 0, width: 40, height: 60 } },
  ],
};

test('buildLayoutTree reconstructs ordered binary children by rect containment', () => {
  const root = buildLayoutTree(layout);

  assert.equal(root.type, 'split');
  assert.equal(root.id, 'opaque-root');
  assert.equal(root.first.type, 'pane');
  assert.equal(root.first.pane_id, 'p1');
  assert.equal(root.second.id, 'opaque-rest');
  assert.equal(root.second.first.pane_id, 'p2');
  assert.equal(root.second.second.id, 'opaque-column');
  assert.equal(root.second.second.first.pane_id, 'p3');
  assert.equal(root.second.second.second.pane_id, 'p4');
});

test('buildLayoutTree supports a one-pane tab', () => {
  const root = buildLayoutTree({
    area: { x: 2, y: 3, width: 10, height: 20 },
    panes: [{ pane_id: 'only', rect: { x: 2, y: 3, width: 10, height: 20 } }],
    splits: [],
  });

  assert.equal(root.type, 'pane');
  assert.equal(root.pane_id, 'only');
});

test('buildLayoutTree rejects malformed topology', () => {
  assert.throws(
    () => buildLayoutTree({ ...layout, splits: layout.splits.slice(0, 2) }),
    /exactly two children/,
  );
});

test('planEqualRatios counts logical columns for right splits and panes for down splits', () => {
  const root = buildLayoutTree(layout);

  assert.deepEqual(planEqualRatios(root), [
    { splitId: 'opaque-root', path: [], ratio: 1 / 3 },
    { splitId: 'opaque-rest', path: [true], ratio: 1 / 2 },
    { splitId: 'opaque-column', path: [true, true], ratio: 1 / 2 },
  ]);
});

test('assertColumnTree rejects a row-first 2x2 tree despite columnar leaf geometry', () => {
  const rowFirst = {
    area: { x: 0, y: 0, width: 100, height: 100 },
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

  assert.throws(() => assertColumnTree(buildLayoutTree(rowFirst)), /row-first/i);
  assert.doesNotThrow(() => assertColumnTree(buildLayoutTree(layout)));
});

test('planEqualRatios handles uneven binary grouping', () => {
  const uneven = {
    area: { x: 0, y: 0, width: 100, height: 100 },
    panes: [
      { pane_id: 'p1', rect: { x: 0, y: 0, width: 50, height: 25 } },
      { pane_id: 'p2', rect: { x: 0, y: 25, width: 50, height: 25 } },
      { pane_id: 'p3', rect: { x: 0, y: 50, width: 50, height: 50 } },
      { pane_id: 'p4', rect: { x: 50, y: 0, width: 50, height: 100 } },
    ],
    splits: [
      { id: 'root', direction: 'right', ratio: 0.5, rect: { x: 0, y: 0, width: 100, height: 100 } },
      { id: 'left', direction: 'down', ratio: 0.5, rect: { x: 0, y: 0, width: 50, height: 100 } },
      { id: 'left-top', direction: 'down', ratio: 0.5, rect: { x: 0, y: 0, width: 50, height: 50 } },
    ],
  };

  assert.deepEqual(planEqualRatios(buildLayoutTree(uneven)), [
    { splitId: 'root', path: [], ratio: 1 / 2 },
    { splitId: 'left', path: [false], ratio: 2 / 3 },
    { splitId: 'left-top', path: [false, false], ratio: 1 / 2 },
  ]);
});
