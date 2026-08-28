'use strict';

const { parseColumns } = require('./layout-model');
const { assertColumnTree, buildLayoutTree, planEqualRatios } = require('./layout-tree');
const {
  firstPaneId,
  paneIds,
  planTreeInsertions,
  swapPaneIds,
} = require('./rebuild-planner');

class ColumnMoveExecutor {
  constructor({
    client,
    logger = console,
    settleDelayMs = 250,
    settleConsecutive = 4,
    settleAttempts = 30,
  }) {
    if (!client) throw new TypeError('client is required');
    this.client = client;
    this.logger = logger;
    this.settleDelayMs = settleDelayMs;
    this.settleConsecutive = settleConsecutive;
    this.settleAttempts = settleAttempts;
  }

  async execute({ layout, originalColumns, plan, initialPanes = null }) {
    if (!plan.changed) {
      return { changed: false, paneId: plan.paneId, columns: plan.columns };
    }

    const paneSnapshot = initialPanes || await this.client.listPanes(layout.workspace_id);
    const initialPaneById = new Map(paneSnapshot.map((pane) => [pane.pane_id, pane]));
    const originalTree = plan.originalTree || null;
    const logicalIds = originalTree ? paneIds(originalTree) : originalColumns.flat();
    const transaction = {
      layout,
      originalColumns,
      originalTree,
      ids: new Map(logicalIds.map((paneId) => [paneId, paneId])),
      terminalIds: new Map(logicalIds.map((paneId) => [
        paneId,
        initialPaneById.get(paneId)?.terminal_id || null,
      ])),
      focusLogicalId: plan.paneId,
      rollbackPromise: null,
      externalCleanupPromise: null,
      reconciliationError: null,
      abortRequested: false,
      forwardError: null,
    };
    let resolveForwardSettled;
    transaction.forwardSettled = new Promise((resolve) => {
      resolveForwardSettled = resolve;
    });
    this.activeTransaction = transaction;
    const forwardPromise = this.executeChanged({
      layout,
      originalColumns,
      plan,
      ids: transaction.ids,
      transaction,
    }).catch((error) => {
      transaction.forwardError = error;
      throw error;
    }).finally(resolveForwardSettled);

    try {
      try {
        return await forwardPromise;
      } catch (error) {
        if (transaction.abortRequested) {
          try {
            await transaction.externalCleanupPromise;
          } catch (rollbackError) {
            error.rollbackError = rollbackError;
          }
          throw error;
        }
        try {
          await this.rollbackTransaction(transaction, { reconcile: error.ambiguous === true });
        } catch (recoveryError) {
          if (transaction.reconciliationError === recoveryError) {
            error.reconciliationError = recoveryError;
          } else {
            error.rollbackError = recoveryError;
            this.logger.error?.(`column-layout rollback failed: ${recoveryError.message}`);
          }
        }
        if (transaction.reconciliationError) {
          error.reconciliationError = transaction.reconciliationError;
        }
        try {
          await this.client.notify('Column move failed', error.message);
        } catch (notificationError) {
          error.notificationError = notificationError;
        }
        throw error;
      }
    } finally {
      if (this.activeTransaction === transaction) this.activeTransaction = null;
    }
  }

  async rollbackTransaction(transaction, { reconcile }) {
    if (!transaction.rollbackPromise) {
      transaction.rollbackPromise = (async () => {
        if (reconcile) {
          let stablePanes;
          try {
            stablePanes = await this.reconcileAfterAmbiguousFailure({
              layout: transaction.layout,
            });
          } catch (error) {
            transaction.reconciliationError = error;
            this.logger.error?.(`column-layout reconciliation failed: ${error.message}`);
            throw error;
          }
          this.remapIdsFromStablePanes(transaction, stablePanes);
        }
        await this.rollback(transaction);
      })();
    }
    return transaction.rollbackPromise;
  }

