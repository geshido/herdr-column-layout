'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { planMove } = require('../src/move-planner');

test('plans append to the bottom of an existing right column', () => {
  assert.deepEqual(planMove([['p1'], ['p2', 'p3']], 'p1', 'right'), {
    changed: true,
    kind: 'append',
    paneId: 'p1',
    direction: 'right',
    destinationBottomId: 'p3',
    columns: [['p2', 'p3', 'p1']],
  });
});

test('plans append left while preserving a nonempty source column', () => {
  assert.deepEqual(planMove([['p1'], ['p2', 'p3']], 'p3', 'left'), {
    changed: true,
    kind: 'append',
    paneId: 'p3',
    direction: 'left',
    destinationBottomId: 'p1',
    columns: [['p1', 'p3'], ['p2']],
  });
});

test('plans a new right edge column with an anchor and ordered extras', () => {
  assert.deepEqual(planMove([['p1', 'p2', 'p3', 'p4']], 'p3', 'right'), {
    changed: true,
    kind: 'create-edge',
    paneId: 'p3',
    direction: 'right',
    anchorId: 'p1',
    extraIds: ['p2', 'p4'],
    columns: [['p1', 'p2', 'p4'], ['p3']],
  });
});

test('plans a new left edge column', () => {
  assert.deepEqual(planMove([['p1', 'p2']], 'p2', 'left'), {
    changed: true,
    kind: 'create-edge',
    paneId: 'p2',
    direction: 'left',
    anchorId: 'p1',
    extraIds: [],
    columns: [['p2'], ['p1']],
  });
});

test('plans vertical movement as a direct swap', () => {
  assert.deepEqual(planMove([['p1', 'p2', 'p3']], 'p2', 'up'), {
    changed: true,
    kind: 'swap',
    paneId: 'p2',
    targetPaneId: 'p1',
    direction: 'up',
    columns: [['p2', 'p1', 'p3']],
  });
});

test('returns no-op at an edge', () => {
  assert.deepEqual(planMove([['p1'], ['p2']], 'p2', 'right'), {
    changed: false,
    kind: 'noop',
    paneId: 'p2',
    direction: 'right',
    columns: [['p1'], ['p2']],
  });
});
