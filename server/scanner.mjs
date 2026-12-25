import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { spawn } from 'node:child_process';
import { setImmediate as nextTurn } from 'node:timers/promises';
import { APP_ROOT, IMAGE_EXTS, encodeId, httpError } from './config.mjs';

export class ThumbnailService {
  constructor(config, db) {
    this.config = config;
    this.db = db;
    this.dir = config.thumbDir;
    this.script = path.join(APP_ROOT, 'scripts', 'thumb.py');
    this.pending = new Map();
    this.queue = [];
    this.running = new Set();
    this.closed = false;
    this.pillowUnavailableUntil = 0;
  }

  cachePathFor(filePath, stat) {
    const key = createHash('sha1')
      .update(`${filePath}:${stat.size}:${stat.mtimeMs}:${this.config.thumbMax}`)
      .digest('hex');
    return path.join(this.dir, `${key}.webp`);
  }

  async getForAsset(id) {
    if (this.closed) throw httpError(503, '服务正在关闭');
    const row = this.db.db.prepare('SELECT path, deleted_at FROM assets WHERE id = ?').get(id);
    let realPath;
    let logicalPath;
    let stat;
    if (row?.deleted_at !== null && row?.deleted_at !== undefined) {
      realPath = this.db.getTrashFile(id);
      logicalPath = realPath;
      stat = fs.statSync(realPath);
    } else {
      const file = this.db.resolveAssetFile(id);
      realPath = file.real;
      logicalPath = file.path;
      stat = file.stat;
    }

    const target = this.cachePathFor(logicalPath, stat);
    try {
      await fsp.access(target);
      return target;
    } catch {
      /* generate below */
    }
    return this.enqueue(realPath, target);
  }

  async getForArbitraryFile(realPath) {
    if (this.closed) throw httpError(503, '服务正在关闭');
    const stat = fs.statSync(realPath);
    const target = this.cachePathFor(realPath, stat);
    try {
      await fsp.access(target);
      return target;
    } catch {
      /* generate */
    }
    return this.enqueue(realPath, target);
  }

  enqueue(realPath, target) {
    if (this.pending.has(target)) return this.pending.get(target);
    if (this.queue.length >= 256) throw httpError(503, '缩略图队列繁忙');
    const job = new Promise((resolve, reject) => {
      this.queue.push({ source: realPath, target, resolve, reject });
      this.pump();
    }).finally(() => this.pending.delete(target));
    this.pending.set(target, job);
    return job;
  }

  pump() {
    while (!this.closed && this.running.size < 4 && this.queue.length) {
      const job = this.queue.shift();
      this.running.add(job);
      this.generate(job)
        .then(job.resolve, job.reject)
        .finally(() => {
          this.running.delete(job);
          this.pump();
        });
    }
  }

  async generate(job) {
    if (Date.now() < this.pillowUnavailableUntil) {
      throw Object.assign(new Error('Python Pillow unavailable'), { thumbFallback: true });
    }
    await fsp.mkdir(this.dir, { recursive: true });
    if (this.closed) throw httpError(503, '服务正在关闭');
    const temp = `${job.target}.${randomUUID()}.tmp`;
    try {
      await new Promise((resolve, reject) => {
        const child = spawn(this.config.python, [this.script, job.source, temp, String(this.config.thumbMax)], {
          windowsHide: true,
          stdio: ['ignore', 'ignore', 'pipe'],
        });
        job.child = child;
        let stderr = '';
        let timedOut = false;
        child.stderr.on('data', (d) => { stderr = (stderr + d.toString()).slice(-1500); });
        const timer = setTimeout(() => { timedOut = true; child.kill(); }, 30000);
        child.on('error', (err) => {
          clearTimeout(timer);
          if (err.code === 'ENOENT') this.pillowUnavailableUntil = Date.now() + 5 * 60 * 1000;
          reject(Object.assign(err, { thumbFallback: true }));
        });
        child.on('close', (code) => {
          clearTimeout(timer);
          if (code === 0) resolve();
          else {
            if (/No module named|not found|not recognized/i.test(stderr)) {
              this.pillowUnavailableUntil = Date.now() + 5 * 60 * 1000;
            }
            reject(Object.assign(new Error(timedOut ? '缩略图生成超时' : `Pillow: ${stderr || code}`), { thumbFallback: true }));
          }
        });
      });
      await fsp.rename(temp, job.target);
      return job.target;
    } finally {
      await fsp.rm(temp, { force: true }).catch(() => {});
    }
  }

  close() {
    this.closed = true;
    for (const job of this.queue.splice(0)) job.reject(httpError(503, '服务正在关闭'));
    for (const job of this.running) job.child?.kill();
  }
}

export class GalleryScanner {
  constructor(config, db, emit) {
    this.config = config;
    this.db = db;
    this.emit = emit || (() => {});
    this.scanPromise = null;
    this.lastScan = 0;
    this.closed = false;
    this.indexJob = null;
    this.indexTask = null;
  }

  async scan() {
    if (this.scanPromise) return this.scanPromise;
    if (this.closed) return { total: 0 };
    this.scanPromise = this._doScan().finally(() => {
      this.scanPromise = null;
    });
    return this.scanPromise;
  }