  remapIdsFromStablePanes(transaction, stablePanes) {
    const paneByTerminalId = new Map(
      stablePanes
        .filter((pane) => pane.terminal_id)
        .map((pane) => [pane.terminal_id, pane]),
    );
    for (const [logicalId, terminalId] of transaction.terminalIds || []) {
      if (!terminalId) continue;
      const live = paneByTerminalId.get(terminalId);
      if (live?.pane_id) transaction.ids.set(logicalId, live.pane_id);
    }
  }

  async rollbackActive() {
    const transaction = this.activeTransaction;
    if (!transaction) return false;
    transaction.abortRequested = true;
    if (!transaction.externalCleanupPromise) {
      transaction.externalCleanupPromise = (async () => {
        await transaction.forwardSettled;
        await this.rollbackTransaction(transaction, {
          reconcile: transaction.forwardError?.ambiguous === true,
        });
      })();
    }
    await transaction.externalCleanupPromise;
    return true;
  }

  assertForwardAllowed(transaction) {
    if (!transaction?.abortRequested) return;
    const error = new Error('column move aborted for signal cleanup');
    error.code = 'action_aborted';
    throw error;
  }

  async executeChanged({ layout, originalColumns, plan, ids, transaction }) {
    const current = (logicalId) => ids.get(logicalId);
    const guard = () => this.assertForwardAllowed(transaction);
    let finalLayout = null;
    let reportedFocusedPaneId = null;
    const recordResultState = (result, layoutField) => {
      finalLayout = result?.[layoutField] || finalLayout;
      reportedFocusedPaneId = result?.focused_pane_id
        || result?.[layoutField]?.focused_pane_id
        || reportedFocusedPaneId;
    };
    const recordMove = (logicalId, result) => {
      const paneId = result?.pane?.pane_id;
      if (!paneId) throw new Error(`Herdr move returned no pane id for ${logicalId}`);
      ids.set(logicalId, paneId);
      recordResultState(result, 'target_layout');
      return paneId;
    };

    guard();
    if (plan.kind === 'swap') {
      const swapped = await this.client.swap(current(plan.paneId), current(plan.targetPaneId));
      recordResultState(swapped, 'layout');
      guard();
    } else if (plan.kind === 'append') {
      const staged = await this.client.moveToNewTab(
        current(plan.paneId),
        layout.workspace_id,
      );
      recordMove(plan.paneId, staged);
      guard();
      const returned = await this.client.moveToTab(
        current(plan.paneId),
        layout.tab_id,
        'down',
        current(plan.destinationBottomId),
        0.5,
        { focus: true },
      );
      recordMove(plan.paneId, returned);
      guard();
    } else if (plan.kind === 'create-edge') {
      const staged = await this.client.moveToNewTab(
        current(plan.paneId),
        layout.workspace_id,
      );
      recordMove(plan.paneId, staged);
      guard();
      const stagingTabId = staged?.created_tab?.tab_id;
      if (!stagingTabId) throw new Error('Herdr move returned no staging tab id');

      let stagingBottomId = current(plan.paneId);
      for (const extraId of plan.extraIds) {
        guard();
        const moved = await this.client.moveToTab(
          current(extraId),
          stagingTabId,
          'down',
          stagingBottomId,
          0.5,
        );
        stagingBottomId = recordMove(extraId, moved);
        guard();
      }

      const returned = await this.client.moveToTab(
        current(plan.paneId),
        layout.tab_id,
        'right',
        current(plan.anchorId),
        0.5,
        { focus: true },
      );
      recordMove(plan.paneId, returned);
      guard();
      if (plan.direction === 'left') {
        const swapped = await this.client.swap(current(plan.paneId), current(plan.anchorId));
        recordResultState(swapped, 'layout');
        guard();
      }

      let destinationBottomId = current(plan.anchorId);
      for (let index = 0; index < plan.extraIds.length; index += 1) {
        const extraId = plan.extraIds[index];
        guard();
        const remainingPaneCount = plan.extraIds.length + 1 - index;
        const moved = await this.client.moveToTab(
          current(extraId),
          layout.tab_id,
          'down',
          destinationBottomId,
          1 / remainingPaneCount,
        );
        destinationBottomId = recordMove(extraId, moved);
        guard();
      }
    } else if (plan.kind === 'rebuild') {
      const rebuilt = await this.rebuildTree({
        layout,
        targetTree: plan.targetTree,
        focusLogicalId: plan.paneId,
        ids,
        transaction,
      });
      finalLayout = rebuilt.layout;
      reportedFocusedPaneId = rebuilt.focusedPaneId;
      guard();
    } else {
      throw new Error(`unsupported move plan: ${plan.kind}`);
    }

    const focusedPaneId = current(plan.paneId);
    if (!finalLayout) throw new Error('Herdr mutation returned no final layout');
    guard();
    const actualColumns = parseColumns(finalLayout);
    const expectedColumns = plan.columns.map((column) => column.map(current));
    if (!sameColumns(actualColumns, expectedColumns)) {
      throw new Error(
        `column layout mismatch: expected ${JSON.stringify(expectedColumns)}, got ${JSON.stringify(actualColumns)}`,
      );
    }
    if (plan.kind !== 'swap') {
      guard();
      await this.normalize(layout.tab_id, focusedPaneId, transaction, finalLayout);
    }
    guard();
    if (reportedFocusedPaneId !== focusedPaneId) await this.client.focus(focusedPaneId);

    return {
      changed: true,
      paneId: focusedPaneId,
      columns: actualColumns,
    };
  }

