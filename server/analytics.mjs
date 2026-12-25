import path from 'node:path';
import { spawn } from 'node:child_process';
import { APP_ROOT } from './config.mjs';

function stemKey(v) {
  const n = String(v || '').replace(/\\/g, '/').toLowerCase();
  const base = n.split('/').pop() || n;
  return base.replace(/\.[^.]+$/, '');
}

export class GalleryAnalytics {
  constructor(config, db, kb, emit) {
    this.config = config;
    this.db = db;
    this.kb = kb;
    this.emit = emit || (() => {});
    this.paletteJob = null;
    this.closed = false;
  }

  getCalendar(days = 365) {
    const cutoff = Date.now() - Math.min(730, Math.max(30, Number(days) || 365)) * 86400000;
    const rows = this.db.db
      .prepare(`
        SELECT strftime('%Y-%m-%d', mtime / 1000, 'unixepoch', 'localtime') AS day,
               COUNT(*) AS count,
               SUM(CASE WHEN favorite = 1 OR rating >= 4 THEN 1 ELSE 0 END) AS curated
        FROM assets
        WHERE deleted_at IS NULL AND mtime >= ?
        GROUP BY day
        ORDER BY day ASC
      `)
      .all(cutoff);
    const maxCount = rows.reduce((m, r) => Math.max(m, Number(r.count)), 0);
    return { days: rows, maxCount };
  }

  getInsights() {
    const overview = this.db.db
      .prepare(`
        SELECT
          COUNT(*) AS totalImages,
          COALESCE(SUM(size), 0) AS totalImageBytes,
          SUM(CASE WHEN has_meta = 1 THEN 1 ELSE 0 END) AS withMeta,
          SUM(CASE WHEN favorite = 1 THEN 1 ELSE 0 END) AS favorites,
          SUM(CASE WHEN rating >= 4 THEN 1 ELSE 0 END) AS highRated,
          SUM(CASE WHEN review_status = 'approved' THEN 1 ELSE 0 END) AS approved,
          SUM(CASE WHEN dominant_colors != '[]' AND dominant_colors != '' THEN 1 ELSE 0 END) AS colorIndexed
        FROM assets WHERE deleted_at IS NULL
      `)
      .get();

    // Aspect ratio buckets
    const ratios = this.db.db
      .prepare(`
        SELECT
          SUM(CASE WHEN aspect_ratio < 0.92 THEN 1 ELSE 0 END) AS portrait,
          SUM(CASE WHEN aspect_ratio > 1.08 THEN 1 ELSE 0 END) AS landscape,
          SUM(CASE WHEN aspect_ratio BETWEEN 0.92 AND 1.08 THEN 1 ELSE 0 END) AS square
        FROM assets WHERE deleted_at IS NULL AND aspect_ratio IS NOT NULL
      `)
      .get();

    // Top Samplers & CFG distribution
    const samplers = this.db.db
      .prepare(`
        SELECT sampler AS name, COUNT(*) AS count,
               SUM(CASE WHEN favorite = 1 OR rating >= 4 THEN 1 ELSE 0 END) AS highScore
        FROM assets
        WHERE deleted_at IS NULL AND sampler IS NOT NULL AND sampler != ''
        GROUP BY sampler ORDER BY count DESC LIMIT 10
      `)
      .all();

    // Top Models & LoRAs
    const topModels = this.db.db
      .prepare(`
        SELECT am.model_name AS name, COUNT(DISTINCT am.asset_id) AS count
        FROM asset_models am JOIN assets a ON a.id = am.asset_id
        WHERE a.deleted_at IS NULL
        GROUP BY am.model_name ORDER BY count DESC LIMIT 12
      `)
      .all();

    const topLoras = this.db.db
      .prepare(`
        SELECT al.lora_name AS name, COUNT(DISTINCT al.asset_id) AS count,
               ROUND(AVG(al.strength_model), 2) AS avgStrength
        FROM asset_loras al JOIN assets a ON a.id = al.asset_id
        WHERE a.deleted_at IS NULL
        GROUP BY al.lora_name ORDER BY count DESC LIMIT 15
      `)
      .all();

    // LoRA Co-occurrence pairs
    const cooccurrence = this.db.db
      .prepare(`
        SELECT a1.lora_name AS loraA, a2.lora_name AS loraB, COUNT(DISTINCT a1.asset_id) AS count
        FROM asset_loras a1
        JOIN asset_loras a2 ON a1.asset_id = a2.asset_id AND a1.lora_name < a2.lora_name
        JOIN assets a ON a.id = a1.asset_id
        WHERE a.deleted_at IS NULL
        GROUP BY a1.lora_name, a2.lora_name
        HAVING count >= 2
        ORDER BY count DESC
        LIMIT 16
      `)
      .all();

    // Disk & Dust-Collecting Asset Audit from inventory.json
    const inv = this.kb.loadInventory();
    const modelUsage = this.kb.usageMapModels();
    const loraUsage = this.kb.usageMapLoras();
    let totalModelGb = 0;
    let dustModelGb = 0;
    let dustCount = 0;
    const byCategory = new Map();
    const dustTop = [];

    if (inv?.rows) {
      for (const r of inv.rows) {
        const gb = Number(r.gb) || 0;
        const cat = r.cat || 'other';
        totalModelGb += gb;
        const used = cat === 'loras'
          ? (loraUsage.get(stemKey(r.name || r.rel))?.count || 0)
          : (modelUsage.get(stemKey(r.name || r.rel)) || 0);
        const cur = byCategory.get(cat) || { cat, count: 0, gb: 0, dustGb: 0, dustCount: 0 };
        cur.count++;
        cur.gb += gb;
        if (used === 0) {
          dustModelGb += gb;
          dustCount++;
          cur.dustGb += gb;
          cur.dustCount++;
          if (['checkpoints', 'diffusion_models', 'unet', 'loras'].includes(cat) && gb >= 0.15) {
            dustTop.push({ name: r.name, cat, arch: r.arch || '', gb: +gb.toFixed(2), rel: r.rel });
          }
        }
        byCategory.set(cat, cur);
      }
    }
    dustTop.sort((a, b) => b.gb - a.gb);

    // Color bucket distribution
    const colorBuckets = this.db.db
      .prepare(`
        SELECT json_extract(dominant_colors, '$.bucket') AS bucket, COUNT(*) AS count
        FROM assets
        WHERE deleted_at IS NULL AND dominant_colors LIKE '{%'
        GROUP BY bucket ORDER BY count DESC
      `)
      .all();

    return {
      overview: {
        totalImages: Number(overview.totalImages || 0),
        totalImageGb: +(Number(overview.totalImageBytes || 0) / 1073741824).toFixed(2),
        withMeta: Number(overview.withMeta || 0),
        favorites: Number(overview.favorites || 0),
        highRated: Number(overview.highRated || 0),
        approved: Number(overview.approved || 0),
        colorIndexed: Number(overview.colorIndexed || 0),
        totalModelGb: +totalModelGb.toFixed(1),
        dustModelGb: +dustModelGb.toFixed(1),
        dustCount,
      },
      ratios: {
        portrait: Number(ratios.portrait || 0),
        landscape: Number(ratios.landscape || 0),
        square: Number(ratios.square || 0),
      },
      samplers,
      topModels,
      topLoras,
      cooccurrence,
      storageByCategory: [...byCategory.values()]
        .map((c) => ({ ...c, gb: +c.gb.toFixed(1), dustGb: +c.dustGb.toFixed(1) }))
        .sort((a, b) => b.gb - a.gb),
      dustTop: dustTop.slice(0, 15),
      colorBuckets,
      paletteJob: this.paletteJob,
    };
  }

