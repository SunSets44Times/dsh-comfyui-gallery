import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { spawn } from 'node:child_process';
import { APP_ROOT, httpError } from './config.mjs';

const FLORENCE_MODEL = 'MiaoshouAI/Florence-2-large-PromptGen-v2.0';
const FLORENCE_TASKS = [
  { id: 'prompt_gen_mixed_caption', label: '混合描述（推荐，适合 Krea2/MOSS）' },
  { id: 'more_detailed_caption', label: '详细英文长描述' },
  { id: 'prompt_gen_tags', label: 'Danbooru 风格标签' },
  { id: 'detailed_caption', label: '简短描述' },
];

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export class DualInterrogator {
  constructor(config, db) {
    this.config = config;
    this.db = db;
    this.script = path.join(APP_ROOT, 'scripts', 'interrogate.py');
    this.busy = false;
  }

  async listWd14Models() {
    const dirs = [
      this.config.wd14ModelDir,
      this.config.comfyRoot ? path.join(this.config.comfyRoot, 'custom_nodes', 'ComfyUI-WD14-Tagger', 'models') : '',
    ].filter((d) => typeof d === 'string' && d && fs.existsSync(d));
    const models = [];
    for (const dir of [...new Set(dirs)]) {
      for (const name of fs.readdirSync(dir)) {
        if (!name.toLowerCase().endsWith('.onnx')) continue;
        const model = path.join(dir, name);
        const csv = path.join(dir, name.toLowerCase() === 'model.onnx' ? 'selected_tags.csv' : name.replace(/\.onnx$/i, '.csv'));
        if (!fs.existsSync(csv)) continue;
        models.push({
          id: createHash('sha1').update(model).digest('hex').slice(0, 12),
          name: name.replace(/\.onnx$/i, ''),
          model,
          labels: csv,
        });
      }
    }
    return models;
  }

  async checkFlorence() {
    try {
      const ctrl = new AbortController();
      const t = setTimeout(() => ctrl.abort(), 3000);
      const res = await fetch(`${this.config.comfyBaseUrl}/object_info/Florence2Run`, { signal: ctrl.signal });
      clearTimeout(t);
      if (!res.ok) return { ready: false, reason: 'ComfyUI 未就绪' };
      const json = await res.json();
      if (!json || !Object.keys(json).length) return { ready: false, reason: '缺少 ComfyUI-Florence2 节点' };
      return { ready: true, tasks: FLORENCE_TASKS };
    } catch {
      return { ready: false, reason: `未检测到运行中的 ComfyUI (${this.config.comfyBaseUrl})` };
    }
  }

  async tools() {
    const wdModels = await this.listWd14Models();
    const fl = await this.checkFlorence();
    return {
      wd14: {
        ready: wdModels.length > 0,
        models: wdModels.map(({ id, name }) => ({ id, name })),
        reason: wdModels.length ? '' : '未找到本地 WD14 ONNX 模型',
      },
      florence2: fl,
    };
  }

  async runWd14(assetId, opts = {}) {
    const file = this.db.resolveAssetFile(assetId);
    const models = await this.listWd14Models();
    const chosen = (opts.model && models.find((m) => m.id === opts.model)) || models[0];
    if (!chosen) throw httpError(400, '未找到本地 WD14 ONNX 模型');

    const result = await new Promise((resolve, reject) => {
      const child = spawn(this.config.python, ['-X', 'utf8', this.script], {
        windowsHide: true,
        stdio: ['pipe', 'pipe', 'pipe'],
        env: { ...process.env, HF_HUB_OFFLINE: '1', OMP_NUM_THREADS: '2' },
      });
      let stdout = '';
      let stderr = '';
      const timer = setTimeout(() => { child.kill(); reject(new Error('WD14 反推超时')); }, 120000);
      child.stdout.setEncoding('utf8');
      child.stderr.setEncoding('utf8');
      child.stdout.on('data', (c) => { stdout += c; });
      child.stderr.on('data', (c) => { stderr = (stderr + c).slice(-1500); });
      child.on('error', (err) => { clearTimeout(timer); reject(err); });
      child.on('close', (code) => {
        clearTimeout(timer);
        try {
          const parsed = JSON.parse(stdout);
          if (code !== 0 || parsed.error) reject(new Error(parsed.error || stderr || `退出码 ${code}`));
          else resolve(parsed);
        } catch {
          reject(new Error(stderr || `WD14 输出解析失败 (code ${code})`));
        }
      });
      child.stdin.end(
        JSON.stringify({
          image: file.real,
          model: chosen.model,
          labels: chosen.labels,
          options: {
            threshold: Number(opts.threshold) || 0.35,
            characterThreshold: Number(opts.characterThreshold) || 0.85,
            excludeTags: String(opts.excludeTags || ''),
            replaceUnderscore: opts.replaceUnderscore !== false,
            escapeBrackets: opts.escapeBrackets !== false,
          },
        }),
      );
    });

    this.db.db.prepare('UPDATE assets SET wd14_text = ? WHERE id = ?').run(result.text || '', assetId);
    this.db.syncFtsRow(assetId);
    return { engine: 'wd14', model: chosen.name, ...result };
  }

  async runFlorence2(assetId, opts = {}) {
    const fl = await this.checkFlorence();
    if (!fl.ready) throw httpError(503, fl.reason);
    const file = this.db.resolveAssetFile(assetId);
    const buf = await fsp.readFile(file.real);
    const task = FLORENCE_TASKS.some((t) => t.id === opts.task) ? opts.task : FLORENCE_TASKS[0].id;
    const started = Date.now();

    const form = new FormData();
    const uploadName = `gallery-${createHash('sha1').update(buf).digest('hex').slice(0, 14)}${path.extname(file.real) || '.png'}`;
    form.append('image', new Blob([buf], { type: 'image/png' }), uploadName);
    form.append('overwrite', 'true');
    const upRes = await fetch(`${this.config.comfyBaseUrl}/upload/image`, { method: 'POST', body: form });
    if (!upRes.ok) throw httpError(502, '上传图片到 ComfyUI 失败');
    const upJson = await upRes.json();
    const imageName = upJson.subfolder ? `${upJson.subfolder}/${upJson.name}` : upJson.name || uploadName;

    const graph = {
      1: { class_type: 'LoadImage', inputs: { image: imageName } },
      2: { class_type: 'DownloadAndLoadFlorence2Model', inputs: { model: FLORENCE_MODEL, precision: 'fp16', convert_to_safetensors: false } },
      3: {
        class_type: 'Florence2Run',
        inputs: {
          image: ['1', 0],
          florence2_model: ['2', 0],
          text_input: '',
          task,
          fill_mask: true,
          keep_model_loaded: true,
          max_new_tokens: 512,
          num_beams: 3,
          do_sample: true,
          output_mask_select: '',
          seed: 1,
        },
      },
      4: { class_type: 'ShowText|pysssss', inputs: { text: ['3', 2] } },
    };

    const qRes = await fetch(`${this.config.comfyBaseUrl}/prompt`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ prompt: graph, client_id: 'gallery2-florence' }),
    });
    const qJson = await qRes.json();
    if (!qRes.ok || !qJson.prompt_id) throw httpError(502, '提交 Florence-2 任务失败');

    const deadline = Date.now() + 120000;
    let caption = '';
    while (Date.now() < deadline) {
      await sleep(700);
      const hRes = await fetch(`${this.config.comfyBaseUrl}/history/${qJson.prompt_id}`);
      if (!hRes.ok) continue;
      const hJson = await hRes.json();
      const entry = hJson?.[qJson.prompt_id];
      if (!entry) continue;
      if (entry.status?.status_str === 'error') throw httpError(500, 'Florence-2 在 ComfyUI 中执行失败');
      for (const val of Object.values(entry.outputs || {})) {
        if (Array.isArray(val?.text)) {
          const joined = val.text.filter((x) => typeof x === 'string').join('\n').trim();
          if (joined) { caption = joined; break; }
        } else if (typeof val?.text === 'string' && val.text.trim()) {
          caption = val.text.trim();
          break;
        }
      }
      if (caption || entry.status?.completed) break;
    }

    this.db.db.prepare('UPDATE assets SET florence_text = ? WHERE id = ?').run(caption, assetId);
    this.db.syncFtsRow(assetId);
    return {
      engine: 'florence2',
      model: FLORENCE_MODEL,
      task,
      text: caption,
      elapsedSec: Math.round((Date.now() - started) / 100) / 10,
      provider: 'ComfyUI GPU',
    };
  }
}
