'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { spawn } = require('node:child_process');
const os = require('node:os');
const path = require('node:path');
const { ActionLock } = require('../src/file-lock');

test('ActionLock excludes a concurrent action and releases afterward', () => {
  const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), 'column-lock-'));
  const first = new ActionLock({ stateDir, socketPath: '/tmp/a.sock' });
  const second = new ActionLock({
    stateDir,
    socketPath: '/tmp/a.sock',
    lockTimeoutMs: 20,
    pollMs: 2,
  });
  first.acquire();
  try {
    assert.throws(() => second.acquire(), /timed out waiting for column layout lock/);
  } finally {
    first.release();
  }
  assert.doesNotThrow(() => second.acquire());
  second.release();
  fs.rmSync(stateDir, { recursive: true, force: true });
});

test('ActionLock never reaps an old claim while its owner process is alive', () => {
  const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), 'column-lock-'));
  const owner = new ActionLock({ stateDir, socketPath: '/tmp/b.sock' });
  const contender = new ActionLock({
    stateDir,
    socketPath: '/tmp/b.sock',
    lockTimeoutMs: 20,
    pollMs: 2,
  });
  owner.acquire();
  const old = new Date(Date.now() - 60_000);
  fs.utimesSync(owner.claimPath, old, old);

  assert.throws(() => contender.acquire(), /timed out/);
  owner.release();
  fs.rmSync(stateDir, { recursive: true, force: true });
});

test('ActionLock safely removes a dead unique claim without touching a replacement', () => {
  const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), 'column-lock-'));
  const lock = new ActionLock({ stateDir, socketPath: '/tmp/dead.sock' });
  fs.mkdirSync(lock.claimsDir, { recursive: true });
  const deadPath = path.join(lock.claimsDir, 'dead-owner.json');
  fs.writeFileSync(deadPath, JSON.stringify({
    pid: 99999999,
    token: 'dead-owner',
    state: 'active',
    orderNs: '1',
  }));

  assert.doesNotThrow(() => lock.acquire());
  assert.equal(fs.existsSync(deadPath), false);
  assert.equal(fs.existsSync(lock.claimPath), true);
  lock.release();
  fs.rmSync(stateDir, { recursive: true, force: true });
});

test('ActionLock release cannot delete a different token at its unique claim path', () => {
  const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), 'column-lock-'));
  const lock = new ActionLock({ stateDir, socketPath: '/tmp/owner.sock' });
  lock.acquire();
  fs.writeFileSync(lock.claimPath, JSON.stringify({
    pid: process.pid,
    token: 'replacement-owner',
    state: 'active',
    orderNs: '1',
  }));

  assert.equal(lock.release(), false);
  assert.equal(fs.existsSync(lock.claimPath), true);
  fs.rmSync(stateDir, { recursive: true, force: true });
});

test('simultaneous processes never enter the critical section together', async () => {
  const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), 'column-lock-'));
  const logPath = path.join(stateDir, 'critical.log');
  const modulePath = path.resolve(__dirname, '../src/file-lock.js');
  const workerSource = `
    const fs = require('node:fs');
    const { ActionLock } = require(${JSON.stringify(modulePath)});
    const [stateDir, logPath, id] = process.argv.slice(1);
    const lock = new ActionLock({
      stateDir,
      socketPath: '/tmp/concurrent.sock',
      lockTimeoutMs: 3000,
      pollMs: 2,
    });
    lock.acquire();
    fs.appendFileSync(logPath, 'enter ' + id + '\\n');
    setTimeout(() => {
      fs.appendFileSync(logPath, 'exit ' + id + '\\n');
      lock.release();
    }, 50);
  `;
  const run = (id) => new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ['-e', workerSource, stateDir, logPath, id]);
    let stderr = '';
    child.stderr.on('data', (chunk) => { stderr += chunk; });
    child.on('error', reject);
    child.on('exit', (code) => {
      if (code === 0) resolve();
      else reject(new Error(`worker ${id} failed (${code}): ${stderr}`));
    });
  });

  await Promise.all([run('A'), run('B')]);
  const lines = fs.readFileSync(logPath, 'utf8').trim().split('\n');
  let depth = 0;
  let maximumDepth = 0;
  for (const line of lines) {
    if (line.startsWith('enter ')) depth += 1;
    else if (line.startsWith('exit ')) depth -= 1;
    maximumDepth = Math.max(maximumDepth, depth);
    assert.ok(depth >= 0, lines);
  }
  assert.equal(maximumDepth, 1, lines);
  assert.equal(depth, 0, lines);
  fs.rmSync(stateDir, { recursive: true, force: true });
});

test('runExclusive releases the claim when callback throws', async () => {
  const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), 'column-lock-'));
  const lock = new ActionLock({ stateDir, socketPath: '/tmp/c.sock' });

  await assert.rejects(() => lock.runExclusive(async () => {
    throw new Error('boom');
  }), /boom/);
  assert.equal(fs.existsSync(lock.claimPath), false);
  fs.rmSync(stateDir, { recursive: true, force: true });
});