  async reconcileAfterAmbiguousFailure({ layout }) {
    let previous = null;
    let consecutive = 0;
    for (let attempt = 0; attempt < this.settleAttempts; attempt += 1) {
      const panes = await this.client.listPanes(layout.workspace_id);
      const signature = JSON.stringify(
        panes
          .map((pane) => ({
            pane_id: pane.pane_id,
            tab_id: pane.tab_id,
            terminal_id: pane.terminal_id || null,
          }))
          .sort((a, b) => a.pane_id.localeCompare(b.pane_id)),
      );
      consecutive = signature === previous ? consecutive + 1 : 1;
      if (consecutive >= this.settleConsecutive) return panes;
      previous = signature;
      await delay(this.settleDelayMs);
    }
    throw new Error('Herdr pane placement did not settle after an ambiguous mutation');
  }

  async normalize(tabId, paneId, transaction = null, knownLayout = null) {
    this.assertForwardAllowed(transaction);
    const layout = knownLayout || await this.client.layout(paneId);
    this.assertForwardAllowed(transaction);
    parseColumns(layout);
    const root = assertColumnTree(buildLayoutTree(layout));
    const ratioBySplitId = new Map(layout.splits.map((split) => [split.id, split.ratio]));
    for (const plan of planEqualRatios(root)) {
      const currentRatio = ratioBySplitId.get(plan.splitId);
      if (Number.isFinite(currentRatio) && Math.abs(currentRatio - plan.ratio) < 1e-9) continue;
      this.assertForwardAllowed(transaction);
      await this.client.setSplitRatio({
        tabId,
        path: plan.path,
        ratio: plan.ratio,
      });
      this.assertForwardAllowed(transaction);
    }
  }

