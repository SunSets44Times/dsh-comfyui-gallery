import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import YAML from 'yaml';
import { httpError } from './config.mjs';

const MODEL_EXTS = new Set(['.safetensors', '.ckpt', '.gguf', '.pt', '.pth', '.bin']);
const LORA_EXTS = new Set(['.safetensors', '.ckpt', '.pt']);
const MODEL_CATS = [
  'checkpoints',
  'diffusion_models',
  'unet',
  'loras',
  'vae',
  'controlnet',
  'text_encoders',
  'clip',
  'upscale_models',
  'embeddings',
];
const PREVIEW_EXTS = ['.png', '.jpg', '.jpeg', '.webp'];

function normKey(v) {
  return String(v || '').replace(/\\/g, '/').toLowerCase();
}
function stemKey(v) {
  const n = normKey(v);
  const base = n.split('/').pop() || n;
  return base.replace(/\.[^.]+$/, '');
}
function guessArchFromPath(str) {
  const s = String(str || '').toLowerCase();
  if (/krea.?2|krea2/.test(s)) return 'Krea2';
  if (/flux.?2|flux2/.test(s)) return 'Flux2';
  if (/flux/.test(s)) return 'Flux1';
  if (/anima/.test(s)) return 'Anima';
  if (/illustrious|ilxl/.test(s)) return 'Illustrious';
  if (/noob/.test(s)) return 'NoobAI';
  if (/pony/.test(s)) return 'Pony';
  if (/moss/.test(s)) return 'MOSS';
  if (/z[_-]?image/.test(s)) return 'Z-Image';
  if (/qwen/.test(s)) return 'Qwen-Image';
  if (/wan2|wan_/.test(s)) return 'Wan';
  if (/chroma/.test(s)) return 'Chroma';
  if (/sd3|sd_3/.test(s)) return 'SD3';
  if (/sdxl|xl/.test(s)) return 'SDXL';
  if (/sd15|sd1\.5|v1-5/.test(s)) return 'SD1.5';
  return '';
}

function findAdjacentPreviews(filePath) {
  const dir = path.dirname(filePath);
  const stem = path.basename(filePath, path.extname(filePath));
  const found = [];
  for (const suffix of ['.preview', '']) {
    for (const ext of PREVIEW_EXTS) {
      const candidate = path.join(dir, `${stem}${suffix}${ext}`);
      if (fs.existsSync(candidate)) found.push(candidate);
    }
  }
  return [...new Set(found)];
}

function readLoraSidecar(filePath) {
  const dir = path.dirname(filePath);
  const stem = path.basename(filePath, path.extname(filePath));
  for (const name of [`${stem}.civitai.info`, `${stem}.json`]) {
    const p = path.join(dir, name);
    if (!fs.existsSync(p)) continue;
    try {
      const data = JSON.parse(fs.readFileSync(p, 'utf8'));
      if (data && typeof data === 'object') return data;
    } catch { /* ignore invalid sidecar */ }
  }
  return null;
}

export class AssetsKB {
  constructor(config, db) {
    this.config = config;
    this.db = db;
    this.invCache = { mtimeMs: -1, data: null };
    this.directInvCache = { scannedAt: 0, data: null };
    this.factsCache = { mtimeMs: -1, list: [] };
    this.directFactsCache = { scannedAt: 0, list: [] };
    this.profilesCache = { loadedAt: 0, byRel: new Map(), byStem: new Map(), list: [] };
  }

  scanModelsDir() {
    if (this.directInvCache.data && Date.now() - this.directInvCache.scannedAt < 30000) {
      return this.directInvCache.data;
    }
    if (!this.config.comfyRoot) return null;
    const modelsRoot = path.join(this.config.comfyRoot, 'models');
    if (!fs.existsSync(modelsRoot)) return null;

    const rows = [];
    const walk = (dir, cat, depth) => {
      if (depth > 4) return;
      let entries;
      try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
      for (const entry of entries) {
        if (entry.name.startsWith('.')) continue;
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) {
          walk(full, cat, depth + 1);
        } else if (entry.isFile()) {
          const ext = path.extname(entry.name).toLowerCase();
          if (!MODEL_EXTS.has(ext)) continue;
          try {
            const stat = fs.statSync(full);
            const rel = path.relative(modelsRoot, full).replace(/\\/g, '/');
            rows.push({
              name: entry.name,
              rel,
              cat,
              arch: guessArchFromPath(rel),
              train_base: '',
              quant: /fp8/i.test(entry.name) ? 'FP8' : /q[4568]_[0k]/i.test(entry.name) ? 'GGUF' : '',
              gb: +(stat.size / 1073741824).toFixed(3),
              note: '',
              sha256: '',
            });
          } catch { /* ignore unreadable */ }
        }
      }
    };

