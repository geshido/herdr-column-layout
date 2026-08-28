'use strict';

class InvalidColumnLayoutError extends Error {
  constructor(message) {
    super(message);
    this.name = 'InvalidColumnLayoutError';
    this.code = 'invalid-column-layout';
  }
}

function cloneColumns(columns) {
  return columns.map((column) => [...column]);
}

function assertPositiveRect(rect, label) {
  for (const key of ['x', 'y', 'width', 'height']) {
    if (!Number.isInteger(rect?.[key])) {
      throw new InvalidColumnLayoutError(`${label} has invalid ${key}`);
    }
  }
  if (rect.width <= 0 || rect.height <= 0) {
    throw new InvalidColumnLayoutError(`${label} has non-positive dimensions`);
  }
}

function parseColumns(layout) {
  if (!layout || !Array.isArray(layout.panes) || layout.panes.length === 0) {
    throw new InvalidColumnLayoutError('layout has no panes');
  }
  assertPositiveRect(layout.area, 'layout area');

  const seen = new Set();
  const groups = new Map();
  for (const pane of layout.panes) {
    if (!pane?.pane_id || seen.has(pane.pane_id)) {
      throw new InvalidColumnLayoutError('layout has a missing or duplicate pane id');
    }
    seen.add(pane.pane_id);
    assertPositiveRect(pane.rect, `pane ${pane.pane_id}`);
    const key = `${pane.rect.x}:${pane.rect.width}`;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(pane);
  }

  const columns = [...groups.values()].sort((a, b) => a[0].rect.x - b[0].rect.x);
  let expectedX = layout.area.x;
  for (const column of columns) {
    const { x, width } = column[0].rect;
    if (x !== expectedX) {
      throw new InvalidColumnLayoutError('columns overlap or do not tile the layout width');
    }
    expectedX += width;

    column.sort((a, b) => a.rect.y - b.rect.y);
    let expectedY = layout.area.y;
    for (const pane of column) {
      if (pane.rect.x !== x || pane.rect.width !== width || pane.rect.y !== expectedY) {
        throw new InvalidColumnLayoutError(`column containing ${pane.pane_id} has a gap or overlap`);
      }
      expectedY += pane.rect.height;
    }
    if (expectedY !== layout.area.y + layout.area.height) {
      throw new InvalidColumnLayoutError('column does not tile the layout height');
    }
  }
  if (expectedX !== layout.area.x + layout.area.width) {
    throw new InvalidColumnLayoutError('columns do not tile the layout width');
  }

  return columns.map((column) => column.map((pane) => pane.pane_id));
}

function locatePane(columns, paneId) {
  for (let columnIndex = 0; columnIndex < columns.length; columnIndex += 1) {
    const rowIndex = columns[columnIndex].indexOf(paneId);
    if (rowIndex !== -1) return { columnIndex, rowIndex };
  }
  throw new Error(`pane not found: ${paneId}`);
}

function reduceMove(columns, paneId, direction) {
  if (!['left', 'right', 'up', 'down'].includes(direction)) {
    throw new Error(`unsupported direction: ${direction}`);
  }
  const next = cloneColumns(columns);
  const { columnIndex, rowIndex } = locatePane(next, paneId);
  const column = next[columnIndex];

  if (direction === 'up' || direction === 'down') {
    const targetRow = rowIndex + (direction === 'up' ? -1 : 1);
    if (targetRow < 0 || targetRow >= column.length) {
      return { changed: false, columns: next };
    }
    [column[rowIndex], column[targetRow]] = [column[targetRow], column[rowIndex]];
    return { changed: true, columns: next };
  }

  const delta = direction === 'left' ? -1 : 1;
  const targetColumnIndex = columnIndex + delta;
  if (targetColumnIndex >= 0 && targetColumnIndex < next.length) {
    next[targetColumnIndex].push(paneId);
    column.splice(rowIndex, 1);
    if (column.length === 0) next.splice(columnIndex, 1);
    return { changed: true, columns: next };
  }

  if (column.length === 1) {
    return { changed: false, columns: next };
  }

  column.splice(rowIndex, 1);
  if (direction === 'left') next.unshift([paneId]);
  else next.push([paneId]);
  return { changed: true, columns: next };
}

module.exports = {
  InvalidColumnLayoutError,
  parseColumns,
  reduceMove,
};
