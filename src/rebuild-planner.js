'use strict';

const { buildLayoutTree } = require('./layout-tree');

function readingOrderPaneIds(layout) {
  return [...(layout.panes || [])]
    .sort((left, right) => left.rect.y - right.rect.y
      || left.rect.x - right.rect.x
      || left.pane_id.localeCompare(right.pane_id))
    .map((pane) => pane.pane_id);
}

function columnsForCount(ids, requestedColumnCount) {
  if (!Number.isInteger(requestedColumnCount)
    || requestedColumnCount < 1
    || requestedColumnCount > 4) {
    throw new RangeError('column count must be between 1 and 4');
  }
  if (ids.length === 0) throw new Error('cannot rebuild an empty layout');
  const columnCount = Math.min(ids.length, requestedColumnCount);
  const columns = Array.from({ length: columnCount }, () => []);
  ids.forEach((paneId, index) => columns[index % columnCount].push(paneId));
  return columns;
}

function paneNode(paneId) {
  return { type: 'pane', pane_id: paneId };
}

function buildSpine(items, direction, buildItem) {
  if (items.length === 1) return buildItem(items[0]);
  return {
    type: 'split',
    direction,
    ratio: 1 / items.length,
    first: buildItem(items[0]),
    second: buildSpine(items.slice(1), direction, buildItem),
  };
}

function buildColumnTree(columns) {
  if (!Array.isArray(columns) || columns.length === 0 || columns.some((column) => column.length === 0)) {
    throw new Error('columns must contain at least one pane each');
  }
  const buildColumn = (column) => buildSpine(column, 'down', paneNode);
  return buildSpine(columns, 'right', buildColumn);
}

function firstPaneId(tree) {
  return tree.type === 'pane' ? tree.pane_id : firstPaneId(tree.first);
}

function paneIds(tree) {
  if (tree.type === 'pane') return [tree.pane_id];
  return [...paneIds(tree.first), ...paneIds(tree.second)];
}

function planTreeInsertions(tree) {
  if (tree.type === 'pane') return [];
  return [
    {
      paneId: firstPaneId(tree.second),
      targetPaneId: firstPaneId(tree.first),
      direction: tree.direction,
      ratio: tree.ratio,
    },
    ...planTreeInsertions(tree.first),
    ...planTreeInsertions(tree.second),
  ];
}

function swapPaneIds(tree, leftPaneId, rightPaneId) {
  if (tree.type === 'pane') {
    let paneId = tree.pane_id;
    if (paneId === leftPaneId) paneId = rightPaneId;
    else if (paneId === rightPaneId) paneId = leftPaneId;
    return { ...tree, pane_id: paneId };
  }
  return {
    ...tree,
    first: swapPaneIds(tree.first, leftPaneId, rightPaneId),
    second: swapPaneIds(tree.second, leftPaneId, rightPaneId),
  };
}

function planRebuild(layout, requestedColumnCount) {
  const originalTree = buildLayoutTree(layout);
  const columns = columnsForCount(readingOrderPaneIds(layout), requestedColumnCount);
  return {
    changed: true,
    kind: 'rebuild',
    paneId: layout.focused_pane_id,
    columns,
    originalTree,
    targetTree: buildColumnTree(columns),
  };
}

module.exports = {
  buildColumnTree,
  columnsForCount,
  firstPaneId,
  paneIds,
  planRebuild,
  planTreeInsertions,
  readingOrderPaneIds,
  swapPaneIds,
};