  startPaletteBackfill(batchLimit = 400) {
    if (this.paletteJob?.state === 'running') return this.paletteJob;
    const rows = this.db.db
      .prepare(`SELECT id, path FROM assets WHERE deleted_at IS NULL AND (dominant_colors = '[]' OR dominant_colors = '') ORDER BY mtime DESC LIMIT ?`)
      .all(batchLimit);
    const job = { state: 'running', total: rows.length, completed: 0 };
    this.paletteJob = job;

    (async () => {
      const script = path.join(APP_ROOT, 'scripts', 'palette.py');
      const upd = this.db.db.prepare('UPDATE assets SET dominant_colors = ? WHERE id = ?');
      for (let i = 0; i < rows.length && !this.closed && job.state === 'running'; i += 40) {
        const chunk = rows.slice(i, i + 40);
        const result = await new Promise((resolve) => {
          const child = spawn(this.config.python, ['-X', 'utf8', script], { windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
          let out = '';
          child.stdout.setEncoding('utf8');
          child.stdout.on('data', (d) => { out += d; });
          child.on('close', () => {
            try { resolve(JSON.parse(out)); } catch { resolve({}); }
          });
          child.on('error', () => resolve({}));
          child.stdin.end(JSON.stringify(chunk));
        });
        this.db.db.exec('BEGIN');
        try {
          for (const item of chunk) {
            if (result[item.id]) upd.run(JSON.stringify(result[item.id]), item.id);
          }
          this.db.db.exec('COMMIT');
        } catch {
          this.db.db.exec('ROLLBACK');
        }
        job.completed = Math.min(job.total, i + chunk.length);
        this.emit('palette', { ...job });
      }
      if (job.state === 'running') job.state = 'done';
      this.emit('palette', { ...job });
    })().catch((err) => {
      job.state = 'error';
      job.error = err.message;
    });

    return job;
  }

  close() {
    this.closed = true;
    if (this.paletteJob?.state === 'running') this.paletteJob.state = 'cancelled';
  }
}
