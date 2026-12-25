#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';
import { APP_ROOT, loadConfig } from './config.mjs';
import { GalleryDB } from './db.mjs';
import { GalleryScanner, ThumbnailService } from './scanner.mjs';
import { AssetsKB } from './assets-kb.mjs';
import { WorkflowsKB } from './workflows-kb.mjs';
import { ComfyLiveBridge } from './comfy-live.mjs';
import { DualInterrogator } from './interrogate.mjs';
import { GalleryAnalytics } from './analytics.mjs';
import { createGalleryHttpServer } from './http-server.mjs';

// Keep stdout strictly clean for MCP JSON-RPC
console.log = (...args) => console.error(...args);
console.info = (...args) => console.error(...args);
console.debug = (...args) => console.error(...args);

const APP_URI = 'ui://comfyui-gallery/app.html';
const APP_HTML_PATH = path.join(APP_ROOT, 'web', 'dist', 'app.html');

const config = loadConfig();
const db = new GalleryDB(config);
const thumbs = new ThumbnailService(config, db);
const kb = new AssetsKB(config, db);
const workflows = new WorkflowsKB(config, db);
const scanner = new GalleryScanner(config, db);
const comfyLive = new ComfyLiveBridge(config, db, scanner);
const interrogator = new DualInterrogator(config, db);
const analytics = new GalleryAnalytics(config, db, kb);
const httpSrv = createGalleryHttpServer({ config, db, scanner, thumbs, kb, workflows, comfyLive, interrogator, analytics });

const LOCAL_ORIGIN = await httpSrv.listen(config.standalonePort);
console.error(`[comfyui-gallery-v2] HTTP + Standalone Web listening on ${LOCAL_ORIGIN}`);

comfyLive.start();
scanner.scan().catch((err) => console.error('[comfyui-gallery-v2] initial scan:', err.message));

function getAppHtml() {
  const raw = fs.readFileSync(APP_HTML_PATH, 'utf8');
  return raw
    .replaceAll('__INJECTED_GALLERY_ORIGIN__', LOCAL_ORIGIN)
    .replaceAll('__INJECTED_STANDALONE_URL__', LOCAL_ORIGIN);
}

