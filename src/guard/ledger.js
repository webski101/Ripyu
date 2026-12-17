// Append-only, SHA-256 hash-chained JSONL ledger.
//
// Each line is one entry:
//   { seq, ts, layer, scheme, host, port, flowId, decision, reason, identityLinked,
//     enforced, mode, pid, thread, prevHash, hash }
// where hash = sha256(prevHash + canonicalJSON(entry without hash)) and the first entry's
// prevHash is 64 zeros. Editing, removing or reordering any line breaks every hash after it.
//
// Appends are synchronous, so an entry is on disk before the action it records happens, and
// they hold a lock file, so several processes or worker threads can share one chain.
// The ledger never stores URL paths, query strings, headers or bodies: only the destination.
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { isMainThread, threadId } from 'node:worker_threads';

export const GENESIS = '0'.repeat(64);
const TAIL_BYTES = 64 * 1024;
const LOCK_STALE_MS = 5_000;
const LOCK_TIMEOUT_MS = 15_000;
const sleeper = new Int32Array(new SharedArrayBuffer(4));
const LOCK_BUSY = new Set(['EEXIST', 'EPERM', 'EACCES', 'EBUSY']);

/**
 * Deterministic JSON: object keys sorted, no whitespace. Rejects values JSON cannot represent
 * exactly, so the same entry always hashes the same way.
 * @param {unknown} v
 * @returns {string}
 */
export function canonicalJSON(v) {
  if (v === null) return 'null';
  switch (typeof v) {
    case 'string':
    case 'boolean':
      return JSON.stringify(v);
    case 'number':
      if (!Number.isFinite(v)) throw new TypeError(`canonicalJSON: non-finite number ${v}`);
      return JSON.stringify(v);
    case 'object':
      if (Array.isArray(v)) return `[${v.map(canonicalJSON).join(',')}]`;
      return `{${Object.keys(v)
        .filter((k) => v[k] !== undefined)
        .sort()
        .map((k) => `${JSON.stringify(k)}:${canonicalJSON(v[k])}`)
        .join(',')}}`;
    default:
      throw new TypeError(`canonicalJSON: unsupported type ${typeof v}`);
  }
}

/** @param {string} s */
const sha256 = (s) => createHash('sha256').update(s).digest('hex');

/**
 * @param {string} prevHash
 * @param {object} body entry without `hash`
 */
export const entryHash = (prevHash, body) => sha256(prevHash + canonicalJSON(body));

/** Last non-empty line of a file, read from its tail. */
function lastLine(fd) {
  const { size } = fs.fstatSync(fd);
  if (size === 0) return null;
  const len = Math.min(size, TAIL_BYTES);
  const buf = Buffer.alloc(len);
  fs.readSync(fd, buf, 0, len, size - len);
  const lines = buf.toString('utf8').split('\n').filter((l) => l.trim() !== '');
  if (lines.length === 0) return null;
  if (len === size || lines.length > 1) return lines.at(-1);
  throw new Error('ledger: last entry is longer than the tail window');
}

function acquireLock(lockPath) {
  const started = Date.now();
  for (;;) {
    try {
      const fd = fs.openSync(lockPath, 'wx');
      fs.writeSync(fd, `${process.pid}:${threadId}`);
      return fd;
    } catch (e) {
      // EEXIST: held. On Windows, opening a lock file that another thread is deleting fails with
      // EPERM/EACCES/EBUSY ("delete pending") instead: that is also "held, retry".
      if (!LOCK_BUSY.has(e.code)) throw e;
      try {
        if (Date.now() - fs.statSync(lockPath).mtimeMs > LOCK_STALE_MS) fs.rmSync(lockPath, { force: true });
      } catch { /* lock vanished between calls: retry */ }
      if (Date.now() - started > LOCK_TIMEOUT_MS) throw new Error(`ledger: could not lock ${lockPath}`);
      Atomics.wait(sleeper, 0, 0, 2);
    }
  }
}

/** Remove the lock file; on Windows a concurrent open can briefly make the delete fail, so retry. */
function releaseLock(lockPath) {
  for (let i = 0; ; i++) {
    try {
      fs.rmSync(lockPath, { force: true });
      return;
    } catch (e) {
      if (!LOCK_BUSY.has(e.code) || i >= 50) throw e;
      Atomics.wait(sleeper, 0, 0, 2);
    }
  }
}

export class Ledger {
  /** @param {string} file */
  constructor(file) {
    this.file = path.resolve(file);
    this.lockPath = `${this.file}.lock`;
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
  }

  /**
   * Append one entry and return it with seq, prevHash and hash filled in.
   * @param {Record<string, unknown>} fields
   */
  append(fields) {
    const lock = acquireLock(this.lockPath);
    try {
      const fd = fs.openSync(this.file, 'a+');
      try {
        const last = lastLine(fd);
        const prev = last ? JSON.parse(last) : null;
        const body = {
          seq: prev ? prev.seq + 1 : 0,
          ts: new Date().toISOString(),
          ...fields,
          pid: process.pid,
          thread: isMainThread ? 0 : threadId,
          prevHash: prev ? prev.hash : GENESIS,
        };
        const entry = { ...body, hash: entryHash(body.prevHash, body) };
        fs.writeSync(fd, `${JSON.stringify(entry)}\n`);
        return entry;
      } finally {
        fs.closeSync(fd);
      }
    } finally {
      fs.closeSync(lock);
      releaseLock(this.lockPath);
    }
  }
}

/**
 * Recompute the whole chain.
 * @param {string} file
 * @returns {{ ok: boolean, entries: number, rootHash: string, errors: string[] }}
 */
export function verifyLedger(file) {
  const errors = [];
  let text;
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch (e) {
    return { ok: false, entries: 0, rootHash: GENESIS, errors: [`cannot read ${file}: ${e.message}`] };
  }
  const lines = text.split('\n');
  if (lines.at(-1) === '') lines.pop();
  let prevHash = GENESIS;
  let expectedSeq = 0;
  lines.forEach((line, i) => {
    const n = i + 1;
    let entry;
    try {
      entry = JSON.parse(line);
    } catch {
      errors.push(`line ${n}: not JSON`);
      return;
    }
    const { hash, ...body } = entry;
    if (entry.seq !== expectedSeq) errors.push(`line ${n}: seq ${entry.seq}, expected ${expectedSeq}`);
    if (entry.prevHash !== prevHash) errors.push(`line ${n}: prevHash does not match the previous entry's hash`);
    const recomputed = entryHash(entry.prevHash, body);
    if (recomputed !== hash) errors.push(`line ${n}: hash mismatch (entry was edited)`);
    prevHash = hash;
    expectedSeq = (typeof entry.seq === 'number' ? entry.seq : expectedSeq) + 1;
  });
  return { ok: errors.length === 0 && lines.length > 0, entries: lines.length, rootHash: prevHash, errors: lines.length ? errors : ['ledger is empty'] };
}

/** @param {string} file */
export function readLedger(file) {
  return fs
    .readFileSync(file, 'utf8')
    .split('\n')
    .filter((l) => l.trim() !== '')
    .map((l) => JSON.parse(l));
}
