import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { safeJson, uiSignature, workflowTitle, excerpt } from './metadata.mjs';
import { httpError } from './config.mjs';

const NODE_CATALOG = [
  { match: /^CheckpointLoader(Simple)?$|^unCLIPCheckpointLoader$|^ImageOnlyCheckpointLoader$/, label: '底模加载', stage: 0, category: '加载', role: '加载 Checkpoint 模型', widgets: ['ckpt_name'] },
  { match: /^(UNETLoader|UnetLoaderGGUF|DiffusionModelLoader)/i, label: '扩散模型', stage: 0, category: '加载', role: '加载扩散 UNet 模型', widgets: ['unet_name'] },
  { match: /^VAELoader$/, label: 'VAE 加载', stage: 0, category: '加载', role: '加载 VAE 编解码器', widgets: ['vae_name'] },
  { match: /^(CLIPLoader|DualCLIPLoader|TripleCLIPLoader)/, label: '文本编码器', stage: 0, category: '加载', role: '加载 CLIP / T5 文本编码器', widgets: ['clip_name', 'clip_name1', 'clip_name2'] },
  { match: /^ControlNetLoader$|^UpscaleModelLoader$|^CLIPVisionLoader$|^StyleModelLoader$/, label: '辅助模型', stage: 0, category: '加载', role: '加载 ControlNet / 超分 / 视觉模型', widgets: ['model_name'] },
  { match: /Lora/i, label: 'LoRA 加载', stage: 1, category: 'LoRA', role: '叠加风格/角色/功能 LoRA', widgets: ['lora_name', 'strength_model', 'strength_clip'], lora: true },
  { match: /TextEncode|Text.*Encoder|Prompt/i, label: '提示词编码', stage: 2, category: '条件', role: '将正/负提示词编码为条件', widgets: ['text'] },
  { match: /^Conditioning|^ControlNetApply|^FluxGuidance/, label: '条件控制', stage: 2, category: '条件', role: '组合条件或施加引导约束', widgets: ['strength'] },
  { match: /^Empty.*Latent|Latent.*Empty/, label: '画布潜空间', stage: 2, category: '潜空间', role: '设定出图宽高与批次', widgets: ['width', 'height', 'batch_size'] },
  { match: /^LoadImage/, label: '输入图片', stage: 2, category: '图像', role: '读取参考图或图生图源图', widgets: ['image'] },
  { match: /^KSampler|^SamplerCustom|^RandomNoise$|^CFGGuider$|Scheduler$/, label: '采样器', stage: 3, category: '采样', role: '核心去噪采样与调度', widgets: ['seed', 'control', 'steps', 'cfg', 'sampler_name', 'scheduler', 'denoise'] },
  { match: /^VAEDecode$|^VAEEncode$|^LatentUpscale/, label: '潜空间编解码', stage: 3, category: '潜空间', role: '潜空间与像素图像互转/放大', widgets: [] },
  { match: /^ImageUpscale|^ImageScale|^FaceDetailer|^Detailer/i, label: '精修/超分', stage: 4, category: '后处理', role: '细节修复或模型放大', widgets: [] },
  { match: /^SaveImage$|^PreviewImage$|^SaveAnimated|^VHS_VideoCombine/i, label: '输出保存', stage: 4, category: '输出', role: '写入本地输出文件或预览', widgets: ['filename_prefix'] },
];

const IGNORE_NODE = /^(Note|MarkdownNote|Reroute|PrimitiveNode)$/;

function classifyNode(type) {
  return NODE_CATALOG.find((c) => c.match.test(type)) || {
    label: type,
    stage: 2,
    category: '扩展节点',
    role: '自定义或第三方处理节点',
    widgets: [],
  };
}

function prettyVal(v) {
  if (v === null || v === undefined) return '';
  if (typeof v === 'object') return Array.isArray(v) ? `[${v.length}项]` : '{…}';
  const s = String(v);
  return s.length > 90 ? `${s.slice(0, 90)}…` : s;
}