const TOOLS = [
  {
    name: 'open_gallery',
    title: 'ComfyUI 图库',
    description:
      '打开交互式 ComfyUI 图库（SQLite FTS5 极速检索、等高瀑布流、全键盘缩放灯箱、安全回收站、A/B 卷帘与词级 Diff 对比、本机 LoRA 知识库与模型台账、支持把图片/对比差异直接附带到对话）。',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    _meta: {
      ui: { resourceUri: APP_URI },
      'com.google.antigravity/ui': {
        entrypoints: [
          { type: 'aux_pane', title: 'ComfyUI 图库', hideFloatingComposer: true },
          { type: 'global', title: 'ComfyUI 图库' },
        ],
      },
    },
  },
  {
    name: 'gallery_search',
    title: '搜索 ComfyUI 图库',
    description:
      '按关键词/高级语法（如 model:krea2 lora:xxx -watermark ratio:portrait rating:>=4）、收藏、审核状态或目录检索本地 ComfyUI 图库。',
    inputSchema: {
      type: 'object',
      properties: {
        query: { type: 'string', description: '搜索关键词或结构化语法（支持 model:/lora:/tag:/ratio:/status:/rating:/-排除）' },
        favorite: { type: 'boolean', description: '仅看已收藏图片' },
        reviewStatus: { type: 'string', description: '按审核状态筛选：approved / review / rejected' },
        dir: { type: 'string', description: '按目录筛选' },
        limit: { type: 'integer', description: '返回条数上限（默认 20，最大 100）' },
      },
    },
  },
  {
    name: 'gallery_get_image',
    title: '查看图库图片详情',
    description: '读取指定图片的完整元数据（文件路径、正/负向提示词、模型、LoRA 及权重、采样参数、标签、评分、审核状态）。',
    inputSchema: {
      type: 'object',
      properties: { id: { type: 'string', description: '图片 ID（由 gallery_search 返回）' } },
      required: ['id'],
    },
  },
  {
    name: 'gallery_list_loras',
    title: '查询本地 LoRA 库与 KB 档案',
    description: '检索本地 LoRA 库并融合 kb/profiles 知识库档案（六大槽位、审核状态、触发词、推荐权重、本机实测出图数）。',
    inputSchema: {
      type: 'object',
      properties: {
        query: { type: 'string', description: '搜索关键词（名称、触发词、标签、视觉特征）' },
        base: { type: 'string', description: '按底模体系筛选（Krea2 / Anima / Illustrious / Pony / MOSS 等）' },
        slot: { type: 'string', description: '按六大槽位筛选（primary_style / lighting_grade / subject / utility 等）' },
        status: { type: 'string', description: '按 KB 状态筛选（curated / candidate / draft_vlm / untested）' },
        limit: { type: 'integer', description: '返回条数上限（默认 30，最大 100）' },
      },
    },
  },
  {
    name: 'gallery_get_lora',
    title: '查看 LoRA 知识卡片与实测样图',
    description: '获取指定 LoRA 的完整知识卡片（KB 档案、实测权重区间、优缺点、冲突提示、预览图路径及本机图库实测样图）。',
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'string', description: 'LoRA ID 或相对路径' },
        query: { type: 'string', description: '按名称模糊匹配' },
        maxSamples: { type: 'integer', description: '返回实测图库样图数量（默认 5，最大 12）' },
      },
    },
  },
  {
    name: 'gallery_list_models',
    title: '查询本地大模型台账',
    description: '检索本地模型台账（inventory.json）并附带每个模型在本机图库的实际出图次数。',
    inputSchema: {
      type: 'object',
      properties: {
        query: { type: 'string', description: '搜索关键词' },
        category: { type: 'string', description: '默认 main（checkpoints+diffusion_models+unet），可传 all 或具体类别' },
        arch: { type: 'string', description: '底模架构筛选' },
        limit: { type: 'integer', description: '返回条数上限（默认 30，最大 100）' },
      },
    },
  },
];

function send(msg) {
  process.stdout.write(`${JSON.stringify(msg)}\n`);
}
const sendResult = (id, result) => send({ jsonrpc: '2.0', id, result });
const sendError = (id, code, message) => send({ jsonrpc: '2.0', id, error: { code, message } });

async function handleToolCall(name, args = {}) {
  if (name === 'open_gallery') {
    const facets = db.getFacets();
    return {
      content: [
        {
          type: 'text',
          text: `ComfyUI 图库 v2 已打开（SQLite FTS5 已索引 ${facets.total} 张图片，独立浏览器地址：${LOCAL_ORIGIN}）。`,
        },
      ],
      structuredContent: { origin: LOCAL_ORIGIN, total: facets.total },
      isError: false,
    };
  }
  if (name === 'gallery_search') {
    const res = db.listAssets({
      q: args.query || '',
      favorite: args.favorite ? '1' : '',
      reviewStatus: args.reviewStatus || '',
      dir: args.dir || '',
      limit: Math.min(100, Math.max(1, Number(args.limit) || 20)),
    });
    return {
      content: [{ type: 'text', text: JSON.stringify({ total: res.total, items: res.items }, null, 2) }],
      isError: false,
    };
  }
  if (name === 'gallery_get_image') {
    if (!args.id) throw new Error('缺少必需参数 id');
    return {
      content: [{ type: 'text', text: JSON.stringify(db.getAssetDetail(args.id), null, 2) }],
      isError: false,
    };
  }
  if (name === 'gallery_list_loras') {
    const res = kb.listLoras({
      q: args.query || '',
      base: args.base || '',
      slot: args.slot || '',
      status: args.status || '',
      limit: Math.min(100, Math.max(1, Number(args.limit) || 30)),
    });
    return {
      content: [{ type: 'text', text: JSON.stringify(res, null, 2) }],
      isError: false,
    };
  }
  if (name === 'gallery_get_lora') {
    const target = args.id || args.query;
    if (!target) throw new Error('请提供 id 或 query 参数');
    const card = kb.getLoraDetail(target, Number(args.maxSamples) || 5);
    return {
      content: [{ type: 'text', text: JSON.stringify(card, null, 2) }],
      isError: false,
    };
  }
  if (name === 'gallery_list_models') {
    const res = kb.listModels({
      q: args.query || '',
      category: args.category || 'main',
      arch: args.arch || '',
      limit: Math.min(100, Math.max(1, Number(args.limit) || 30)),
    });
    return {
      content: [{ type: 'text', text: JSON.stringify(res, null, 2) }],
      isError: false,
    };
  }
  throw new Error(`Unknown tool: ${name}`);
}

