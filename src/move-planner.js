'use strict';

const { reduceMove } = require('./layout-model');

function locate(columns, paneId) {
  for (let columnIndex = 0; columnIndex < columns.length; columnIndex += 1) {
    const rowIndex = columns[columnIndex].indexOf(paneId);
    if (rowIndex !== -1) return { columnIndex, rowIndex };
  }
  throw new Error(`pane not found: ${paneId}`);
}

function planMove(columns, paneId, direction) {
  const source = locate(columns, paneId);
  const reduced = reduceMove(columns, paneId, direction);
  if (!reduced.changed) {
    return {
      changed: false,
      kind: 'noop',
      paneId,
      direction,
      columns: reduced.columns,
    };
  }

  if (direction === 'up' || direction === 'down') {
    const targetRow = source.rowIndex + (direction === 'up' ? -1 : 1);
    return {
      changed: true,
      kind: 'swap',
      paneId,
      targetPaneId: columns[source.columnIndex][targetRow],
      direction,
      columns: reduced.columns,
    };
  }

  const delta = direction === 'left' ? -1 : 1;
  const destination = source.columnIndex + delta;
  if (destination >= 0 && destination < columns.length) {
    const destinationColumn = columns[destination];
    return {
      changed: true,
      kind: 'append',
      paneId,
      direction,
      destinationBottomId: destinationColumn[destinationColumn.length - 1],
      columns: reduced.columns,
    };
  }

  const remaining = columns[source.columnIndex].filter((id) => id !== paneId);
  return {
    changed: true,
    kind: 'create-edge',
    paneId,
    direction,
    anchorId: remaining[0],
    extraIds: remaining.slice(1),
    columns: reduced.columns,
  };
}

module.exports = { planMove };