  async rebuildTree({ layout, targetTree, focusLogicalId, ids, transaction = null }) {
    const current = (logicalId) => ids.get(logicalId);
    const guard = () => this.assertForwardAllowed(transaction);
    const recordMove = (logicalId, result) => {
      const paneId = result?.pane?.pane_id;
      if (!paneId) throw new Error(`tree rebuild returned no pane id for ${logicalId}`);
      ids.set(logicalId, paneId);
      return paneId;
    };
    const survivorLogicalId = firstPaneId(targetTree);
    const stagedLogicalIds = paneIds(targetTree).filter((logicalId) => logicalId !== survivorLogicalId);
    if (stagedLogicalIds.length === 0) {
      const onlyLayout = await this.client.layout(current(survivorLogicalId));
      return { layout: onlyLayout, focusedPaneId: onlyLayout.focused_pane_id };
    }

    guard();
    const firstStagedLogicalId = stagedLogicalIds[0];
    const firstStaged = await this.client.moveToNewTab(
      current(firstStagedLogicalId),
      layout.workspace_id,
    );
    let stagingBottomId = recordMove(firstStagedLogicalId, firstStaged);
    const stagingTabId = firstStaged?.created_tab?.tab_id;
    if (!stagingTabId) throw new Error('tree rebuild received no staging tab id');
    guard();

    for (const logicalId of stagedLogicalIds.slice(1)) {
      const moved = await this.client.moveToTab(
        current(logicalId),
        stagingTabId,
        'down',
        stagingBottomId,
        0.5,
      );
      stagingBottomId = recordMove(logicalId, moved);
      guard();
    }

    let finalLayout = null;
    let focusedPaneId = null;
    for (const insertion of planTreeInsertions(targetTree)) {
      const focus = insertion.paneId === focusLogicalId;
      const moved = await this.client.moveToTab(
        current(insertion.paneId),
        layout.tab_id,
        insertion.direction,
        current(insertion.targetPaneId),
        insertion.ratio,
        focus ? { focus: true } : undefined,
      );
      recordMove(insertion.paneId, moved);
      finalLayout = moved.target_layout || finalLayout;
      focusedPaneId = moved.focused_pane_id
        || moved.target_layout?.focused_pane_id
        || focusedPaneId;
      guard();
    }
    if (!finalLayout) throw new Error('tree rebuild returned no final layout');
    return { layout: finalLayout, focusedPaneId };
  }

  async rollbackTree({ layout, originalTree, ids, focusLogicalId }) {
    const current = (logicalId) => ids.get(logicalId);
    const logicalIds = paneIds(originalTree);
    const livePanes = await this.client.listPanes(layout.workspace_id);
    const paneById = new Map(livePanes.map((pane) => [pane.pane_id, pane]));
    for (const logicalId of logicalIds) {
      if (!paneById.has(current(logicalId))) {
        throw new Error(`cannot find pane ${logicalId} for tree rollback`);
      }
    }
    const survivorLogicalId = logicalIds.find(
      (logicalId) => paneById.get(current(logicalId)).tab_id === layout.tab_id,
    );
    if (!survivorLogicalId) throw new Error('original tab has no surviving pane for tree rollback');

    const desiredFirstLogicalId = firstPaneId(originalTree);
    const rebuildTree = survivorLogicalId === desiredFirstLogicalId
      ? originalTree
      : swapPaneIds(originalTree, survivorLogicalId, desiredFirstLogicalId);
    const rebuilt = await this.rebuildTree({
      layout,
      targetTree: rebuildTree,
      focusLogicalId,
      ids,
    });

    let focusedPaneId = rebuilt.focusedPaneId;
    if (survivorLogicalId !== desiredFirstLogicalId) {
      const swapped = await this.client.swap(
        current(survivorLogicalId),
        current(desiredFirstLogicalId),
      );
      focusedPaneId = swapped.focused_pane_id || swapped.layout?.focused_pane_id || focusedPaneId;
    }
    if (focusedPaneId !== current(focusLogicalId)) {
      await this.client.focus(current(focusLogicalId));
    }
  }