async function handleRequest(req) {
  const { id, method, params } = req;
  const isNotification = id === undefined || id === null;

  if (method === 'initialize') {
    return sendResult(id, {
      protocolVersion: params?.protocolVersion || '2024-11-05',
      capabilities: { tools: { listChanged: false }, resources: { listChanged: false, subscribe: false } },
      serverInfo: { name: 'comfyui-gallery', version: '2.0.0' },
      instructions:
        'ComfyUI Gallery v2 (SQLite FTS5 + KB Integrated). Use gallery_search, gallery_get_image, gallery_list_loras, gallery_get_lora, gallery_list_models, and open_gallery.',
    });
  }
  if (method === 'notifications/initialized' || method === 'notifications/cancelled') return;
  if (method === 'ping') { if (!isNotification) sendResult(id, {}); return; }
  if (method === 'tools/list') return sendResult(id, { tools: TOOLS });
  if (method === 'resources/list') {
    return sendResult(id, {
      resources: [
        {
          uri: APP_URI,
          name: 'ComfyUI Gallery v2',
          description: 'Interactive ComfyUI Gallery & Review Studio',
          mimeType: 'text/html;profile=mcp-app',
          _meta: {
            ui: {
              prefersBorder: false,
              csp: { connectDomains: [LOCAL_ORIGIN], resourceDomains: [LOCAL_ORIGIN] },
            },
          },
        },
      ],
    });
  }
  if (method === 'resources/read') {
    if (params?.uri !== APP_URI) return sendError(id, -32602, `Unknown resource: ${params?.uri}`);
    return sendResult(id, {
      contents: [
        {
          uri: APP_URI,
          mimeType: 'text/html;profile=mcp-app',
          text: getAppHtml(),
          _meta: {
            ui: {
              prefersBorder: false,
              csp: { connectDomains: [LOCAL_ORIGIN], resourceDomains: [LOCAL_ORIGIN] },
            },
          },
        },
      ],
    });
  }
  if (method === 'tools/call') {
    try {
      const result = await handleToolCall(params?.name, params?.arguments ?? {});
      return sendResult(id, result);
    } catch (err) {
      return sendResult(id, {
        content: [{ type: 'text', text: err instanceof Error ? err.message : String(err) }],
        isError: true,
      });
    }
  }
  if (!isNotification) sendError(id, -32601, `Method not found: ${method}`);
}

const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
let inFlight = 0;
let closed = false;

rl.on('line', (line) => {
  const trimmed = line.trim();
  if (!trimmed) return;
  let req;
  try { req = JSON.parse(trimmed); } catch (err) { sendError(null, -32700, err.message); return; }
  inFlight++;
  handleRequest(req)
    .catch((err) => { if (req?.id !== undefined) sendError(req.id, -32603, err.message); })
    .finally(() => {
      inFlight--;
      if (closed && inFlight === 0) shutdown();
    });
});

function shutdown() {
  httpSrv.server.close();
  comfyLive.close();
  analytics.close();
  scanner.close();
  thumbs.close();
  db.close();
  process.exit(0);
}

process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
rl.on('close', () => {
  closed = true;
  if (inFlight === 0) shutdown();
});
