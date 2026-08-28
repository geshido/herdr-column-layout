'use strict';

const { InvalidColumnLayoutError } = require('./layout-model');

function area(rect) {
  return rect.width * rect.height;
}

function sameRect(a, b) {
  return a.x === b.x && a.y === b.y && a.width === b.width && a.height === b.height;
}

function contains(outer, inner) {
  return outer.x <= inner.x
    && outer.y <= inner.y
    && outer.x + outer.width >= inner.x + inner.width
    && outer.y + outer.height >= inner.y + inner.height;
}

function buildLayoutTree(layout) {
  const panes = (layout.panes || []).map((pane) => ({
    type: 'pane',
    pane_id: pane.pane_id,
    rect: pane.rect,
  }));
  const splits = (layout.splits || []).map((split) => ({
    type: 'split',
    id: split.id,
    direction: split.direction,
    ratio: split.ratio,
    rect: split.rect,
  }));

  if (splits.length === 0) {
    if (panes.length !== 1 || !sameRect(panes[0].rect, layout.area)) {
      throw new Error('layout without splits must contain exactly one full-area pane');
    }
    return panes[0];
  }

  const roots = splits.filter((split) => sameRect(split.rect, layout.area));
  if (roots.length !== 1) throw new Error('layout must have exactly one root split');
  const root = roots[0];
  const allNodes = [...splits, ...panes];
  const childrenByParent = new Map(splits.map((split) => [split.id, []]));

  for (const node of allNodes) {
    if (node === root) continue;
    const candidates = splits
      .filter((split) => split !== node
        && contains(split.rect, node.rect)
        && area(split.rect) > area(node.rect))
      .sort((a, b) => area(a.rect) - area(b.rect));
    if (candidates.length === 0) {
      throw new Error(`node ${node.id || node.pane_id} has no parent split`);
    }
    childrenByParent.get(candidates[0].id).push(node);
  }

  function attach(split) {
    const children = childrenByParent.get(split.id);
    if (children.length !== 2) {
      throw new Error(`split ${split.id} must have exactly two children`);
    }
    children.sort(split.direction === 'right'
      ? (a, b) => a.rect.x - b.rect.x
      : (a, b) => a.rect.y - b.rect.y);
    const [first, second] = children.map((child) => (
      child.type === 'split' ? attach(child) : child
    ));
    return { ...split, first, second };
  }

  return attach(root);
}

function leafCount(node) {
  if (node.type === 'pane') return 1;
  return leafCount(node.first) + leafCount(node.second);
}

function columnCount(node) {
  if (node.type === 'pane') return 1;
  if (node.direction === 'right') {
    return columnCount(node.first) + columnCount(node.second);
  }
  const first = columnCount(node.first);
  const second = columnCount(node.second);
  if (first !== second) {
    throw new Error(`down split ${node.id} contains incompatible column groups`);
  }
  return first;
}

function assertColumnTree(root) {
  function visit(node, insideColumn) {
    if (node.type === 'pane') return;
    if (insideColumn && node.direction === 'right') {
      throw new InvalidColumnLayoutError(
        `row-first split ${node.id} is not a column-oriented tree`,
      );
    }
    const childInsideColumn = insideColumn || node.direction === 'down';
    visit(node.first, childInsideColumn);
    visit(node.second, childInsideColumn);
  }
  visit(root, false);
  return root;
}

function planEqualRatios(root) {
  const plans = [];

  function visit(node, path) {
    if (node.type === 'pane') return;
    const numerator = node.direction === 'right'
      ? columnCount(node.first)
      : leafCount(node.first);
    const denominator = node.direction === 'right'
      ? columnCount(node)
      : leafCount(node);
    plans.push({ splitId: node.id, path, ratio: numerator / denominator });
    visit(node.first, [...path, false]);
    visit(node.second, [...path, true]);
  }

  visit(root, []);
  return plans;
}

module.exports = {
  assertColumnTree,
  buildLayoutTree,
  planEqualRatios,
};
