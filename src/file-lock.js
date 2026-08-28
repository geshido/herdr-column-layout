'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

class ActionLock {
  constructor({
    stateDir,
    socketPath,
    lockTimeoutMs = 5000,
    staleLockMs = 30000,
    heartbeatMs = 5000,
    pollMs = 10,
  }) {
    if (!stateDir) throw new TypeError('stateDir is required');
    const sessionKey = crypto
      .createHash('sha256')
      .update(socketPath || 'default')
      .digest('hex')
      .slice(0, 16);
    this.claimsDir = path.join(stateDir, `move-${sessionKey}.claims`);
    this.token = crypto.randomUUID();
    this.claimPath = path.join(this.claimsDir, `${this.token}.json`);
    this.lockPath = this.claimPath;
    this.ownerPath = this.claimPath;
    this.lockTimeoutMs = lockTimeoutMs;
    this.staleLockMs = staleLockMs;
    this.heartbeatMs = heartbeatMs;
    this.pollMs = pollMs;
    this.orderNs = null;
    this.heartbeatTimer = null;
  }

  acquire() {
    fs.mkdirSync(this.claimsDir, { recursive: true, mode: 0o700 });
    this.createOwnClaim();
    const deadline = Date.now() + this.lockTimeoutMs;
    try {
      while (true) {
        const claims = this.readLiveClaims().sort(compareClaims);
        const winner = claims[0];
        const own = claims.find((claim) => claim.token === this.token);
        if (!own) throw new Error('column layout claim disappeared during acquisition');

        if (winner?.token === this.token) {
          if (own.state !== 'active') {
            this.writeOwnClaim('active');
            continue;
          }
          // Confirm election from a fresh snapshot after promotion. Publication
          // order is immutable, so no later claim can become an earlier winner.
          const confirmed = this.readLiveClaims().sort(compareClaims)[0];
          if (confirmed?.token === this.token && confirmed.state === 'active') {
            this.startHeartbeat();
            return;
          }
        } else if (own.state === 'active') {
          this.writeOwnClaim('waiting');
        }

        if (Date.now() >= deadline) {
          throw new Error('timed out waiting for column layout lock');
        }
        sleep(this.pollMs);
      }
    } catch (error) {
      this.removeOwnClaim();
      throw error;
    }
  }

  release() {
    this.stopHeartbeat();
    const claim = this.readClaim(this.claimPath);
    if (claim?.token !== this.token) return false;
    this.removeOwnClaim();
    return true;
  }

  createOwnClaim() {
    const fd = fs.openSync(this.claimPath, 'wx', 0o600);
    try {
      const stat = fs.fstatSync(fd, { bigint: true });
      const publishedNs = stat.birthtimeNs > 0n ? stat.birthtimeNs : stat.ctimeNs;
      this.orderNs = publishedNs.toString();
      const body = `${JSON.stringify(this.claim('waiting'))}\n`;
      fs.writeFileSync(fd, body);
      fs.fsyncSync(fd);
    } finally {
      fs.closeSync(fd);
    }
  }

  writeOwnClaim(state) {
    const current = this.readClaim(this.claimPath);
    if (current?.token !== this.token) {
      throw new Error('column layout claim ownership changed');
    }
    fs.writeFileSync(this.claimPath, `${JSON.stringify(this.claim(state))}\n`, {
      mode: 0o600,
    });
  }

  claim(state) {
    return {
      pid: process.pid,
      token: this.token,
      state,
      orderNs: this.orderNs,
    };
  }

  readLiveClaims() {
    const claims = [];
    for (const entry of fs.readdirSync(this.claimsDir, { withFileTypes: true })) {
      if (!entry.isFile() || !entry.name.endsWith('.json')) continue;
      const claimPath = path.join(this.claimsDir, entry.name);
      const claim = this.readClaim(claimPath);
      if (!isValidClaim(claim)) {
        if (this.isStale(claimPath)) {
          fs.rmSync(claimPath, { force: true });
        } else {
          const stat = fs.statSync(claimPath, { bigint: true });
          const publishedNs = stat.birthtimeNs > 0n ? stat.birthtimeNs : stat.ctimeNs;
          claims.push({
            pid: null,
            token: `malformed:${entry.name}`,
            state: 'waiting',
            orderNs: publishedNs.toString(),
          });
        }
        continue;
      }
      if (!isProcessAlive(claim.pid)) {
        // UUID claim paths are never reused. Removing this dead claim cannot
        // delete or displace any current/replacement owner.
        fs.rmSync(claimPath, { force: true });
        continue;
      }
      claims.push(claim);
    }
    return claims;
  }

  isStale(filePath) {
    try {
      return Date.now() - fs.statSync(filePath).mtimeMs > this.staleLockMs;
    } catch (error) {
      if (error.code === 'ENOENT') return true;
      throw error;
    }
  }

  readClaim(claimPath) {
    try {
      return JSON.parse(fs.readFileSync(claimPath, 'utf8'));
    } catch (error) {
      if (error.code === 'ENOENT' || error instanceof SyntaxError) return null;
      throw error;
    }
  }

  removeOwnClaim() {
    const claim = this.readClaim(this.claimPath);
    if (claim?.token === this.token) fs.rmSync(this.claimPath, { force: true });
  }

  startHeartbeat() {
    this.stopHeartbeat();
    this.heartbeatTimer = setInterval(() => {
      const claim = this.readClaim(this.claimPath);
      if (claim?.token !== this.token || claim.state !== 'active') {
        this.stopHeartbeat();
        return;
      }
      try {
        const now = new Date();
        fs.utimesSync(this.claimPath, now, now);
      } catch {
        this.stopHeartbeat();
      }
    }, this.heartbeatMs);
    this.heartbeatTimer.unref();
  }

  stopHeartbeat() {
    if (this.heartbeatTimer) clearInterval(this.heartbeatTimer);
    this.heartbeatTimer = null;
  }

  async runExclusive(callback) {
    this.acquire();
    try {
      return await callback();
    } finally {
      this.release();
    }
  }
}

function compareClaims(a, b) {
  const orderA = BigInt(a.orderNs);
  const orderB = BigInt(b.orderNs);
  if (orderA < orderB) return -1;
  if (orderA > orderB) return 1;
  return a.token.localeCompare(b.token);
}

function isValidClaim(claim) {
  return Number.isInteger(claim?.pid)
    && typeof claim.token === 'string'
    && (claim.state === 'waiting' || claim.state === 'active')
    && typeof claim.orderNs === 'string'
    && /^\d+$/.test(claim.orderNs);
}

function isProcessAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error.code === 'EPERM';
  }
}

function sleep(milliseconds) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, milliseconds);
}

module.exports = { ActionLock };
