'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { parseColumns, reduceMove, InvalidColumnLayoutError } = require('../src/layout-model');

function layout(area, panes) {
  return {
    area,
    panes: panes.map(([pane_id, x, y, width, height]) => ({
      pane_id,
      rect: { x, y, width, height },
    })),
  };
}

test('parseColumns returns columns left-to-right and panes top-to-bottom', () => {
  const input = layout(
    { x: 0, y: 0, width: 100, height: 40 },
    [
      ['p3', 50, 0, 50, 40],
      ['p2', 0, 20, 50, 20],
      ['p1', 0, 0, 50, 20],
    ],
  );

  assert.deepEqual(parseColumns(input), [['p1', 'p2'], ['p3']]);
});

test('parseColumns accepts one full-height column', () => {
  const input = layout(
    { x: 10, y: 2, width: 90, height: 30 },
    [
      ['p1', 10, 2, 90, 10],
      ['p2', 10, 12, 90, 10],
      ['p3', 10, 22, 90, 10],
    ],
  );

  assert.deepEqual(parseColumns(input), [['p1', 'p2', 'p3']]);
});

for (const [name, input] of [
  ['T-shaped layout', layout(
    { x: 0, y: 0, width: 100, height: 40 },
    [
      ['p1', 0, 0, 50, 20],
      ['p2', 50, 0, 50, 20],
      ['p3', 0, 20, 100, 20],
    ],
  )],
  ['vertical gap', layout(
    { x: 0, y: 0, width: 100, height: 40 },
    [
      ['p1', 0, 0, 100, 15],
      ['p2', 0, 20, 100, 20],
    ],
  )],
  ['overlapping columns', layout(
    { x: 0, y: 0, width: 100, height: 40 },
    [
      ['p1', 0, 0, 60, 40],
      ['p2', 50, 0, 50, 40],
    ],
  )],
  ['horizontal gap', layout(
    { x: 0, y: 0, width: 100, height: 40 },
    [
      ['p1', 0, 0, 40, 40],
      ['p2', 50, 0, 50, 40],
    ],
  )],
]) {
  test(`parseColumns rejects ${name}`, () => {
    assert.throws(() => parseColumns(input), InvalidColumnLayoutError);
  });
}

test('right follows the approved three-column example', () => {
  let state = [['p1'], ['p2'], ['p3']];

  let result = reduceMove(state, 'p1', 'right');
  assert.equal(result.changed, true);
  assert.deepEqual(result.columns, [['p2', 'p1'], ['p3']]);

  result = reduceMove(result.columns, 'p1', 'right');
  assert.deepEqual(result.columns, [['p2'], ['p3', 'p1']]);

  result = reduceMove(result.columns, 'p1', 'right');
  assert.deepEqual(result.columns, [['p2'], ['p3'], ['p1']]);

  result = reduceMove(result.columns, 'p1', 'right');
  assert.equal(result.changed, false);
  assert.deepEqual(result.columns, [['p2'], ['p3'], ['p1']]);
});

test('mixed left/right moves follow the approved four-pane example', () => {
  let state = [['p1'], ['p2'], ['p3'], ['p4']];

  state = reduceMove(state, 'p1', 'right').columns;
  assert.deepEqual(state, [['p2', 'p1'], ['p3'], ['p4']]);

  state = reduceMove(state, 'p3', 'left').columns;
  assert.deepEqual(state, [['p2', 'p1', 'p3'], ['p4']]);

  state = reduceMove(state, 'p4', 'left').columns;
  assert.deepEqual(state, [['p2', 'p1', 'p3', 'p4']]);

  state = reduceMove(state, 'p3', 'right').columns;
  assert.deepEqual(state, [['p2', 'p1', 'p4'], ['p3']]);
});

test('left is a no-op for a singleton pane in the leftmost column', () => {
  const original = [['p1'], ['p2']];
  const result = reduceMove(original, 'p1', 'left');

  assert.equal(result.changed, false);
  assert.deepEqual(result.columns, original);
  assert.notEqual(result.columns, original);
});

test('up and down reorder panes only inside their column', () => {
  const original = [['p1', 'p2', 'p3'], ['p4']];

  assert.deepEqual(
    reduceMove(original, 'p2', 'up').columns,
    [['p2', 'p1', 'p3'], ['p4']],
  );
  assert.deepEqual(
    reduceMove(original, 'p2', 'down').columns,
    [['p1', 'p3', 'p2'], ['p4']],
  );
  assert.equal(reduceMove(original, 'p1', 'up').changed, false);
  assert.equal(reduceMove(original, 'p3', 'down').changed, false);
});

test('reduceMove rejects an unknown pane or direction', () => {
  assert.throws(() => reduceMove([['p1']], 'missing', 'right'), /pane not found/);
  assert.throws(() => reduceMove([['p1']], 'p1', 'diagonal'), /unsupported direction/);
});