  async _doScan() {
    const found = [];
    const walk = async (dir, root, depth) => {
      if (this.closed) return;
      let children;
      try {
        children = await fsp.readdir(dir, { withFileTypes: true });
      } catch {
        return;
      }
      const files = children.filter((c) => c.isFile() && IMAGE_EXTS.has(path.extname(c.name).toLowerCase()));
      for (let i = 0; i < files.length; i += 48) {
        const batch = files.slice(i, i + 48);
        await Promise.all(
          batch.map(async (child) => {
            const fullPath = path.join(dir, child.name);
            try {
              const stat = await fsp.stat(fullPath);
              const rel = path.dirname(path.relative(root, fullPath));
              found.push({
                id: encodeId(fullPath),
                path: fullPath,
                root,
                rootName: path.basename(root),
                relDir: rel === '.' ? '' : rel,
                filename: child.name,
                ext: path.extname(child.name).toLowerCase(),
                size: stat.size,
                mtime: stat.mtimeMs,
              });
            } catch { /* disappeared */ }
          }),
        );
        await nextTurn();
      }
      if (depth < 6) {
        for (const child of children) {
          if (child.isDirectory() && !child.isSymbolicLink() && !child.name.startsWith('.')) {
            await walk(path.join(dir, child.name), root, depth + 1);
          }
        }
      }
    };

    for (const root of this.config.roots) {
      await walk(root, root, 0);
    }
    if (this.closed) return { total: 0 };

    const existing = new Map(
      this.db.db
        .prepare('SELECT id, size, mtime, deleted_at FROM assets')
        .all()
        .map((r) => [r.id, r]),
    );

    const foundIds = new Set(found.map((f) => f.id));
    const upsertStmt = this.db.db.prepare(`
      INSERT INTO assets (id, path, root, root_name, rel_dir, filename, ext, media_type, size, mtime)
      VALUES (?, ?, ?, ?, ?, ?, ?, 'image', ?, ?)
      ON CONFLICT(id) DO UPDATE SET
        size = excluded.size,
        mtime = excluded.mtime,
        rel_dir = excluded.rel_dir,
        filename = excluded.filename,
        indexed_version = CASE WHEN assets.size != excluded.size OR assets.mtime != excluded.mtime THEN 0 ELSE assets.indexed_version END,
        deleted_at = NULL
    `);

    let added = 0;
    let removed = 0;

    this.db.db.exec('BEGIN');
    try {
      for (const f of found) {
        const prev = existing.get(f.id);
        if (!prev || prev.size !== f.size || prev.mtime !== f.mtime || prev.deleted_at !== null) {
          upsertStmt.run(f.id, f.path, f.root, f.rootName, f.relDir, f.filename, f.ext, f.size, f.mtime);
          if (!prev) {
            this.db.syncFtsRow(f.id);
            added++;
          }
        }
      }
      // Remove rows whose files vanished on disk (excluding items safely in .trash)
      const delStmt = this.db.db.prepare('DELETE FROM assets WHERE id = ? AND deleted_at IS NULL');
      const delFts = this.db.db.prepare('DELETE FROM assets_fts WHERE asset_id = ?');
      for (const [id, row] of existing.entries()) {
        if (row.deleted_at === null && !foundIds.has(id)) {
          delStmt.run(id);
          delFts.run(id);
          removed++;
        }
      }
      this.db.db.exec('COMMIT');
    } catch (err) {
      this.db.db.exec('ROLLBACK');
      throw err;
    }

    this.lastScan = Date.now();
    this.emit('scan', { total: found.length, added, removed });

    // Gently warm recent 120 unindexed items in background
    this.warmRecent(120).catch((err) => console.error('[gallery-scanner] warm:', err.message));
    return { total: found.length, added, removed };
  }

  async warmRecent(count = 120) {
    if (this.indexJob?.state === 'running' || this.closed) return;
    const pending = this.db.db
      .prepare('SELECT id FROM assets WHERE deleted_at IS NULL AND indexed_version < 2 ORDER BY mtime DESC LIMIT ?')
      .all(count);
    for (const row of pending) {
      if (this.closed || this.indexJob?.state === 'running') break;
      try {
        this.db.indexAssetMetadata(row.id);
      } catch { /* ignore unreadable */ }
      await nextTurn();
    }
  }

  startFullIndex() {
    if (this.indexJob?.state === 'running') return this.indexJob;
    const rows = this.db.db
      .prepare('SELECT id FROM assets WHERE deleted_at IS NULL AND indexed_version < 2 ORDER BY mtime DESC')
      .all();
    const job = { state: 'running', total: rows.length, completed: 0, errors: 0 };
    this.indexJob = job;
    this.indexTask = (async () => {
      for (const row of rows) {
        if (this.closed || job.state === 'cancelled') break;
        try {
          this.db.indexAssetMetadata(row.id);
        } catch {
          job.errors++;
        }
        job.completed++;
        if (job.completed % 25 === 0) {
          this.emit('index', { ...job });
        }
        await nextTurn();
      }
      if (job.state === 'running') job.state = this.closed ? 'cancelled' : 'done';
      this.emit('index', { ...job });
    })().catch((err) => {
      job.state = 'error';
      job.error = err.message;
      this.emit('index', { ...job });
    });
    return job;
  }

  cancelIndex() {
    if (this.indexJob?.state === 'running') this.indexJob.state = 'cancelled';
    return this.indexJob || { state: 'idle', total: 0, completed: 0, errors: 0 };
  }

  status() {
    return {
      scanning: Boolean(this.scanPromise),
      lastScan: this.lastScan,
      index: this.indexJob || { state: 'idle', total: 0, completed: 0, errors: 0 },
    };
  }

  close() {
    this.closed = true;
    this.cancelIndex();
  }
}