  async rollback({ layout, originalColumns, originalTree = null, ids, focusLogicalId }) {
    if (originalTree) {
      await this.rollbackTree({ layout, originalTree, ids, focusLogicalId });
      return;
    }
    const current = (logicalId) => ids.get(logicalId);
    const recordMove = (logicalId, result) => {
      const paneId = result?.pane?.pane_id;
      if (!paneId) throw new Error(`rollback move returned no pane id for ${logicalId}`);
      ids.set(logicalId, paneId);
      return paneId;
    };
    const logicalIds = originalColumns.flat();
    const livePanes = await this.client.listPanes(layout.workspace_id);
    const paneById = new Map(livePanes.map((pane) => [pane.pane_id, pane]));
    for (const logicalId of logicalIds) {
      if (!paneById.has(current(logicalId))) {
        throw new Error(`cannot find pane ${logicalId} for rollback`);
      }
    }

    const survivorLogicalId = logicalIds.find(
      (logicalId) => paneById.get(current(logicalId)).tab_id === layout.tab_id,
    );
    if (!survivorLogicalId) throw new Error('original tab has no surviving pane');

    const outside = logicalIds.filter(
      (logicalId) => paneById.get(current(logicalId)).tab_id !== layout.tab_id,
    );
    let stagingTabId;
    let stagingTargetLogicalId;
    if (outside.length > 0) {
      stagingTargetLogicalId = outside[0];
      stagingTabId = paneById.get(current(stagingTargetLogicalId)).tab_id;
    } else {
      stagingTargetLogicalId = logicalIds.find((logicalId) => logicalId !== survivorLogicalId);
      if (!stagingTargetLogicalId) return;
      const staged = await this.client.moveToNewTab(
        current(stagingTargetLogicalId),
        layout.workspace_id,
      );
      recordMove(stagingTargetLogicalId, staged);
      stagingTabId = staged?.created_tab?.tab_id;
      if (!stagingTabId) throw new Error('rollback received no staging tab id');
    }

    for (const logicalId of logicalIds) {
      if (logicalId === survivorLogicalId || logicalId === stagingTargetLogicalId) continue;
      const live = paneById.get(current(logicalId));
      if (live?.tab_id === stagingTabId) continue;
      const moved = await this.client.moveToTab(
        current(logicalId),
        stagingTabId,
        'down',
        current(stagingTargetLogicalId),
        0.5,
      );
      recordMove(logicalId, moved);
      stagingTargetLogicalId = logicalId;
    }

    const buildColumns = originalColumns.map((column) => [...column]);
    const desiredFirst = buildColumns[0][0];
    if (survivorLogicalId !== desiredFirst) {
      const survivorColumn = buildColumns.find((column) => column.includes(survivorLogicalId));
      const survivorIndex = survivorColumn.indexOf(survivorLogicalId);
      buildColumns[0][0] = survivorLogicalId;
      survivorColumn[survivorIndex] = desiredFirst;
    }

    let previousTop = survivorLogicalId;
    for (let columnIndex = 1; columnIndex < buildColumns.length; columnIndex += 1) {
      const top = buildColumns[columnIndex][0];
      const moved = await this.client.moveToTab(
        current(top),
        layout.tab_id,
        'right',
        current(previousTop),
        0.5,
      );
      recordMove(top, moved);
      previousTop = top;
    }
    for (const column of buildColumns) {
      let bottom = column[0];
      for (const logicalId of column.slice(1)) {
        const moved = await this.client.moveToTab(
          current(logicalId),
          layout.tab_id,
          'down',
          current(bottom),
          0.5,
        );
        recordMove(logicalId, moved);
        bottom = logicalId;
      }
    }

    if (survivorLogicalId !== desiredFirst) {
      await this.client.swap(current(survivorLogicalId), current(desiredFirst));
    }
    let normalizationError;
    try {
      await this.normalize(layout.tab_id, current(desiredFirst));
    } catch (error) {
      normalizationError = error;
    }
    try {
      await this.client.focus(current(focusLogicalId));
    } catch (focusError) {
      if (!normalizationError) throw focusError;
      normalizationError.focusError = focusError;
    }
    if (normalizationError) throw normalizationError;
  }
}

function sameColumns(actual, expected) {
  return JSON.stringify(actual) === JSON.stringify(expected);
}

function delay(milliseconds) {
  return new Promise((resolve) => setTimeout(resolve, milliseconds));
}

module.exports = { ColumnMoveExecutor };