export function buildMiniDag(workflow) {
  const rawNodes = Array.isArray(workflow?.nodes) ? workflow.nodes.filter((n) => n && typeof n === 'object') : [];
  const rawLinks = Array.isArray(workflow?.links) ? workflow.links : [];
  const subgraphs = new Map((workflow?.definitions?.subgraphs || []).filter((s) => s?.id).map((s) => [String(s.id), s]));

  const nodes = [];
  const nodeIdSet = new Set();
  const models = { checkpoint: [], unet: [], clip: [], vae: [], other: [] };
  const loras = [];

  for (const n of rawNodes) {
    const type = String(n.type || '');
    if (IGNORE_NODE.test(type)) continue;
    const sub = subgraphs.get(type);
    const meta = sub
      ? { label: sub.name || n.title || '子图模块', stage: 2, category: '子图', role: '封装的子图管线', widgets: [] }
      : classifyNode(type);
    const vals = Array.isArray(n.widgets_values)
      ? n.widgets_values
      : n.widgets_values && typeof n.widgets_values === 'object'
        ? Object.values(n.widgets_values)
        : [];
    const params = [];
    vals.forEach((v, idx) => {
      if (v === undefined || v === null || v === '' || typeof v === 'object') return;
      const key = meta.widgets?.[idx] || `p${idx}`;
      if (params.length < 5) params.push([key, prettyVal(v)]);
      if (typeof v === 'string') {
        if (meta.lora && idx === 0) {
          loras.push({
            name: v,
            strengthModel: typeof vals[1] === 'number' ? vals[1] : undefined,
            strengthClip: typeof vals[2] === 'number' ? vals[2] : undefined,
          });
        } else if (/\.safetensors$|\.ckpt$|\.gguf$|\.pt$/i.test(v)) {
          if (/ckpt/i.test(key) || /Checkpoint/i.test(type)) {
            if (!models.checkpoint.includes(v)) models.checkpoint.push(v);
          } else if (/unet|diffusion/i.test(type)) {
            if (!models.unet.includes(v)) models.unet.push(v);
          } else if (/clip/i.test(type)) {
            if (!models.clip.includes(v)) models.clip.push(v);
          } else if (/vae/i.test(type)) {
            if (!models.vae.includes(v)) models.vae.push(v);
          } else if (!models.other.includes(v)) {
            models.other.push(v);
          }
        }
      }
    });

    const id = String(n.id);
    nodeIdSet.add(id);
    nodes.push({
      id,
      type,
      title: typeof n.title === 'string' && n.title ? n.title : meta.label,
      label: meta.label,
      stage: meta.stage,
      category: meta.category,
      role: meta.role,
      params,
      muted: n.mode === 2 || n.mode === 4,
    });
  }

  const edges = [];
  const edgeSeen = new Set();
  for (const link of rawLinks) {
    const from = String(Array.isArray(link) ? link[1] : link?.origin_id ?? '');
    const to = String(Array.isArray(link) ? link[3] : link?.target_id ?? '');
    const slotType = String(Array.isArray(link) ? link[5] ?? '' : link?.type ?? '');
    if (!nodeIdSet.has(from) || !nodeIdSet.has(to) || from === to) continue;
    const key = `${from}->${to}`;
    if (edgeSeen.has(key)) continue;
    edgeSeen.add(key);
    edges.push({ from, to, type: slotType });
  }

  return { nodes, edges, models, loras };
}

export class WorkflowsKB {
  constructor(config, db) {
    this.config = config;
    this.db = db;
    this.roots = config.comfyRoot
      ? [path.join(config.comfyRoot, 'user', 'default', 'workflows')].filter((p) => {
          try { return fs.statSync(p).isDirectory(); } catch { return false; }
        })
      : [];
    this.files = [];
    this.scannedAt = 0;
    this.smokeCache = { mtimeMs: -1, map: new Map() };
  }

  loadSmokeHealth() {
    if (!this.config.kbRoot) return new Map();
    const file = path.join(this.config.kbRoot, 'benchmarks', 'workflow_smoke_results.jsonl');
    if (!fs.existsSync(file)) return new Map();
    const stat = fs.statSync(file);
    if (this.smokeCache.mtimeMs === stat.mtimeMs) return this.smokeCache.map;
    const map = new Map();
    const lines = fs.readFileSync(file, 'utf8').split(/\r?\n/).filter(Boolean);
    for (const line of lines) {
      try {
        const row = JSON.parse(line);
        const rel = String(row.rel_path || '').replace(/\\/g, '/').toLowerCase();
        if (!rel) continue;
        // Prefer non-skipped status or latest run
        const prev = map.get(rel);
        if (!prev || (prev.status === 'skipped' && row.status !== 'skipped') || row.ran_at >= prev.ran_at) {
          map.set(rel, {
            status: row.status === 'ok' || row.status === 'passed' ? 'ok' : row.status === 'error' ? 'error' : row.status === 'skipped' ? 'skipped' : 'unknown',
            baseModel: row.base_model || '',
            elapsedSec: row.elapsed_sec ?? null,
            errorKind: row.error_kind || '',
            errorMessage: row.error_message || '',
            ranAt: row.ran_at || '',
          });
        }
      } catch { /* skip */ }
    }
    this.smokeCache = { mtimeMs: stat.mtimeMs, map };
    return map;
  }

