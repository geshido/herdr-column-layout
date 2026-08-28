'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { installSignalCleanup } = require('../src/signal-cleanup');

class FakeProcess extends EventEmitter {
  constructor() {
    super();
    this.exits = [];
  }

  exit(code) {
    this.exits.push(code);
  }
}

test('SIGTERM performs bounded active rollback, releases the owned lock, then exits', async () => {
  const calls = [];
  const processLike = new FakeProcess();
  const dispose = installSignalCleanup({
    processLike,
    executor: { async rollbackActive() { calls.push('rollback'); return true; } },
    lock: { release() { calls.push('release'); } },
    timeoutMs: 100,
  });

  processLike.emit('SIGTERM');
  await new Promise((resolve) => setTimeout(resolve, 10));

  assert.deepEqual(calls, ['rollback', 'release']);
  assert.deepEqual(processLike.exits, [143]);
  dispose();
});

test('signal cleanup releases the lock even when rollback exceeds its bound', async () => {
  const calls = [];
  const processLike = new FakeProcess();
  const dispose = installSignalCleanup({
    processLike,
    executor: { rollbackActive() { return new Promise(() => {}); } },
    lock: { release() { calls.push('release'); } },
    timeoutMs: 5,
    logger: { error(message) { calls.push(message); } },
  });

  processLike.emit('SIGINT');
  await new Promise((resolve) => setTimeout(resolve, 15));

  assert.equal(calls.includes('release'), true);
  assert.equal(calls.some((value) => /timed out/.test(value)), true);
  assert.deepEqual(processLike.exits, [130]);
  dispose();
});