    for (const cat of MODEL_CATS) {
      const catDir = path.join(modelsRoot, cat);
      if (fs.existsSync(catDir)) walk(catDir, cat, 0);
    }

    const data = {
      generated_at: new Date().toISOString(),
      models_root: modelsRoot,
      source: 'direct_scan',
      rows,
    };
    this.directInvCache = { scannedAt: Date.now(), data };
    return data;
  }

  scanLorasDir() {
    if (this.directFactsCache.list.length && Date.now() - this.directFactsCache.scannedAt < 30000) {
      return this.directFactsCache.list;
    }
    if (!this.config.comfyRoot) return [];
    const lorasRoot = path.join(this.config.comfyRoot, 'models', 'loras');
    if (!fs.existsSync(lorasRoot)) return [];

    const list = [];
    const walk = (dir, depth) => {
      if (depth > 4) return;
      let entries;
      try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
      for (const entry of entries) {
        if (entry.name.startsWith('.')) continue;
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) {
          walk(full, depth + 1);
        } else if (entry.isFile()) {
          const ext = path.extname(entry.name).toLowerCase();
          if (!LORA_EXTS.has(ext)) continue;
          try {
            const stat = fs.statSync(full);
            const rel = path.relative(lorasRoot, full).replace(/\\/g, '/');
            const sidecar = readLoraSidecar(full);
            const triggers = Array.isArray(sidecar?.trainedWords)
              ? sidecar.trainedWords.filter((t) => typeof t === 'string' && t.trim())
              : typeof sidecar?.activation_text === 'string'
                ? sidecar.activation_text.split(',').map((s) => s.trim()).filter(Boolean)
                : [];
            const desc = String(sidecar?.description || sidecar?.notes || '')
              .replace(/<[^>]+>/g, ' ')
              .replace(/\s+/g, ' ')
              .trim()
              .slice(0, 260);
            list.push({
              filename: entry.name,
              rel_path: rel,
              display_name: sidecar?.model?.name || sidecar?.name || entry.name.replace(/\.[^.]+$/, ''),
              base_model: sidecar?.baseModel || sidecar?.sd_version || guessArchFromPath(rel) || 'Unknown',
              trigger_words: triggers,
              tags: Array.isArray(sidecar?.tags) ? sidecar.tags : [],
              description_excerpt: desc,
              civitai_recommended_weight: typeof sidecar?.preferredWeight === 'number' ? sidecar.preferredWeight : null,
              gb: +(stat.size / 1073741824).toFixed(3),
              preview_images: findAdjacentPreviews(full),
            });
          } catch { /* ignore unreadable */ }
        }
      }
    };
    walk(lorasRoot, 0);
    this.directFactsCache = { scannedAt: Date.now(), list };
    return list;
  }

  loadInventory() {
    const p = this.config.inventoryPath;
    if (p && fs.existsSync(p)) {
      const stat = fs.statSync(p);
      if (this.invCache.data && this.invCache.mtimeMs === stat.mtimeMs) return this.invCache.data;
      const data = JSON.parse(fs.readFileSync(p, 'utf8'));
      this.invCache = { mtimeMs: stat.mtimeMs, data };
      return data;
    }
    return this.scanModelsDir();
  }

  loadFacts() {
    const p = this.config.kbRoot ? path.join(this.config.kbRoot, 'facts', 'loras_facts.jsonl') : '';
    if (p && fs.existsSync(p)) {
      const stat = fs.statSync(p);
      if (this.factsCache.mtimeMs === stat.mtimeMs) return this.factsCache.list;
      const lines = fs.readFileSync(p, 'utf8').split(/\r?\n/).filter(Boolean);
      const list = [];
      for (const line of lines) {
        try { list.push(JSON.parse(line)); } catch { /* skip */ }
      }
      this.factsCache = { mtimeMs: stat.mtimeMs, list };
      return list;
    }
    return this.scanLorasDir();
  }

  loadProfiles(force = false) {
    if (!this.config.kbRoot) return this.profilesCache;
    if (!force && Date.now() - this.profilesCache.loadedAt < 15000 && this.profilesCache.list.length) {
      return this.profilesCache;
    }
    const dir = path.join(this.config.kbRoot, 'profiles');
    const byRel = new Map();
    const byStem = new Map();
    const list = [];
    const walk = (d) => {
      if (!fs.existsSync(d)) return;
      for (const entry of fs.readdirSync(d, { withFileTypes: true })) {
        const full = path.join(d, entry.name);
        if (entry.isDirectory()) walk(full);
        else if (entry.isFile() && entry.name.endsWith('.yaml') && !entry.name.startsWith('_')) {
          try {
            const doc = YAML.parse(fs.readFileSync(full, 'utf8'));
            if (!doc || typeof doc !== 'object') continue;
            doc._yamlPath = full;
            list.push(doc);
            if (doc.rel_path) byRel.set(normKey(doc.rel_path), doc);
            if (doc.filename) byStem.set(stemKey(doc.filename), doc);
            if (doc.id) byStem.set(normKey(doc.id), doc);
          } catch { /* ignore broken yaml */ }
        }
      }
    };
    walk(dir);
    this.profilesCache = { loadedAt: Date.now(), byRel, byStem, list };
    return this.profilesCache;
  }

  usageMapModels() {
    const rows = this.db.db
      .prepare('SELECT model_name, COUNT(DISTINCT asset_id) AS cnt FROM asset_models am JOIN assets a ON a.id = am.asset_id WHERE a.deleted_at IS NULL GROUP BY model_name')
      .all();
    const map = new Map();
    for (const r of rows) {
      const k = stemKey(r.model_name);
      map.set(k, (map.get(k) || 0) + Number(r.cnt));
    }
    return map;
  }

  usageMapLoras() {
    const rows = this.db.db
      .prepare(`
        SELECT al.lora_name,
               COUNT(DISTINCT al.asset_id) AS cnt,
               (SELECT a2.id FROM asset_loras al2 JOIN assets a2 ON a2.id = al2.asset_id
                WHERE al2.lora_name = al.lora_name AND a2.deleted_at IS NULL
                ORDER BY a2.favorite DESC, a2.rating DESC, a2.mtime DESC LIMIT 1) AS sample_id
        FROM asset_loras al JOIN assets a ON a.id = al.asset_id
        WHERE a.deleted_at IS NULL
        GROUP BY al.lora_name
      `)
      .all();
    const map = new Map();
    for (const r of rows) {
      const k = stemKey(r.lora_name);
      const prev = map.get(k);
      const cnt = Number(r.cnt);
      map.set(k, {
        count: (prev?.count || 0) + cnt,
        sampleId: prev?.sampleId || r.sample_id || null,
      });
    }
    return map;
  }

  listModels(params = {}) {
    const inv = this.loadInventory();
    if (!inv || !Array.isArray(inv.rows)) {
      return { generatedAt: null, total: 0, items: [], categories: [], arches: [] };
    }
    const usage = this.usageMapModels();
    const rawCat = String(params.category || 'main').trim().toLowerCase();
    let allowedCats = null;
    if (rawCat === 'main') allowedCats = new Set(['checkpoints', 'diffusion_models', 'unet']);
    else if (rawCat !== 'all') allowedCats = new Set(rawCat.split(',').map((s) => s.trim()).filter(Boolean));

    const archFilter = String(params.arch || '').trim().toLowerCase();
    const q = String(params.query || params.q || '').trim().toLowerCase();
    const sort = String(params.sort || 'usage');

    const categories = [...new Set(inv.rows.map((r) => r.cat).filter(Boolean))].sort();
    const arches = [...new Set(inv.rows.map((r) => r.arch).filter(Boolean))].sort();

    let matched = inv.rows.filter((r) => {
      if (allowedCats && !allowedCats.has(String(r.cat || '').toLowerCase())) return false;
      if (archFilter && !String(r.arch || '').toLowerCase().includes(archFilter)) return false;
      if (q) {
        const hay = `${r.name || ''}\n${r.rel || ''}\n${r.cat || ''}\n${r.arch || ''}\n${r.train_base || ''}\n${r.note || ''}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    }).map((r) => ({
      name: r.name,
      rel: r.rel,
      cat: r.cat,
      arch: r.arch || '',
      train_base: r.train_base || '',
      quant: r.quant || '',
      gb: Number(r.gb) || 0,
      note: r.note || '',
      sha256: r.sha256 || '',
      absPath: inv.models_root ? path.join(inv.models_root, r.rel) : r.rel,
      usageCount: usage.get(stemKey(r.name || r.rel)) || 0,
    }));

    if (sort === 'size') matched.sort((a, b) => b.gb - a.gb || a.name.localeCompare(b.name));
    else if (sort === 'name') matched.sort((a, b) => a.name.localeCompare(b.name));
    else matched.sort((a, b) => b.usageCount - a.usageCount || b.gb - a.gb || a.name.localeCompare(b.name));

    const limit = Math.min(2000, Math.max(1, Number(params.limit) || 100));
    const offset = Math.max(0, Number(params.offset) || 0);
    return {
      generatedAt: inv.generated_at,
      total: matched.length,
      categories,
      arches,
      items: matched.slice(offset, offset + limit),
    };
  }

  listLoras(params = {}) {
    const facts = this.loadFacts();
    const profiles = this.loadProfiles();
    const usage = this.usageMapLoras();
    const q = String(params.query || params.q || '').trim().toLowerCase();
    const baseFilter = String(params.base || '').trim().toLowerCase();
    const statusFilter = String(params.status || '').trim().toLowerCase();
    const slotFilter = String(params.slot || '').trim().toLowerCase();
    const onlyProfiled = params.profiled === '1' || params.profiled === 'true';

    const merged = facts.map((f) => {
      const rel = f.rel_path || f.rel || '';
      const prof = profiles.byRel.get(normKey(rel)) || profiles.byStem.get(stemKey(rel || f.filename));
      const uInfo = usage.get(stemKey(rel || f.filename));
      const useCount = uInfo?.count || 0;
      const sampleAssetId = uInfo?.sampleId || null;
      const base = prof?.base_model || f.base_model || f.arch || 'Unknown';
      const triggers = prof?.trigger_words?.length ? prof.trigger_words : (f.trigger_words || []);
      const previews = prof?.preview_images?.length ? prof.preview_images : (f.preview_images || []);
      return {
        id: prof?.id || stemKey(rel || f.filename),
        filename: f.filename || path.basename(rel),
        displayName: prof?.display_name || f.display_name || f.civitai_name || f.filename || path.basename(rel),
        relativePath: rel,
        baseModel: base,
        type: prof?.type || null,
        slot: prof?.slot || null,
        status: prof?.status || 'facts_only',
        hasProfile: Boolean(prof),
        triggers,
        tags: prof?.tags || f.tags || [],
        recommendedWeight: prof?.recommended_weight ?? f.civitai_recommended_weight ?? null,
        testedWeightRange: prof?.tested_weight_range ?? null,
        visualFeatures: prof?.visual_features || [],
        summary: prof?.visual_review?.summary || f.description_excerpt || '',
        gb: Number(f.gb) || (Number(f.size_mb) ? +(Number(f.size_mb) / 1024).toFixed(3) : 0),
        usageCount: useCount,
        sampleAssetId,
        previewCount: previews.length,
        firstPreview: previews[0] || null,
      };
    });

    const bases = [...new Set(merged.map((m) => m.baseModel).filter(Boolean))].sort();
    const slots = [...new Set(merged.map((m) => m.slot).filter(Boolean))].sort();

    let filtered = merged.filter((item) => {
      if (onlyProfiled && !item.hasProfile) return false;
      if (baseFilter && !String(item.baseModel).toLowerCase().includes(baseFilter)) return false;
      if (statusFilter && item.status.toLowerCase() !== statusFilter) return false;
      if (slotFilter && String(item.slot || '').toLowerCase() !== slotFilter) return false;
      if (q) {
        const hay = `${item.id}\n${item.displayName}\n${item.filename}\n${item.relativePath}\n${item.baseModel}\n${item.triggers.join(' ')}\n${item.tags.join(' ')}\n${item.visualFeatures.join(' ')}\n${item.summary}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });

    const sort = String(params.sort || 'profile');
    if (sort === 'usage') filtered.sort((a, b) => b.usageCount - a.usageCount || Number(b.hasProfile) - Number(a.hasProfile));
    else if (sort === 'name') filtered.sort((a, b) => a.displayName.localeCompare(b.displayName));
    else filtered.sort((a, b) => Number(b.hasProfile) - Number(a.hasProfile) || b.usageCount - a.usageCount || a.displayName.localeCompare(b.displayName));

    const limit = Math.min(2000, Math.max(1, Number(params.limit) || 60));
    const offset = Math.max(0, Number(params.offset) || 0);
    return {
      total: filtered.length,
      totalAll: merged.length,
      profiledCount: merged.filter((m) => m.hasProfile).length,
      bases,
      slots,
      items: filtered.slice(offset, offset + limit),
    };
  }

  getLoraDetail(idOrQuery, maxSamples = 8) {
    const facts = this.loadFacts();
    const profiles = this.loadProfiles();
    const target = normKey(idOrQuery);
    const targetStem = stemKey(idOrQuery);

    const fact = facts.find((f) => {
      const rel = normKey(f.rel_path || f.rel || '');
      const st = stemKey(rel || f.filename);
      return rel === target || st === targetStem || normKey(f.filename) === target;
    });
    const prof =
      profiles.byStem.get(targetStem) ||
      profiles.byRel.get(target) ||
      (fact ? profiles.byRel.get(normKey(fact.rel_path || fact.rel)) || profiles.byStem.get(stemKey(fact.filename)) : null);

    if (!fact && !prof) {
      // Fuzzy fallback
      const list = this.listLoras({ q: idOrQuery, limit: 1 });
      if (!list.items.length) throw httpError(404, `未找到匹配 "${idOrQuery}" 的 LoRA`);
      return this.getLoraDetail(list.items[0].relativePath || list.items[0].id, maxSamples);
    }

    const rel = prof?.rel_path || fact?.rel_path || fact?.rel || '';
    const st = stemKey(rel || prof?.filename || fact?.filename);
    const lorasRoot = this.config.comfyRoot ? path.join(this.config.comfyRoot, 'models', 'loras') : '';
    const absPath = rel && lorasRoot ? path.join(lorasRoot, rel) : '';

    // Resolve preview paths
    const rawPreviews = [...(prof?.preview_images || []), ...(fact?.preview_images || [])];
    const previewPaths = [...new Set(rawPreviews)]
      .map((p) => (path.isAbsolute(p) ? p : lorasRoot ? path.join(lorasRoot, p) : p))
      .filter((p) => fs.existsSync(p))
      .slice(0, 4);

    // Find gallery samples from SQLite
    const sampleRows = this.db.db
      .prepare(`
        SELECT a.id, a.filename, a.path, a.width, a.height, a.favorite, a.rating, a.positive, a.mtime,
               al.strength_model, al.strength_clip
        FROM asset_loras al
        JOIN assets a ON a.id = al.asset_id
        WHERE a.deleted_at IS NULL AND (LOWER(al.lora_name) LIKE ? OR LOWER(al.lora_name) LIKE ?)
        ORDER BY a.favorite DESC, a.rating DESC, a.mtime DESC
        LIMIT ?
      `)
      .all(`%${st}%`, `%${rel.toLowerCase()}%`, Math.min(24, Math.max(0, maxSamples)));

    const totalMatches = Number(
      this.db.db
        .prepare(`
          SELECT COUNT(DISTINCT al.asset_id) AS cnt
          FROM asset_loras al JOIN assets a ON a.id = al.asset_id
          WHERE a.deleted_at IS NULL AND (LOWER(al.lora_name) LIKE ? OR LOWER(al.lora_name) LIKE ?)
        `)
        .get(`%${st}%`, `%${rel.toLowerCase()}%`).cnt,
    );

    const usedWithModels = this.db.db
      .prepare(`
        SELECT am.model_name AS model, COUNT(DISTINCT am.asset_id) AS count
        FROM asset_models am
        WHERE am.asset_id IN (
          SELECT al.asset_id FROM asset_loras al JOIN assets a ON a.id = al.asset_id
          WHERE a.deleted_at IS NULL AND (LOWER(al.lora_name) LIKE ? OR LOWER(al.lora_name) LIKE ?)
        )
        GROUP BY am.model_name ORDER BY count DESC LIMIT 8
      `)
      .all(`%${st}%`, `%${rel.toLowerCase()}%`);

    return {
      id: prof?.id || st,
      name: prof?.display_name || fact?.display_name || fact?.civitai_name || prof?.filename || fact?.filename || st,
      filename: prof?.filename || fact?.filename || path.basename(rel),
      relativePath: rel,
      path: absPath,
      baseModel: prof?.base_model || fact?.base_model || 'Unknown',
      type: prof?.type || null,
      slot: prof?.slot || null,
      status: prof?.status || 'facts_only',
      hasProfile: Boolean(prof),
      triggers: prof?.trigger_words?.length ? prof.trigger_words : (fact?.trigger_words || []),
      civitaiRecommendedWeight: prof?.civitai_recommended_weight ?? fact?.civitai_recommended_weight ?? null,
      recommendedWeight: prof?.recommended_weight ?? null,
      testedWeightRange: prof?.tested_weight_range ?? null,
      visualFeatures: prof?.visual_features || [],
      strengths: prof?.strengths || [],
      weaknesses: prof?.weaknesses || [],
      compatibleLoras: prof?.compatible_loras || [],
      conflictingLoras: prof?.conflicting_loras || [],
      visualReview: prof?.visual_review || null,
      recommendedParams: prof?.recommended_params || null,
      tags: prof?.tags || fact?.tags || [],
      notes: prof?.notes || '',
      callRef: `<lora:${rel.replace(/\.[^.]+$/, '')}:${prof?.recommended_weight ?? 1}>`,
      previewPaths,
      galleryUsage: {
        totalMatches,
        usedWithModels,
        samples: sampleRows.map((s) => ({
          id: s.id,
          name: s.filename,
          path: s.path,
          size: s.width && s.height ? `${s.width}x${s.height}` : undefined,
          favorite: Boolean(s.favorite),
          rating: s.rating || 0,
          strengthModel: s.strength_model,
          strengthClip: s.strength_clip,
          positive: (s.positive || '').slice(0, 220),
          mtime: s.mtime,
        })),
      },
      yamlPath: prof?._yamlPath || null,
    };
  }

  async updateLoraProfile(idOrRel, patch = {}) {
    const profiles = this.loadProfiles(true);
    const target = normKey(idOrRel);
    const st = stemKey(idOrRel);
    const prof = profiles.byRel.get(target) || profiles.byStem.get(st);
    if (!prof?._yamlPath) {
      throw httpError(404, '该 LoRA 尚未在 kb/profiles/ 建立 YAML 档案（仅支持对已建档 LoRA 执行人工复核写回）');
    }
    const VALID_STATUS = new Set(['untested', 'draft_vlm', 'candidate', 'curated', 'deprecated']);
    const VALID_SLOT = new Set(['utility', 'primary_style', 'texture_material', 'lighting_grade', 'subject', 'modifier_slider', '']);

    const raw = await fsp.readFile(prof._yamlPath, 'utf8');
    const doc = YAML.parseDocument(raw);

    if (typeof patch.status === 'string' && VALID_STATUS.has(patch.status)) {
      doc.set('status', patch.status);
    }
    if (patch.slot !== undefined) {
      const s = patch.slot === null ? '' : String(patch.slot);
      if (!VALID_SLOT.has(s)) throw httpError(400, '无效的槽位值');
      doc.set('slot', s || null);
    }
    if (patch.recommendedWeight !== undefined) {
      const w = patch.recommendedWeight === null || patch.recommendedWeight === '' ? null : Number(patch.recommendedWeight);
      if (w !== null && !Number.isFinite(w)) throw httpError(400, '推荐权重须为数字');
      doc.set('recommended_weight', w);
    }
    if (Array.isArray(patch.testedWeightRange) && patch.testedWeightRange.length === 2) {
      const [lo, hi] = patch.testedWeightRange.map(Number);
      if (Number.isFinite(lo) && Number.isFinite(hi)) doc.set('tested_weight_range', [lo, hi]);
    }
    if (typeof patch.notes === 'string') {
      doc.set('notes', patch.notes.slice(0, 4000));
    }

    const tmp = `${prof._yamlPath}.tmp`;
    await fsp.writeFile(tmp, doc.toString(), 'utf8');
    await fsp.rename(tmp, prof._yamlPath);
    this.loadProfiles(true);
    return this.getLoraDetail(idOrRel, 8);
  }

  async exportRecipeDraft(detail, opts = {}) {
    const slug = String(opts.id || detail.name || 'recipe')
      .replace(/\.[^.]+$/, '')
      .toLowerCase()
      .replace(/[^a-z0-9\u4e00-\u9fa5_-]+/g, '_')
      .replace(/^_+|_+$/g, '')
      .slice(0, 48) || `recipe_${Date.now()}`;
    const recipesDir = this.config.kbRoot
      ? path.join(this.config.kbRoot, 'recipes')
      : path.join(this.config.cacheDir, 'recipes');
    await fsp.mkdir(recipesDir, { recursive: true });
    const targetPath = path.join(recipesDir, `${slug}.yaml`);

    const allModels = Object.values(detail.models || {}).flat();
    const baseFile = detail.models?.checkpoint?.[0] || detail.models?.unet?.[0] || allModels[0] || null;
    const guessFamily = (str) => {
      const s = String(str || '').toLowerCase();
      if (s.includes('krea')) return 'Krea2';
      if (s.includes('anima')) return 'Anima';
      if (s.includes('illustrious') || s.includes('ilxl')) return 'Illustrious';
      if (s.includes('noob')) return 'NoobAI';
      if (s.includes('pony')) return 'Pony';
      if (s.includes('moss')) return 'MOSS';
      if (s.includes('flux')) return 'Flux1';
      if (s.includes('zimage') || s.includes('z_image')) return 'ZImage';
      return 'Unknown';
    };

    const recipe = {
      id: slug,
      display_name: opts.displayName || detail.name.replace(/\.[^.]+$/, ''),
      base_family: opts.baseFamily || guessFamily(baseFile),
      base_model_file: baseFile,
      status: 'candidate',
      goal: opts.goal || '',
      sampler_params: {
        steps: detail.sampling?.steps ?? null,
        cfg: detail.sampling?.cfg ?? null,
        sampler: detail.sampling?.samplerName ?? null,
        scheduler: detail.sampling?.scheduler ?? null,
        resolution: detail.width && detail.height ? `${detail.width}x${detail.height}` : null,
        clip_skip: null,
      },
      slots: (detail.loras || []).map((l) => ({
        slot: 'primary_style',
        filename: l.name,
        weight: l.strength ?? null,
        trigger_words: [],
        note: '',
      })),
      positive_anchors: detail.positive ? [detail.positive.slice(0, 300)] : [],
      negative_guards: detail.negative ? [detail.negative.slice(0, 200)] : [],
      best_for: [],
      avoid_for: [],
      sample_images: [detail.path],
      source: 'local_test',
      notes: detail.note || `由图库从 ${detail.name} 一键导出`,
    };

    const content = `# 自动导出自 ComfyUI 图库 v2\n${YAML.stringify(recipe)}`;
    await fsp.writeFile(targetPath, content, 'utf8');
    return { ok: true, id: slug, path: targetPath };
  }
}
