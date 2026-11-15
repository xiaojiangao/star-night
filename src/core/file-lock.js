import {
  closeSync,
  existsSync,
  fsyncSync,
  mkdirSync,
  openSync,
  readFileSync,
  rmSync,
  writeSync,
} from 'node:fs';
import path from 'node:path';

export class FileLockError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'FileLockError';
    this.code = code;
  }
}

export function processAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

function readLock(file) {
  try {
    return JSON.parse(readFileSync(file, 'utf8'));
  } catch {
    return null;
  }
}

function pause(ms) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

export class FileLock {
  constructor(file, {
    now = () => Date.now(),
    staleLockMs = 15 * 60 * 1000,
    isAlive = processAlive,
  } = {}) {
    this.file = path.resolve(file);
    this.now = now;
    this.staleLockMs = staleLockMs;
    this.isAlive = isAlive;
  }

  _stale(lock) {
    return !lock
      || !this.isAlive(Number(lock.pid))
      || this.now() - Number(lock.at || 0) > this.staleLockMs;
  }

  acquire(owner, { waitMs = 0 } = {}) {
    if (!owner) throw new FileLockError('OWNER_REQUIRED', '文件锁需要 owner。');
    mkdirSync(path.dirname(this.file), { recursive: true });
    const deadline = Date.now() + waitMs;
    for (;;) {
      if (existsSync(this.file)) {
        if (!this._stale(readLock(this.file))) {
          if (Date.now() < deadline) {
            pause(50);
            continue;
          }
          throw new FileLockError('LOCKED', `锁已被占用：${this.file}`);
        }
        rmSync(this.file, { force: true });
      }
      let fd;
      try {
        fd = openSync(this.file, 'wx', 0o600);
      } catch {
        if (Date.now() < deadline) {
          pause(50);
          continue;
        }
        throw new FileLockError('LOCKED', `无法获取锁：${this.file}`);
      }
      try {
        writeSync(fd, `${JSON.stringify({
          owner,
          pid: process.pid,
          at: this.now(),
        })}\n`);
        fsyncSync(fd);
      } finally {
        closeSync(fd);
      }
      return this;
    }
  }

  release(owner) {
    if (!existsSync(this.file)) return;
    const lock = readLock(this.file);
    if (lock?.owner === owner) rmSync(this.file, { force: true });
  }
}
