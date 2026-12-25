import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { encodeId, decodeId, httpError, isWithin, IMAGE_EXTS } from './config.mjs';
import { parseFileMetadata, parseSearchQuery, excerpt } from './metadata.mjs';

const VALID_REVIEW = new Set(['none', 'approved', 'review', 'rejected']);

function safeFtsToken(term) {
  return `"${String(term).replace(/"/g, '""')}"`;
}

export class GalleryDB {
  constructor(config) {
    this.config = config;
    fs.mkdirSync(config.cacheDir, { recursive: true });
    this.db = new DatabaseSync(config.dbPath);
    this.db.exec(`
      PRAGMA journal_mode = WAL;
      PRAGMA synchronous = NORMAL;
      PRAGMA foreign_keys = ON;
      PRAGMA temp_store = MEMORY;
    `);
    this.initSchema();
    this.migrateLegacyIfNeeded();
  }

  initSchema() {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS meta_kv (
        key TEXT PRIMARY KEY,
        value TEXT
      );

      CREATE TABLE IF NOT EXISTS assets (
        id TEXT PRIMARY KEY,
        path TEXT NOT NULL UNIQUE,
        root TEXT NOT NULL,
        root_name TEXT NOT NULL,
        rel_dir TEXT NOT NULL DEFAULT '',
        filename TEXT NOT NULL,
        ext TEXT NOT NULL,
        media_type TEXT NOT NULL DEFAULT 'image',
        size INTEGER NOT NULL DEFAULT 0,
        mtime REAL NOT NULL DEFAULT 0,
        signature TEXT NOT NULL DEFAULT '',
        width INTEGER,
        height INTEGER,
        aspect_ratio REAL,
        has_meta INTEGER NOT NULL DEFAULT 0,
        indexed_version INTEGER NOT NULL DEFAULT 0,
        positive TEXT NOT NULL DEFAULT '',
        negative TEXT NOT NULL DEFAULT '',
        seed TEXT,
        steps INTEGER,
        cfg REAL,
        sampler TEXT,
        scheduler TEXT,
        denoise REAL,
        wf_sig TEXT NOT NULL DEFAULT '',
        ui_sig TEXT NOT NULL DEFAULT '',
        wf_title TEXT NOT NULL DEFAULT '',
        stack_key TEXT NOT NULL DEFAULT '',
        models_json TEXT NOT NULL DEFAULT '{}',
        loras_json TEXT NOT NULL DEFAULT '[]',
        favorite INTEGER NOT NULL DEFAULT 0,
        rating INTEGER NOT NULL DEFAULT 0,
        review_status TEXT NOT NULL DEFAULT 'none',
        note TEXT NOT NULL DEFAULT '',
        wd14_text TEXT NOT NULL DEFAULT '',
        florence_text TEXT NOT NULL DEFAULT '',
        dominant_colors TEXT NOT NULL DEFAULT '[]',
        deleted_at REAL
      );

      CREATE INDEX IF NOT EXISTS idx_assets_mtime ON assets(deleted_at, mtime DESC);
      CREATE INDEX IF NOT EXISTS idx_assets_dir ON assets(deleted_at, root, rel_dir);
      CREATE INDEX IF NOT EXISTS idx_assets_fav_rating ON assets(deleted_at, favorite, rating);
      CREATE INDEX IF NOT EXISTS idx_assets_review ON assets(deleted_at, review_status);
      CREATE INDEX IF NOT EXISTS idx_assets_indexed ON assets(deleted_at, indexed_version);
      CREATE INDEX IF NOT EXISTS idx_assets_stack ON assets(deleted_at, stack_key);
      CREATE INDEX IF NOT EXISTS idx_assets_wf ON assets(deleted_at, ui_sig, wf_sig);

      CREATE VIRTUAL TABLE IF NOT EXISTS assets_fts USING fts5(
        asset_id UNINDEXED,
        filename,
        rel_dir,
        positive,
        negative,
        models_text,
        loras_text,
        tags_text,
        note,
        wd14_text,
        florence_text,
        tokenize = 'unicode61'
      );

      CREATE TABLE IF NOT EXISTS asset_models (
        asset_id TEXT NOT NULL REFERENCES assets(id) ON DELETE CASCADE,
        category TEXT NOT NULL,
        model_name TEXT NOT NULL,
        PRIMARY KEY (asset_id, category, model_name)
      );
      CREATE INDEX IF NOT EXISTS idx_asset_models_name ON asset_models(model_name);

      CREATE TABLE IF NOT EXISTS asset_loras (
        asset_id TEXT NOT NULL REFERENCES assets(id) ON DELETE CASCADE,
        lora_name TEXT NOT NULL,
        strength_model REAL,
        strength_clip REAL
      );
      CREATE INDEX IF NOT EXISTS idx_asset_loras_asset ON asset_loras(asset_id);
      CREATE INDEX IF NOT EXISTS idx_asset_loras_name ON asset_loras(lora_name);

      CREATE TABLE IF NOT EXISTS asset_tags (
        asset_id TEXT NOT NULL REFERENCES assets(id) ON DELETE CASCADE,
        tag TEXT NOT NULL,
        PRIMARY KEY (asset_id, tag)
      );
      CREATE INDEX IF NOT EXISTS idx_asset_tags_tag ON asset_tags(tag);

      CREATE TABLE IF NOT EXISTS boards (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL UNIQUE,
        color TEXT NOT NULL DEFAULT '#3b82f6',
        created_at REAL NOT NULL
      );

      CREATE TABLE IF NOT EXISTS board_items (
        board_id TEXT NOT NULL REFERENCES boards(id) ON DELETE CASCADE,
        asset_id TEXT NOT NULL REFERENCES assets(id) ON DELETE CASCADE,
        added_at REAL NOT NULL,
        PRIMARY KEY (board_id, asset_id)
      );
      CREATE INDEX IF NOT EXISTS idx_board_items_asset ON board_items(asset_id);

      CREATE TABLE IF NOT EXISTS trash_entries (
        id TEXT PRIMARY KEY,
        original_path TEXT NOT NULL,
        trash_path TEXT NOT NULL,
        companions_json TEXT NOT NULL DEFAULT '[]',
        filename TEXT NOT NULL,
        size INTEGER NOT NULL DEFAULT 0,
        deleted_at REAL NOT NULL
      );
    `);
  }

  getMeta(key) {
    const row = this.db.prepare('SELECT value FROM meta_kv WHERE key = ?').get(key);
    return row ? row.value : null;
  }

  setMeta(key, value) {
    this.db
      .prepare('INSERT INTO meta_kv(key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value')
      .run(key, String(value));
  }

  /**
   * Non-destructive one-time seed from legacy index.json & library.json if present.
   * Original JSON files are never modified or deleted.
   */
  migrateLegacyIfNeeded() {
    if (this.getMeta('legacy_migrated_v1') === '1') return;

    const legacyLib = new Map();
    try {
      if (fs.existsSync(this.config.legacyLibraryPath)) {
        const parsed = JSON.parse(fs.readFileSync(this.config.legacyLibraryPath, 'utf8'));
        if (parsed?.items && typeof parsed.items === 'object') {
          for (const [id, mark] of Object.entries(parsed.items)) {
            legacyLib.set(id, mark);
          }
        }
      }
    } catch (err) {
      console.error('[gallery-db] legacy library.json read skipped:', err.message);
    }

    let legacyItems = [];
    try {
      if (fs.existsSync(this.config.legacyIndexPath)) {
        const parsed = JSON.parse(fs.readFileSync(this.config.legacyIndexPath, 'utf8'));
        if (Array.isArray(parsed?.items)) legacyItems = parsed.items;
      }
    } catch (err) {
      console.error('[gallery-db] legacy index.json read skipped:', err.message);
    }

    if (!legacyItems.length && !legacyLib.size) {
      this.setMeta('legacy_migrated_v1', '1');
      return;
    }

    const upsertAsset = this.db.prepare(`
      INSERT INTO assets (
        id, path, root, root_name, rel_dir, filename, ext, media_type, size, mtime, signature,
        width, height, aspect_ratio, has_meta, indexed_version, positive, negative,
        wf_sig, ui_sig, wf_title, favorite, rating, note, wd14_text
      ) VALUES (?, ?, ?, ?, ?, ?, ?, 'image', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO NOTHING
    `);
    const insertModel = this.db.prepare('INSERT OR IGNORE INTO asset_models(asset_id, category, model_name) VALUES (?, ?, ?)');
    const insertLora = this.db.prepare('INSERT INTO asset_loras(asset_id, lora_name, strength_model, strength_clip) VALUES (?, ?, NULL, NULL)');
    const insertTag = this.db.prepare('INSERT OR IGNORE INTO asset_tags(asset_id, tag) VALUES (?, ?)');

    this.db.exec('BEGIN');
    try {
      let migrated = 0;
      for (const item of legacyItems) {
        if (typeof item.path !== 'string') continue;
        const rootMatch = this.config.roots.find((r) => isWithin(r, item.path));
        if (!rootMatch) continue;
        const id = encodeId(item.path);
        const mark = legacyLib.get(id) || {};
        const meta = item.meta || {};
        const w = Number.isFinite(meta.width) ? meta.width : null;
        const h = Number.isFinite(meta.height) ? meta.height : null;
        const ar = w && h ? w / h : null;
        const relDir = item.sub || '';
        const ext = path.extname(item.path).toLowerCase();
        const wd14Text = mark.generated?.text || '';
        // indexed_version = 1 means legacy meta imported (missing sampling/strengths; background indexer upgrades to 2)
        const indexedVer = meta.catalogVersion ? 1 : 0;

        upsertAsset.run(
          id,
          item.path,
          rootMatch,
          path.basename(rootMatch),
          relDir,
          item.name || path.basename(item.path),
          ext,
          Number(item.size) || 0,
          Number(item.mtime) || 0,
          String(item.signature || ''),
          w,
          h,
          ar,
          meta.hasMetadata ? 1 : 0,
          indexedVer,
          String(meta.positive || ''),
          String(meta.negative || ''),
          String(meta.wfSig || ''),
          String(meta.uiSig || ''),
          String(meta.wfTitle || ''),
          mark.favorite ? 1 : 0,
          Number.isInteger(mark.rating) ? mark.rating : 0,
          String(mark.note || ''),
          String(wd14Text),
        );

        const models = Array.isArray(meta.models) ? meta.models : [];
        for (const m of models) {
          if (typeof m === 'string' && m) insertModel.run(id, 'model', m);
        }
        const loras = Array.isArray(meta.loras) ? meta.loras : [];
        for (const l of loras) {
          if (typeof l === 'string' && l) insertLora.run(id, l);
        }
        const tags = Array.isArray(mark.tags) ? mark.tags : [];
        for (const t of tags) {
          if (typeof t === 'string' && t.trim()) insertTag.run(id, t.trim());
        }
        this.syncFtsRow(id);
        migrated++;
      }
      this.setMeta('legacy_migrated_v1', '1');
      this.setMeta('legacy_migrated_count', String(migrated));
      this.db.exec('COMMIT');
      console.error(`[gallery-db] Non-destructively migrated ${migrated} legacy assets into gallery.db`);
    } catch (err) {
      this.db.exec('ROLLBACK');
      console.error('[gallery-db] legacy migration failed:', err.message);
    }
  }

  syncFtsRow(assetId) {
    const row = this.db
      .prepare('SELECT id, filename, rel_dir, positive, negative, note, wd14_text, florence_text, deleted_at FROM assets WHERE id = ?')
      .get(assetId);
    this.db.prepare('DELETE FROM assets_fts WHERE asset_id = ?').run(assetId);
    if (!row || row.deleted_at !== null) return;
    const models = this.db.prepare('SELECT model_name FROM asset_models WHERE asset_id = ?').all(assetId).map((r) => r.model_name).join(' ');
    const loras = this.db.prepare('SELECT lora_name FROM asset_loras WHERE asset_id = ?').all(assetId).map((r) => r.lora_name).join(' ');
    const tags = this.db.prepare('SELECT tag FROM asset_tags WHERE asset_id = ?').all(assetId).map((r) => r.tag).join(' ');
    this.db
      .prepare(`
        INSERT INTO assets_fts(asset_id, filename, rel_dir, positive, negative, models_text, loras_text, tags_text, note, wd14_text, florence_text)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `)
      .run(
        row.id,
        row.filename,
        row.rel_dir,
        row.positive,
        row.negative,
        models,
        loras,
        tags,
        row.note,
        row.wd14_text,
        row.florence_text,
      );
  }

  resolveAssetFile(id) {
    const filePath = decodeId(id);
    const ext = path.extname(filePath).toLowerCase();
    if (!IMAGE_EXTS.has(ext)) throw httpError(403, '仅支持图片文件');
    const rootObj = this.config.realRoots.find((r) => isWithin(r.root, filePath));
    if (!rootObj) throw httpError(403, '文件位于图库目录之外');
    let real;
    let stat;
    try {
      real = fs.realpathSync(filePath);
      stat = fs.statSync(real);
    } catch {
      throw httpError(404, '图片已移动或删除');
    }
    if (!isWithin(rootObj.real, real) || !stat.isFile()) throw httpError(403, '文件链接无效');
    return { id, path: filePath, real, stat, root: rootObj.root, realRoot: rootObj.real };
  }

  fileSignature(filePath, stat) {
    let companion = '';
    for (const p of [filePath.replace(/\.[^.]+$/, '.json'), `${filePath}.json`]) {
      try {
        const s = fs.statSync(p);
        companion += `:${s.size}:${s.mtimeMs}`;
      } catch {
        companion += ':';
      }
    }
    return `${stat.size}:${stat.mtimeMs}${companion}`;
  }

  /**
   * Parse and persist full ComfyUI metadata (indexed_version = 2) for one asset.
   */
  indexAssetMetadata(id) {
    const file = this.resolveAssetFile(id);
    const sig = this.fileSignature(file.path, file.stat);
    const parsed = parseFileMetadata(file.path, file.real, file.realRoot);
    const ar = parsed.width && parsed.height ? parsed.width / parsed.height : null;
    const sampling = parsed.sampling || {};

    this.db.exec('BEGIN');
    try {
      this.db
        .prepare(`
          UPDATE assets SET
            size = ?, mtime = ?, signature = ?, width = ?, height = ?, aspect_ratio = ?,
            has_meta = ?, indexed_version = 2, positive = ?, negative = ?,
            seed = ?, steps = ?, cfg = ?, sampler = ?, scheduler = ?, denoise = ?,
            wf_sig = ?, ui_sig = ?, wf_title = ?, stack_key = ?,
            models_json = ?, loras_json = ?
          WHERE id = ?
        `)
        .run(
          file.stat.size,
          file.stat.mtimeMs,
          sig,
          parsed.width ?? null,
          parsed.height ?? null,
          ar,
          parsed.hasMetadata ? 1 : 0,
          parsed.positive || '',
          parsed.negative || '',
          sampling.seed !== undefined && sampling.seed !== null ? String(sampling.seed) : null,
          Number.isFinite(Number(sampling.steps)) ? Math.round(Number(sampling.steps)) : null,
          Number.isFinite(Number(sampling.cfg)) ? Number(sampling.cfg) : null,
          sampling.samplerName ? String(sampling.samplerName) : null,
          sampling.scheduler ? String(sampling.scheduler) : null,
          Number.isFinite(Number(sampling.denoise)) ? Number(sampling.denoise) : null,
          parsed.wfSig || '',
          parsed.uiSig || '',
          parsed.wfTitle || '',
          parsed.stackKey || '',
          JSON.stringify(parsed.models || {}),
          JSON.stringify(parsed.loras || []),
          id,
        );

      this.db.prepare('DELETE FROM asset_models WHERE asset_id = ?').run(id);
      const insModel = this.db.prepare('INSERT OR IGNORE INTO asset_models(asset_id, category, model_name) VALUES (?, ?, ?)');
      for (const [cat, names] of Object.entries(parsed.models || {})) {
        for (const name of names || []) {
          if (name) insModel.run(id, cat, name);
        }
      }

      this.db.prepare('DELETE FROM asset_loras WHERE asset_id = ?').run(id);
      const insLora = this.db.prepare('INSERT INTO asset_loras(asset_id, lora_name, strength_model, strength_clip) VALUES (?, ?, ?, ?)');
      for (const l of parsed.loras || []) {
        if (l?.name) {
          insLora.run(
            id,
            l.name,
            Number.isFinite(Number(l.strength)) ? Number(l.strength) : null,
            Number.isFinite(Number(l.strengthClip)) ? Number(l.strengthClip) : null,
          );
        }
      }

      this.syncFtsRow(id);
      this.db.exec('COMMIT');
    } catch (err) {
      this.db.exec('ROLLBACK');
      throw err;
    }

    return parsed;
  }

  getAssetDetail(id) {
    const row = this.db.prepare('SELECT * FROM assets WHERE id = ?').get(id);
    if (!row) throw httpError(404, '图库中未找到该图片');

    let parsed = null;
    if (row.deleted_at === null) {
      const file = this.resolveAssetFile(id);
      const sig = this.fileSignature(file.path, file.stat);
      if (row.indexed_version < 2 || row.signature !== sig) {
        parsed = this.indexAssetMetadata(id);
      } else {
        parsed = parseFileMetadata(file.path, file.real, file.realRoot);
      }
    }

    const fresh = this.db.prepare('SELECT * FROM assets WHERE id = ?').get(id);
    const tags = this.db.prepare('SELECT tag FROM asset_tags WHERE asset_id = ? ORDER BY tag').all(id).map((r) => r.tag);
    const boards = this.db
      .prepare('SELECT b.id, b.name, b.color FROM boards b JOIN board_items bi ON bi.board_id = b.id WHERE bi.asset_id = ? ORDER BY b.name')
      .all(id);

    return {
      id: fresh.id,
      path: fresh.path,
      name: fresh.filename,
      dir: fresh.root_name,
      sub: fresh.rel_dir,
      size: fresh.size,
      mtime: fresh.mtime,
      width: fresh.width,
      height: fresh.height,
      aspectRatio: fresh.aspect_ratio,
      hasMetadata: Boolean(fresh.has_meta),
      positive: fresh.positive,
      negative: fresh.negative,
      models: parsed?.models || JSON.parse(fresh.models_json || '{}'),
      loras: parsed?.loras || JSON.parse(fresh.loras_json || '[]'),
      sampling: parsed?.sampling || {
        seed: fresh.seed,
        steps: fresh.steps,
        cfg: fresh.cfg,
        samplerName: fresh.sampler,
        scheduler: fresh.scheduler,
        denoise: fresh.denoise,
      },
      samplingChains: parsed?.samplingChains || [],
      sizeNote: parsed?.sizeNote || { width: fresh.width, height: fresh.height },
      nodes: parsed?.nodes || [],
      groups: parsed?.groups || [],
      wfSig: fresh.wf_sig,
      uiSig: fresh.ui_sig,
      wfTitle: fresh.wf_title,
      favorite: Boolean(fresh.favorite),
      rating: fresh.rating || 0,
      reviewStatus: fresh.review_status || 'none',
      note: fresh.note || '',
      tags,
      boards,
      wd14Text: fresh.wd14_text || '',
      florenceText: fresh.florence_text || '',
      deletedAt: fresh.deleted_at,
    };
  }

  getRawData(id, kind) {
    if (!['prompt', 'workflow'].includes(kind)) throw httpError(400, 'kind 应为 prompt 或 workflow');
    const file = this.resolveAssetFile(id);
    const parsed = parseFileMetadata(file.path, file.real, file.realRoot);
    const raw = kind === 'prompt' ? parsed.rawPrompt : parsed.rawWorkflow;
    if (!raw) throw httpError(404, '该图片未保存原始数据');
    return raw;
  }

  listAssets(params = {}) {
    const offset = Math.max(0, Math.floor(Number(params.offset) || 0));
    const limit = Math.min(200, Math.max(1, Math.floor(Number(params.limit) || this.config.pageSize)));
    const trashed = params.trashed === '1' || params.trashed === 'true';
    const parsedQ = parseSearchQuery(params.q || '');

    const where = [trashed ? 'a.deleted_at IS NOT NULL' : 'a.deleted_at IS NULL'];
    const args = [];

    if (params.dir) {
      const dir = String(params.dir);
      where.push('(a.root = ? OR a.rel_dir = ? OR a.rel_dir LIKE ?)');
      args.push(dir, dir, `${dir}${path.sep}%`);
    }
    if (params.from !== undefined && params.from !== '' && Number.isFinite(Number(params.from))) {
      where.push('a.mtime >= ?');
      args.push(Number(params.from));
    }
    if (params.to !== undefined && params.to !== '' && Number.isFinite(Number(params.to))) {
      where.push('a.mtime <= ?');
      args.push(Number(params.to));
    }
    if (params.favorite === '1' || parsedQ.favorite === true) {
      where.push('a.favorite = 1');
    } else if (parsedQ.favorite === false) {
      where.push('a.favorite = 0');
    }
    const minRating = Number(params.rating) || parsedQ.minRating || 0;
    if (minRating > 0) {
      where.push('a.rating >= ?');
      args.push(minRating);
    }
    const reviewStatus = params.reviewStatus || parsedQ.status;
    if (reviewStatus && VALID_REVIEW.has(reviewStatus)) {
      where.push('a.review_status = ?');
      args.push(reviewStatus);
    }
    if (params.board) {
      where.push('EXISTS (SELECT 1 FROM board_items bi WHERE bi.asset_id = a.id AND bi.board_id = ?)');
      args.push(String(params.board));
    }
    if (params.color) {
      where.push("json_extract(a.dominant_colors, '$.bucket') = ?");
      args.push(String(params.color).toLowerCase());
    }
    if (params.stackKey) {
      where.push('a.stack_key = ?');
      args.push(String(params.stackKey));
    }
    if (params.uiSig) {
      where.push('a.ui_sig = ?');
      args.push(String(params.uiSig));
    }

    const models = [...(params.model ? [String(params.model)] : []), ...parsedQ.models];
    for (const m of models) {
      where.push('EXISTS (SELECT 1 FROM asset_models am WHERE am.asset_id = a.id AND LOWER(am.model_name) LIKE ?)');
      args.push(`%${m.toLowerCase()}%`);
    }
    const loras = [...(params.lora ? [String(params.lora)] : []), ...parsedQ.loras];
    for (const l of loras) {
      where.push('EXISTS (SELECT 1 FROM asset_loras al WHERE al.asset_id = a.id AND LOWER(al.lora_name) LIKE ?)');
      args.push(`%${l.toLowerCase()}%`);
    }
    const tags = [...(params.tag ? [String(params.tag)] : []), ...parsedQ.tags];
    for (const t of tags) {
      where.push('EXISTS (SELECT 1 FROM asset_tags atg WHERE atg.asset_id = a.id AND LOWER(atg.tag) = ?)');
      args.push(t.toLowerCase());
    }

    const ratio = params.ratio || parsedQ.ratio;
    if (ratio === 'portrait') where.push('a.aspect_ratio IS NOT NULL AND a.aspect_ratio < 0.92');
    else if (ratio === 'landscape') where.push('a.aspect_ratio IS NOT NULL AND a.aspect_ratio > 1.08');
    else if (ratio === 'square') where.push('a.aspect_ratio IS NOT NULL AND a.aspect_ratio BETWEEN 0.92 AND 1.08');

    if (parsedQ.hasLora === true) where.push('EXISTS (SELECT 1 FROM asset_loras al WHERE al.asset_id = a.id)');
    if (parsedQ.hasLora === false) where.push('NOT EXISTS (SELECT 1 FROM asset_loras al WHERE al.asset_id = a.id)');
    if (parsedQ.hasMeta === true) where.push('a.has_meta = 1');
    if (parsedQ.hasMeta === false) where.push('a.has_meta = 0');

    if (parsedQ.stepsCmp) {
      where.push(`a.steps ${parsedQ.stepsCmp.op} ?`);
      args.push(parsedQ.stepsCmp.value);
    }
    if (parsedQ.cfgCmp) {
      where.push(`a.cfg ${parsedQ.cfgCmp.op} ?`);
      args.push(parsedQ.cfgCmp.value);
    }
    if (parsedQ.sampler) {
      where.push('LOWER(a.sampler) LIKE ?');
      args.push(`%${parsedQ.sampler}%`);
    }
    if (parsedQ.seed) {
      where.push('a.seed LIKE ?');
      args.push(`%${parsedQ.seed}%`);
    }

    if (parsedQ.terms.length) {
      // Combine FTS5 speed for alphanumerics with LIKE fallback for CJK substrings
      for (const term of parsedQ.terms) {
        if (/^[\x20-\x7e]+$/.test(term) && term.length >= 2 && !/[*:]/.test(term)) {
          where.push(`(a.id IN (SELECT asset_id FROM assets_fts WHERE assets_fts MATCH ?) OR LOWER(a.filename || ' ' || a.positive || ' ' || a.note) LIKE ?)`);
          args.push(`${safeFtsToken(term)}*`, `%${term.toLowerCase()}%`);
        } else {
          where.push(`LOWER(a.filename || ' ' || a.rel_dir || ' ' || a.positive || ' ' || a.negative || ' ' || a.note || ' ' || a.wd14_text || ' ' || a.florence_text) LIKE ?`);
          args.push(`%${term.toLowerCase()}%`);
        }
      }
    }
    for (const ex of parsedQ.excludes) {
      where.push(`LOWER(a.filename || ' ' || a.positive || ' ' || a.note) NOT LIKE ?`);
      args.push(`%${ex.toLowerCase()}%`);
    }

    const stackMode = (params.stack === '1' || params.stack === 'true') && !params.stackKey && !trashed;
    const whereSql = where.join(' AND ');
    const sortMap = {
      desc: 'a.mtime DESC, a.path ASC',
      asc: 'a.mtime ASC, a.path ASC',
      rating: 'a.rating DESC, a.favorite DESC, a.mtime DESC',
      size: 'a.size DESC, a.mtime DESC',
      name: 'a.filename ASC, a.mtime DESC',
    };
    const orderBy = sortMap[params.sort] || sortMap.desc;

    if (stackMode) {
      const groupKeyExpr = "CASE WHEN a.stack_key != '' THEN a.stack_key ELSE a.id END";
      const totalRow = this.db
        .prepare(`SELECT COUNT(DISTINCT ${groupKeyExpr}) AS cnt FROM assets a WHERE ${whereSql}`)
        .get(...args);
      const rows = this.db
        .prepare(`
          WITH filtered AS (
            SELECT a.*, ${groupKeyExpr} AS grp,
                   ROW_NUMBER() OVER (PARTITION BY ${groupKeyExpr} ORDER BY a.favorite DESC, a.rating DESC, a.mtime DESC) AS rn,
                   COUNT(*) OVER (PARTITION BY ${groupKeyExpr}) AS stack_count
            FROM assets a
            WHERE ${whereSql}
          )
          SELECT a.id, a.filename, a.root_name, a.rel_dir, a.size, a.mtime, a.width, a.height, a.aspect_ratio,
                 a.has_meta, a.positive, a.wd14_text, a.florence_text, a.favorite, a.rating, a.review_status,
                 a.seed, a.steps, a.cfg, a.sampler, a.deleted_at, a.dominant_colors, a.stack_key, a.stack_count,
                 (SELECT GROUP_CONCAT(tag, '\u001f') FROM asset_tags WHERE asset_id = a.id) AS tags_concat,
                 (SELECT GROUP_CONCAT(board_id, '\u001f') FROM board_items WHERE asset_id = a.id) AS boards_concat
          FROM filtered a
          WHERE a.rn = 1
          ORDER BY ${orderBy}
          LIMIT ? OFFSET ?
        `)
        .all(...args, limit, offset);
      return {
        total: Number(totalRow.cnt),
        offset,
        limit,
        items: rows.map((r) => this._formatListRow(r)),
      };
    }

    let effectiveOffset = offset;
    let effectiveLimit = limit;
    const locateId = typeof params.locateId === 'string' && params.locateId ? params.locateId : '';
    if (locateId && offset === 0) {
      const rankRow = this.db
        .prepare(`
          SELECT rn FROM (
            SELECT a.id, ROW_NUMBER() OVER (ORDER BY ${orderBy}) - 1 AS rn
            FROM assets a
            WHERE ${whereSql}
          ) WHERE id = ?
        `)
        .get(...args, locateId);
      if (rankRow && Number.isFinite(Number(rankRow.rn))) {
        const idx = Number(rankRow.rn);
        if (idx >= effectiveLimit) {
          if (idx < 480) {
            effectiveLimit = idx + 40;
          } else {
            effectiveOffset = Math.max(0, idx - 24);
          }
        }
      }
    }

    const totalRow = this.db.prepare(`SELECT COUNT(*) AS cnt FROM assets a WHERE ${whereSql}`).get(...args);
    const rows = this.db
      .prepare(`
        SELECT a.id, a.filename, a.root_name, a.rel_dir, a.size, a.mtime, a.width, a.height, a.aspect_ratio,
               a.has_meta, a.positive, a.wd14_text, a.florence_text, a.favorite, a.rating, a.review_status,
               a.seed, a.steps, a.cfg, a.sampler, a.deleted_at, a.dominant_colors, a.stack_key, 1 AS stack_count,
               (SELECT GROUP_CONCAT(tag, '\u001f') FROM asset_tags WHERE asset_id = a.id) AS tags_concat,
               (SELECT GROUP_CONCAT(board_id, '\u001f') FROM board_items WHERE asset_id = a.id) AS boards_concat
        FROM assets a
        WHERE ${whereSql}
        ORDER BY ${orderBy}
        LIMIT ? OFFSET ?
      `)
      .all(...args, effectiveLimit, effectiveOffset);

    return {
      total: Number(totalRow.cnt),
      offset: effectiveOffset,
      limit: effectiveLimit,
      items: rows.map((r) => this._formatListRow(r)),
    };
  }

  _formatListRow(r) {
    let palette = null;
    try {
      const p = JSON.parse(r.dominant_colors || 'null');
      if (p && Array.isArray(p.hex)) palette = p;
    } catch { /* ignore */ }
    return {
      id: r.id,
      name: r.filename,
      dir: r.root_name,
      sub: r.rel_dir,
      size: r.size,
      mtime: r.mtime,
      w: r.width || 1024,
      h: r.height || 1024,
      aspectRatio: r.aspect_ratio || 1,
      hasMeta: Boolean(r.has_meta),
      excerpt: excerpt(r.positive || r.florence_text || r.wd14_text),
      favorite: Boolean(r.favorite),
      rating: r.rating || 0,
      reviewStatus: r.review_status || 'none',
      seed: r.seed,
      steps: r.steps,
      cfg: r.cfg,
      sampler: r.sampler,
      tags: r.tags_concat ? r.tags_concat.split('\u001f') : [],
      boards: r.boards_concat ? r.boards_concat.split('\u001f') : [],
      deletedAt: r.deleted_at,
      palette,
      stackKey: r.stack_key || '',
      stackCount: Number(r.stack_count || 1),
    };
  }

  getDirectoryTree() {
    const rows = this.db
      .prepare('SELECT root, root_name, rel_dir, COUNT(*) AS cnt FROM assets WHERE deleted_at IS NULL GROUP BY root, root_name, rel_dir')
      .all();
    const top = [];
    const index = new Map();
    for (const root of this.config.roots) {
      const node = { name: path.basename(root), path: root, count: 0, children: [] };
      index.set(root, node);
      top.push(node);
    }
    for (const r of rows) {
      let parent = index.get(r.root);
      if (!parent) continue;
      parent.count += Number(r.cnt);
      if (!r.rel_dir) continue;
      let rel = '';
      for (const seg of r.rel_dir.split(/[\\/]/).filter(Boolean)) {
        rel = rel ? `${rel}${path.sep}${seg}` : seg;
        const key = `${r.root}\u0000${rel}`;
        let node = index.get(key);
        if (!node) {
          node = { name: seg, path: rel, count: 0, children: [] };
          index.set(key, node);
          parent.children.push(node);
        }
        node.count += Number(r.cnt);
        parent = node;
      }
    }
    const sortNodes = (list) => {
      list.sort((a, b) => b.count - a.count || a.name.localeCompare(b.name));
      for (const n of list) sortNodes(n.children);
    };
    sortNodes(top);
    return top;
  }

  getFacets() {
    const counts = this.db
      .prepare(`
        SELECT
          COUNT(*) AS total,
          SUM(CASE WHEN indexed_version >= 2 THEN 1 ELSE 0 END) AS indexed_v2,
          SUM(CASE WHEN has_meta = 1 THEN 1 ELSE 0 END) AS with_meta,
          SUM(CASE WHEN favorite = 1 THEN 1 ELSE 0 END) AS favorites,
          SUM(CASE WHEN rating > 0 THEN 1 ELSE 0 END) AS rated,
          SUM(CASE WHEN review_status = 'approved' THEN 1 ELSE 0 END) AS approved,
          SUM(CASE WHEN review_status = 'review' THEN 1 ELSE 0 END) AS review,
          SUM(CASE WHEN review_status = 'rejected' THEN 1 ELSE 0 END) AS rejected
        FROM assets WHERE deleted_at IS NULL
      `)
      .get();
    const trashCount = Number(this.db.prepare('SELECT COUNT(*) AS cnt FROM assets WHERE deleted_at IS NOT NULL').get().cnt);
    const models = this.db
      .prepare(`
        SELECT am.model_name AS name, COUNT(DISTINCT am.asset_id) AS count
        FROM asset_models am JOIN assets a ON a.id = am.asset_id
        WHERE a.deleted_at IS NULL
        GROUP BY am.model_name ORDER BY count DESC, name ASC LIMIT 200
      `)
      .all();
    const loras = this.db
      .prepare(`
        SELECT al.lora_name AS name, COUNT(DISTINCT al.asset_id) AS count
        FROM asset_loras al JOIN assets a ON a.id = al.asset_id
        WHERE a.deleted_at IS NULL
        GROUP BY al.lora_name ORDER BY count DESC, name ASC LIMIT 300
      `)
      .all();
    const tags = this.db
      .prepare(`
        SELECT atg.tag AS name, COUNT(DISTINCT atg.asset_id) AS count
        FROM asset_tags atg JOIN assets a ON a.id = atg.asset_id
        WHERE a.deleted_at IS NULL
        GROUP BY atg.tag ORDER BY count DESC, name ASC LIMIT 200
      `)
      .all();
    const boards = this.listBoards();

    return {
      total: Number(counts.total || 0),
      indexed: Number(counts.indexed_v2 || 0),
      withMeta: Number(counts.with_meta || 0),
      favorites: Number(counts.favorites || 0),
      rated: Number(counts.rated || 0),
      reviewCounts: {
        approved: Number(counts.approved || 0),
        review: Number(counts.review || 0),
        rejected: Number(counts.rejected || 0),
      },
      trashCount,
      models,
      loras,
      tags,
      boards,
    };
  }

  updateAssetMarks(ids, patch = {}) {
    if (!Array.isArray(ids) || !ids.length || ids.length > 500) {
      throw httpError(400, '请选择 1–500 张图片');
    }
    const uniqueIds = [...new Set(ids)];
    const hasFav = typeof patch.favorite === 'boolean';
    const hasRating = Number.isInteger(patch.rating) && patch.rating >= 0 && patch.rating <= 5;
    const hasReview = typeof patch.reviewStatus === 'string' && VALID_REVIEW.has(patch.reviewStatus);
    const hasNote = typeof patch.note === 'string' && patch.note.length <= 4000;
    const hasTagsReplace = Array.isArray(patch.tags);
    const hasTagsAdd = Array.isArray(patch.addTags);
    const hasTagsRemove = Array.isArray(patch.removeTags);

    this.db.exec('BEGIN');
    try {
      for (const id of uniqueIds) {
        const sets = [];
        const args = [];
        if (hasFav) { sets.push('favorite = ?'); args.push(patch.favorite ? 1 : 0); }
        if (hasRating) { sets.push('rating = ?'); args.push(patch.rating); }
        if (hasReview) { sets.push('review_status = ?'); args.push(patch.reviewStatus); }
        if (hasNote) { sets.push('note = ?'); args.push(patch.note); }
        if (sets.length) {
          this.db.prepare(`UPDATE assets SET ${sets.join(', ')} WHERE id = ?`).run(...args, id);
        }
        if (hasTagsReplace) {
          this.db.prepare('DELETE FROM asset_tags WHERE asset_id = ?').run(id);
          const ins = this.db.prepare('INSERT OR IGNORE INTO asset_tags(asset_id, tag) VALUES (?, ?)');
          for (const t of patch.tags.map((v) => String(v).trim()).filter(Boolean).slice(0, 30)) {
            ins.run(id, t.slice(0, 80));
          }
        }
        if (hasTagsAdd) {
          const ins = this.db.prepare('INSERT OR IGNORE INTO asset_tags(asset_id, tag) VALUES (?, ?)');
          for (const t of patch.addTags.map((v) => String(v).trim()).filter(Boolean).slice(0, 30)) {
            ins.run(id, t.slice(0, 80));
          }
        }
        if (hasTagsRemove) {
          const del = this.db.prepare('DELETE FROM asset_tags WHERE asset_id = ? AND tag = ?');
          for (const t of patch.removeTags.map((v) => String(v).trim()).filter(Boolean)) {
            del.run(id, t);
          }
        }
        this.syncFtsRow(id);
      }
      this.db.exec('COMMIT');
    } catch (err) {
      this.db.exec('ROLLBACK');
      throw err;
    }
    return { updated: uniqueIds.length };
  }

  // ---- Boards (Virtual Collections) ----
  listBoards() {
    return this.db
      .prepare(`
        SELECT b.id, b.name, b.color, b.created_at,
               COUNT(CASE WHEN a.deleted_at IS NULL THEN bi.asset_id END) AS count
        FROM boards b
        LEFT JOIN board_items bi ON bi.board_id = b.id
        LEFT JOIN assets a ON a.id = bi.asset_id
        GROUP BY b.id
        ORDER BY b.created_at DESC
      `)
      .all();
  }

  createBoard(name, color = '#3b82f6') {
    const clean = String(name || '').trim().slice(0, 60);
    if (!clean) throw httpError(400, '合集名称不能为空');
    const id = `b_${randomUUID().slice(0, 8)}`;
    try {
      this.db.prepare('INSERT INTO boards(id, name, color, created_at) VALUES (?, ?, ?, ?)').run(id, clean, String(color), Date.now());
    } catch {
      throw httpError(409, '合集名称已存在');
    }
    return { id, name: clean, color, count: 0 };
  }

  deleteBoard(boardId) {
    this.db.prepare('DELETE FROM boards WHERE id = ?').run(boardId);
    return { ok: true };
  }

  setBoardItems(boardId, assetIds, action = 'add') {
    if (!Array.isArray(assetIds) || !assetIds.length) throw httpError(400, '未选择图片');
    const exists = this.db.prepare('SELECT id FROM boards WHERE id = ?').get(boardId);
    if (!exists) throw httpError(404, '合集不存在');
    const now = Date.now();
    this.db.exec('BEGIN');
    try {
      if (action === 'remove') {
        const stmt = this.db.prepare('DELETE FROM board_items WHERE board_id = ? AND asset_id = ?');
        for (const aid of assetIds) stmt.run(boardId, aid);
      } else {
        const stmt = this.db.prepare('INSERT OR IGNORE INTO board_items(board_id, asset_id, added_at) VALUES (?, ?, ?)');
        for (const aid of assetIds) stmt.run(boardId, aid, now);
      }
      this.db.exec('COMMIT');
    } catch (err) {
      this.db.exec('ROLLBACK');
      throw err;
    }
    return { ok: true, count: assetIds.length };
  }

  // ---- Safe Trash / Undo / Purge ----
  async moveToTrash(ids) {
    if (!Array.isArray(ids) || !ids.length || ids.length > 200) throw httpError(400, '请选择 1–200 张图片');
    await fsp.mkdir(this.config.trashDir, { recursive: true });
    const trashed = [];
    const failed = [];

    for (const id of [...new Set(ids)]) {
      try {
        const file = this.resolveAssetFile(id);
        const batchDir = path.join(this.config.trashDir, randomUUID());
        await fsp.mkdir(batchDir, { recursive: true });
        const destFile = path.join(batchDir, path.basename(file.real));
        await fsp.rename(file.real, destFile);

        const companions = [];
        const stem = file.path.replace(/\.[^.]+$/, '');
        const sharesStem = [...IMAGE_EXTS].some((ext) => {
          try { return fs.statSync(`${stem}${ext}`).isFile(); } catch { return false; }
        });
        if (!sharesStem) {
          for (const cand of [`${stem}.json`, `${file.path}.json`]) {
            try {
              const realComp = fs.realpathSync(cand);
              if (!isWithin(file.realRoot, realComp)) continue;
              const destComp = path.join(batchDir, path.basename(realComp));
              await fsp.rename(realComp, destComp);
              companions.push({ original: realComp, trash: destComp });
            } catch { /* optional */ }
          }
        }

        const now = Date.now();
        this.db.exec('BEGIN');
        try {
          this.db.prepare('UPDATE assets SET deleted_at = ? WHERE id = ?').run(now, id);
          this.db.prepare('DELETE FROM assets_fts WHERE asset_id = ?').run(id);
          this.db
            .prepare('INSERT OR REPLACE INTO trash_entries(id, original_path, trash_path, companions_json, filename, size, deleted_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
            .run(id, file.real, destFile, JSON.stringify(companions), path.basename(file.real), file.stat.size, now);
          this.db.exec('COMMIT');
        } catch (err) {
          this.db.exec('ROLLBACK');
          throw err;
        }
        trashed.push({ id, name: path.basename(file.real) });
      } catch (err) {
        failed.push({ id, error: err.message });
      }
    }
    return { trashed, failed };
  }

  async restoreFromTrash(ids) {
    if (!Array.isArray(ids) || !ids.length) throw httpError(400, '请选择要还原的图片');
    const restored = [];
    const failed = [];
    for (const id of [...new Set(ids)]) {
      const entry = this.db.prepare('SELECT * FROM trash_entries WHERE id = ?').get(id);
      if (!entry) { failed.push({ id, error: '回收站记录不存在' }); continue; }
      try {
        await fsp.mkdir(path.dirname(entry.original_path), { recursive: true });
        await fsp.rename(entry.trash_path, entry.original_path);
        const companions = JSON.parse(entry.companions_json || '[]');
        for (const c of companions) {
          try { await fsp.rename(c.trash, c.original); } catch { /* ignore */ }
        }
        await fsp.rm(path.dirname(entry.trash_path), { recursive: true, force: true }).catch(() => {});

        this.db.exec('BEGIN');
        try {
          this.db.prepare('UPDATE assets SET deleted_at = NULL WHERE id = ?').run(id);
          this.db.prepare('DELETE FROM trash_entries WHERE id = ?').run(id);
          this.syncFtsRow(id);
          this.db.exec('COMMIT');
        } catch (err) {
          this.db.exec('ROLLBACK');
          throw err;
        }
        restored.push({ id, name: entry.filename });
      } catch (err) {
        failed.push({ id, error: err.message });
      }
    }
    return { restored, failed };
  }

  async purgeTrash(ids = null) {
    const entries = ids
      ? ids.map((id) => this.db.prepare('SELECT * FROM trash_entries WHERE id = ?').get(id)).filter(Boolean)
      : this.db.prepare('SELECT * FROM trash_entries').all();
    let purged = 0;
    for (const entry of entries) {
      await fsp.rm(path.dirname(entry.trash_path), { recursive: true, force: true }).catch(() => {});
      this.db.exec('BEGIN');
      try {
        this.db.prepare('DELETE FROM trash_entries WHERE id = ?').run(entry.id);
        this.db.prepare('DELETE FROM assets WHERE id = ?').run(entry.id);
        this.db.prepare('DELETE FROM assets_fts WHERE asset_id = ?').run(entry.id);
        this.db.exec('COMMIT');
        purged++;
      } catch {
        this.db.exec('ROLLBACK');
      }
    }
    return { purged };
  }

  getTrashFile(id) {
    const entry = this.db.prepare('SELECT * FROM trash_entries WHERE id = ?').get(id);
    if (!entry || !fs.existsSync(entry.trash_path)) throw httpError(404, '回收站文件不存在');
    return entry.trash_path;
  }

  close() {
    try { this.db.close(); } catch { /* ignore */ }
  }
}