  async scan(force = false) {
    if (!force && this.scannedAt && Date.now() - this.scannedAt < 30000) return this.files;
    const found = [];
    const walk = async (dir, root, depth) => {
      let children;
      try { children = await fsp.readdir(dir, { withFileTypes: true }); } catch { return; }
      for (const c of children) {
        const full = path.join(dir, c.name);
        if (c.isDirectory()) {
          if (depth < 5 && !c.isSymbolicLink() && !c.name.startsWith('.')) await walk(full, root, depth + 1);
          continue;
        }
        if (!c.isFile() || !c.name.toLowerCase().endsWith('.json') || c.name.startsWith('.')) continue;
        try {
          const stat = await fsp.stat(full);
          if (stat.size > 8 * 1024 * 1024) continue;
          const wf = safeJson(await fsp.readFile(full, 'utf8'));
          const uSig = uiSignature(wf);
          if (!uSig) continue;
          const dag = buildMiniDag(wf);
          const rel = path.relative(root, full).replace(/\\/g, '/');
          found.push({
            id: `wf_${Buffer.from(full, 'utf8').toString('base64url')}`,
            path: full,
            rel,
            name: rel.replace(/\.json$/i, ''),
            folder: rel.includes('/') ? rel.split('/')[0] : '根目录',
            title: workflowTitle(wf),
            mtime: stat.mtimeMs,
            size: stat.size,
            uiSig: uSig,
            nodeCount: dag.nodes.length,
            loraCount: dag.loras.length,
            checkpoint: dag.models.checkpoint[0] || dag.models.unet[0] || '',
          });
        } catch { /* ignore invalid json */ }
      }
    };
    for (const root of this.roots) await walk(root, root, 0);
    this.files = found;
    this.scannedAt = Date.now();
    return found;
  }

  async list(params = {}) {
    const files = await this.scan(params.force === '1');
    const smoke = this.loadSmokeHealth();

    // Count images by ui_sig from SQLite
    const imgStats = new Map();
    const rows = this.db.db
      .prepare(`
        SELECT ui_sig, COUNT(*) AS cnt, MAX(mtime) AS last_mtime,
               (SELECT a2.id FROM assets a2 WHERE a2.ui_sig = assets.ui_sig AND a2.deleted_at IS NULL ORDER BY a2.mtime DESC LIMIT 1) AS example_id
        FROM assets
        WHERE deleted_at IS NULL AND ui_sig != ''
        GROUP BY ui_sig
      `)
      .all();
    for (const r of rows) imgStats.set(r.ui_sig, { count: Number(r.cnt), exampleId: r.example_id, lastMtime: r.last_mtime });

    const q = String(params.q || '').trim().toLowerCase();
    const folder = String(params.folder || '');
    const healthFilter = String(params.health || '');
    const sort = String(params.sort || 'count');

    const enriched = files.map((f) => {
      const st = imgStats.get(f.uiSig) || { count: 0, exampleId: null, lastMtime: null };
      const h = smoke.get(f.rel.toLowerCase()) || { status: 'untested', baseModel: '', elapsedSec: null, errorKind: '', errorMessage: '' };
      return {
        ...f,
        imageCount: st.count,
        exampleId: st.exampleId,
        lastImageMtime: st.lastMtime,
        health: h.status,
        healthInfo: h,
      };
    });

    const folders = [...new Set(enriched.map((x) => x.folder))].sort();
    let filtered = enriched.filter((item) => {
      if (folder && item.folder !== folder) return false;
      if (healthFilter && item.health !== healthFilter) return false;
      if (q && !`${item.name}\n${item.title}\n${item.checkpoint}\n${item.healthInfo.baseModel}`.toLowerCase().includes(q)) return false;
      return true;
    });

    if (sort === 'date') filtered.sort((a, b) => (b.lastImageMtime || b.mtime) - (a.lastImageMtime || a.mtime));
    else if (sort === 'name') filtered.sort((a, b) => a.name.localeCompare(b.name));
    else filtered.sort((a, b) => b.imageCount - a.imageCount || b.mtime - a.mtime);

    return {
      total: filtered.length,
      totalAll: enriched.length,
      folders,
      healthCounts: {
        ok: enriched.filter((x) => x.health === 'ok').length,
        error: enriched.filter((x) => x.health === 'error').length,
        untested: enriched.filter((x) => x.health === 'untested' || x.health === 'skipped').length,
      },
      items: filtered,
    };
  }

  async detail(id) {
    const files = await this.scan();
    const file = files.find((f) => f.id === id);
    if (!file) throw httpError(404, '工作流文件不存在');
    const rawText = await fsp.readFile(file.path, 'utf8');
    const wf = safeJson(rawText);
    const dag = buildMiniDag(wf);
    const smoke = this.loadSmokeHealth().get(file.rel.toLowerCase()) || { status: 'untested' };
    const totalImgRow = this.db.db
      .prepare('SELECT COUNT(*) AS cnt FROM assets WHERE deleted_at IS NULL AND ui_sig = ?')
      .get(file.uiSig);
    const images = this.db.db
      .prepare('SELECT id, filename, mtime, width, height, positive FROM assets WHERE deleted_at IS NULL AND ui_sig = ? ORDER BY mtime DESC LIMIT 60')
      .all(file.uiSig)
      .map((r) => ({ id: r.id, name: r.filename, mtime: r.mtime, w: r.width, h: r.height, excerpt: excerpt(r.positive, 100) }));

    return {
      ...file,
      imageCount: Number(totalImgRow?.cnt || 0),
      health: smoke.status,
      healthInfo: smoke,
      dag,
      images,
      rawText,
    };
  }
}
