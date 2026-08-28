'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  ColumnLayoutApp,
  directionFromAction,
  rebuildColumnCountFromAction,
} = require('../src/app');

function validLayout() {
  return {
    area: { x: 0, y: 0, width: 100, height: 50 },
    tab_id: 't1', workspace_id: 'w1',
    panes: [
      { pane_id: 'p1', rect: { x: 0, y: 0, width: 50, height: 50 } },
      { pane_id: 'p2', rect: { x: 50, y: 0, width: 50, height: 50 } },
    ],
    splits: [
      { id: 'root', direction: 'right', ratio: 0.5, rect: { x: 0, y: 0, width: 100, height: 50 } },
    ],
  };
}

test('directionFromAction accepts only manifest move actions', () => {
  assert.equal(directionFromAction('move-left'), 'left');
  assert.equal(directionFromAction('move-right'), 'right');
  assert.equal(directionFromAction('move-up'), 'up');
  assert.equal(directionFromAction('move-down'), 'down');
  assert.throws(() => directionFromAction('normalize'), /unknown action/);
});

test('rebuildColumnCountFromAction accepts only rebuild actions 1 through 4', () => {
  assert.equal(rebuildColumnCountFromAction('rebuild-1'), 1);
  assert.equal(rebuildColumnCountFromAction('rebuild-4'), 4);
  assert.throws(() => rebuildColumnCountFromAction('rebuild-0'), /unknown action/);
  assert.throws(() => rebuildColumnCountFromAction('move-left'), /unknown action/);
});

test('move reads one session snapshot and executes a plan under the lock', async () => {
  const calls = [];
  const panes = [
    { pane_id: 'p1', tab_id: 't1', terminal_id: 'term-p1' },
    { pane_id: 'p2', tab_id: 't1', terminal_id: 'term-p2' },
  ];
  const client = {
    async snapshot() {
      calls.push(['snapshot']);
      return { layouts: [validLayout()], panes };
    },
    async notify() { throw new Error('unexpected notification'); },
  };
  const executor = {
    async execute(input) {
      calls.push(['execute', input]);
      return { changed: true };
    },
  };
  const lock = {
    async runExclusive(callback) {
      calls.push(['lock']);
      return callback();
    },
  };
  const app = new ColumnLayoutApp({ client, executor, lock });

  assert.deepEqual(await app.move('p1', 'right'), { changed: true });
  assert.equal(calls[0][0], 'lock');
  assert.deepEqual(calls[1], ['snapshot']);
  assert.equal(calls[2][0], 'execute');
  assert.deepEqual(calls[2][1].originalColumns, [['p1'], ['p2']]);
  assert.deepEqual(calls[2][1].initialPanes, panes);
  assert.equal(calls[2][1].plan.kind, 'append');
});

test('rebuild accepts an arbitrary row-first tree and passes a generic rebuild plan', async () => {
  const calls = [];
  const layout = {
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
  const panes = layout.panes.map((pane) => ({ ...pane, tab_id: 't1' }));
  const client = {
    async snapshot() { return { layouts: [layout], panes }; },
    async notify() { throw new Error('unexpected notification'); },
  };
  const executor = {
    async execute(input) { calls.push(input); return { changed: true, columns: input.plan.columns }; },
  };
  const lock = { async runExclusive(callback) { return callback(); } };
  const app = new ColumnLayoutApp({ client, executor, lock });

  const result = await app.rebuild('p4', 2);
  assert.deepEqual(result.columns, [['p1', 'p3'], ['p2', 'p4']]);
  assert.equal(calls[0].originalColumns, null);
  assert.equal(calls[0].plan.kind, 'rebuild');
  assert.deepEqual(calls[0].initialPanes, panes);
});

test('row-first 2x2 tree is refused before any pane mutation', async () => {
  const calls = [];
  const client = {
    async snapshot() {
      const layout = {
        area: { x: 0, y: 0, width: 100, height: 100 },
        tab_id: 't1', workspace_id: 'w1',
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
      return { layouts: [layout], panes: layout.panes.map((pane) => ({ ...pane, tab_id: 't1' })) };
    },
    async notify(title, body) { calls.push(['notify', title, body]); return true; },
  };
  const executor = { async execute() { calls.push(['execute']); } };
  const lock = { async runExclusive(callback) { return callback(); } };
  const app = new ColumnLayoutApp({ client, executor, lock });

  const result = await app.move('p1', 'right');
  assert.equal(result.reason, 'invalid-column-layout');
  assert.equal(calls.some(([name]) => name === 'execute'), false);
  assert.match(calls[0][2], /row-first/i);
});

test('invalid non-column layout is refused and notified without execution', async () => {
  const calls = [];
  const client = {
    async snapshot() {
      const layout = {
        area: { x: 0, y: 0, width: 100, height: 100 },
        tab_id: 't1', workspace_id: 'w1',
        panes: [
          { pane_id: 'p1', rect: { x: 0, y: 0, width: 50, height: 50 } },
          { pane_id: 'p2', rect: { x: 50, y: 0, width: 50, height: 50 } },
          { pane_id: 'p3', rect: { x: 0, y: 50, width: 100, height: 50 } },
        ],
        splits: [],
      };
      return { layouts: [layout], panes: layout.panes.map((pane) => ({ ...pane, tab_id: 't1' })) };
    },
    async notify(title, body) { calls.push(['notify', title, body]); return true; },
  };
  const executor = { async execute() { calls.push(['execute']); } };
  const lock = { async runExclusive(callback) { return callback(); } };
  const app = new ColumnLayoutApp({ client, executor, lock });

  const result = await app.move('p1', 'right');
  assert.equal(result.changed, false);
  assert.equal(result.reason, 'invalid-column-layout');
  assert.equal(calls.some(([name]) => name === 'execute'), false);
  assert.match(calls[0][2], /column/i);
});
