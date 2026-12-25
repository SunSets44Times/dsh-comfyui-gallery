import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { createHash } from 'node:crypto';
import { isWithin } from './config.mjs';

const PNG_SIG = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
const MAX_CHUNK = 16 * 1024 * 1024;
const MAX_SCAN = 64 * 1024 * 1024;

function decodeChunk(type, data, out) {
  if (data.length < 3) return;
  const zero = data.indexOf(0);
  if (zero <= 0) return;
  const keyword = data.toString('latin1', 0, zero);
  const rest = data.subarray(zero + 1);
  try {
    if (type === 'tEXt') {
      out[keyword] = rest.toString('utf8');
      return;
    }
    if (type === 'zTXt') {
      if (rest[0] !== 0) return;
      out[keyword] = zlib.inflateSync(rest.subarray(1), { maxOutputLength: MAX_CHUNK }).toString('utf8');
      return;
    }
    if (type === 'iTXt') {
      if (rest.length < 3 || rest[0] > 1 || rest[1] !== 0) return;
      const compressed = rest[0] === 1;
      const langEnd = rest.indexOf(0, 2);
      if (langEnd < 0) return;
      const transEnd = rest.indexOf(0, langEnd + 1);
      if (transEnd < 0) return;
      const body = rest.subarray(transEnd + 1);
      out[keyword] = compressed
        ? zlib.inflateSync(body, { maxOutputLength: MAX_CHUNK }).toString('utf8')
        : body.toString('utf8');
    }
  } catch {
    /* ignore malformed chunk */
  }
}

export function readPngInfo(filePath) {
  let fd;
  try {
    fd = fs.openSync(filePath, 'r');
    const sig = Buffer.alloc(8);
    if (fs.readSync(fd, sig, 0, 8, 0) < 8 || !sig.equals(PNG_SIG)) return null;
    const out = Object.create(null);
    let width;
    let height;
    let offset = 8;
    const header = Buffer.alloc(8);
    while (offset < MAX_SCAN) {
      if (fs.readSync(fd, header, 0, 8, offset) < 8) break;
      const length = header.readUInt32BE(0);
      const type = header.toString('latin1', 4, 8);
      if (type === 'IDAT' || type === 'IEND') break;
      if (type === 'IHDR' && length === 13) {
        const data = Buffer.alloc(13);
        if (fs.readSync(fd, data, 0, 13, offset + 8) === 13) {
          width = data.readUInt32BE(0);
          height = data.readUInt32BE(4);
        }
      }
      if ((type === 'tEXt' || type === 'iTXt' || type === 'zTXt') && length > 0 && length <= MAX_CHUNK) {
        const data = Buffer.alloc(length);
        if (fs.readSync(fd, data, 0, length, offset + 8) === length) {
          decodeChunk(type, data, out);
        }
      }
      offset += 12 + length;
      if (length > MAX_CHUNK) break;
    }
    return { text: out, width, height };
  } catch {
    return null;
  } finally {
    if (fd !== undefined) {
      try { fs.closeSync(fd); } catch { /* ignore */ }
    }
  }
}

export function readOtherDimensions(filePath, ext) {
  let fd;
  try {
    fd = fs.openSync(filePath, 'r');
    const data = Buffer.alloc(256 * 1024);
    const length = fs.readSync(fd, data, 0, data.length, 0);
    if (ext === '.webp' && length >= 30 && data.toString('ascii', 0, 4) === 'RIFF' && data.toString('ascii', 8, 12) === 'WEBP') {
      const type = data.toString('ascii', 12, 16);
      if (type === 'VP8X') return { width: data.readUIntLE(24, 3) + 1, height: data.readUIntLE(27, 3) + 1 };
      if (type === 'VP8 ' && data[23] === 0x9d && data[24] === 1 && data[25] === 0x2a) {
        return { width: data.readUInt16LE(26) & 0x3fff, height: data.readUInt16LE(28) & 0x3fff };
      }
      if (type === 'VP8L' && data[20] === 0x2f) {
        const bits = data.readUInt32LE(21);
        return { width: (bits & 0x3fff) + 1, height: ((bits >>> 14) & 0x3fff) + 1 };
      }
    }
    if (data[0] === 0xff && data[1] === 0xd8) {
      let cursor = 2;
      while (cursor + 9 < length) {
        if (data[cursor++] !== 0xff) break;
        while (data[cursor] === 0xff) cursor++;
        const marker = data[cursor++];
        if (marker === 0xda || marker === 0xd9) break;
        if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) continue;
        const size = data.readUInt16BE(cursor);
        if (size < 2) break;
        if ([0xc0, 0xc1, 0xc2, 0xc3, 0xc5, 0xc6, 0xc7, 0xc9, 0xca, 0xcb, 0xcd, 0xce, 0xcf].includes(marker)) {
          return { height: data.readUInt16BE(cursor + 3), width: data.readUInt16BE(cursor + 5) };
        }
        cursor += size;
      }
    }
  } catch {
    /* ignore */
  } finally {
    if (fd !== undefined) {
      try { fs.closeSync(fd); } catch { /* ignore */ }
    }
  }
  return {};
}

export function safeJson(text) {
  if (typeof text !== 'string' || !text.length) return undefined;
  try {
    const exact = text.replace(/"(?:[^"\\]|\\.)*"|-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?/g, (token) => {
      if (token[0] === '"' || /[.eE]/.test(token)) return token;
      return Number.isSafeInteger(Number(token)) ? token : JSON.stringify(token);
    });
    return JSON.parse(exact);
  } catch {
    return undefined;
  }
}

const SAMPLER = /^(KSampler|KSamplerAdvanced|SamplerCustom|SamplerCustomAdvanced)$/;
const TEXT_NODE = /TextEncode|Text.*Encoder|CLIP.*Encode/i;
const MODEL_INPUT = /^(ckpt_name|checkpoint_name|unet_name|diffusion_model_name|clip_name\d*|vae_name|lora_name|control_net_name|upscale_model_name|style_model_name|model_name|t5xxl|ipadapter.*)$/;
const linkOf = (v) => (Array.isArray(v) && v.length === 2 && Number.isInteger(v[1]) ? String(v[0]) : undefined);
const unique = (arr) => [...new Set(arr.filter(Boolean))];
const baseName = (v) => String(v).split(/[\\/]/).pop() || String(v);
const sha1Short = (v) => createHash('sha1').update(JSON.stringify(v)).digest('hex').slice(0, 16);

function ancestors(graph, startId, seen = new Set()) {
  const stack = [startId];
  while (stack.length && seen.size < 10000) {
    const cur = stack.pop();
    if (!cur || seen.has(cur) || !graph[cur]) continue;
    seen.add(cur);
    for (const val of Object.values(graph[cur].inputs || {})) {
      const target = linkOf(val);
      if (target) stack.push(target);
    }
  }
  return seen;
}

function scalar(graph, val, seen = new Set()) {
  const id = linkOf(val);
  if (id === undefined) return val;
  if (seen.has(id) || seen.size > 32) return undefined;
  seen.add(id);
  const ins = graph[id]?.inputs || {};
  for (const key of ['value', 'text', 'string', 'int', 'float', 'seed', 'noise_seed']) {
    if (ins[key] !== undefined) return scalar(graph, ins[key], seen);
  }
  return undefined;
}

function extractTexts(graph, startId, role = 'positive') {
  const out = [];
  const seen = new Set();
  function walk(id, textSource = false) {
    if (!id || seen.has(id) || seen.size > 1000) return;
    seen.add(id);
    const node = graph[id];
    if (!node || /ConditioningZeroOut/.test(node.class_type || '')) return;
    const ins = node.inputs || {};
    for (const [key, val] of Object.entries(ins)) {
      if (/^(clip|model|vae|image|pixels|samples|latent_image)$/.test(key)) continue;
      const target = linkOf(val);
      let isText = /^(text|text_g|text_l|prompt|positive_prompt|negative_prompt|positive|negative|string|value)$/.test(key);
      if (TEXT_NODE.test(node.class_type || '') && ('negative_prompt' in ins || 'positive_prompt' in ins)) {
        isText =
          role === 'negative'
            ? /^(negative_prompt|negative)$/.test(key)
            : /^(text|text_g|text_l|prompt|positive_prompt|positive)$/.test(key);
      }
      if (target && (!TEXT_NODE.test(node.class_type || '') || isText)) {
        walk(target, isText);
      } else if ((TEXT_NODE.test(node.class_type || '') && isText || (textSource && isText)) && typeof val === 'string') {
        if (val.trim()) out.push(val.trim());
      }
    }
  }
  walk(startId);
  return unique(out).join('\n\n');
}

export function promptSignature(prompt) {
  if (!prompt || typeof prompt !== 'object' || Array.isArray(prompt)) return '';
  const entries = Object.entries(prompt).filter(([, n]) => n && typeof n === 'object' && n.class_type);
  if (!entries.length) return '';
  const key = new Map();
  for (const [id, node] of entries) {
    const models = Object.entries(node.inputs || {})
      .filter(([name, value]) => MODEL_INPUT.test(name) && typeof value === 'string' && value)
      .map(([name, value]) => `${name}=${baseName(value)}`)
      .sort();
    key.set(String(id), `${node.class_type}(${models.join(',')})`);
  }
  const nodes = [...key.values()].sort();
  const edges = [];
  for (const [id, node] of entries) {
    for (const [name, value] of Object.entries(node.inputs || {})) {
      if (!Array.isArray(value) || value.length < 2 || value[1] === undefined) continue;
      const origin = key.get(String(value[0]));
      if (origin) edges.push(`${origin}->${name}->${key.get(String(id))}`);
    }
  }
  edges.sort();
  return sha1Short({ nodes, edges });
}

export function uiSignature(workflow) {
  if (!workflow || typeof workflow !== 'object') return '';
  const nodes = Array.isArray(workflow.nodes) ? workflow.nodes.filter((n) => n && typeof n === 'object') : [];
  if (!nodes.length) return '';
  const typeMap = new Map(nodes.map((n) => [String(n.id), String(n.type || '')]));
  const types = [...typeMap.values()].sort();
  const links = Array.isArray(workflow.links) ? workflow.links : [];
  const edges = [];
  for (const link of links) {
    const row = Array.isArray(link)
      ? { origin: link[1], originSlot: link[2], target: link[3], targetSlot: link[4] }
      : link && typeof link === 'object'
        ? { origin: link.origin_id, originSlot: link.origin_slot, target: link.target_id, targetSlot: link.target_slot }
        : null;
    if (!row) continue;
    const from = typeMap.get(String(row.origin));
    const to = typeMap.get(String(row.target));
    if (from !== undefined && to !== undefined) edges.push(`${from}:${row.originSlot}->${to}:${row.targetSlot}`);
  }
  edges.sort();
  const groups = (Array.isArray(workflow.groups) ? workflow.groups : [])
    .map((g) => String(g?.title || ''))
    .filter(Boolean)
    .sort();
  return sha1Short({ types, edges, groups });
}

export function workflowTitle(workflow) {
  const groups = Array.isArray(workflow?.groups) ? workflow.groups : [];
  for (const g of groups) {
    if (typeof g?.title === 'string' && g.title.trim()) return g.title.trim().slice(0, 80);
  }
  return '';
}

export function readSidecar(filePath, realRoot) {
  for (const candidate of [filePath.replace(/\.[^.]+$/, '.json'), `${filePath}.json`]) {
    try {
      const real = fs.realpathSync(candidate);
      if (realRoot && !isWithin(realRoot, real)) continue;
      if (fs.statSync(real).size > 16 * 1024 * 1024) continue;
      const val = safeJson(fs.readFileSync(real, 'utf8'));
      if (val && typeof val === 'object') return val;
    } catch {
      /* optional */
    }
  }
  return {};
}

export function parseFileMetadata(filePath, realPath, realRoot) {
  const ext = path.extname(filePath).toLowerCase();
  const info = ext === '.png' ? readPngInfo(realPath) || {} : readOtherDimensions(realPath, ext);
  const companion = readSidecar(filePath, realRoot);
  const toRaw = (v) => (typeof v === 'string' ? v : v && typeof v === 'object' ? JSON.stringify(v) : undefined);
  const rawPrompt = info.text?.prompt ?? toRaw(companion.prompt ?? companion.rawPrompt ?? companion.api_prompt);
  const rawWorkflow = info.text?.workflow ?? toRaw(companion.workflow ?? companion.rawWorkflow);

  const promptGraph = safeJson(rawPrompt);
  const workflowGraph = safeJson(rawWorkflow);
  const desc = describeMetadata(promptGraph, workflowGraph, info, path.basename(filePath));

  if (!desc.hasMetadata && (typeof companion.positive === 'string' || typeof companion.negative === 'string')) {
    desc.positive = companion.positive || '';
    desc.negative = companion.negative || '';
    desc.hasMetadata = true;
    if (companion.sampling && typeof companion.sampling === 'object') desc.sampling = companion.sampling;
  }

  const wfSig = promptSignature(promptGraph);
  const uiSig = uiSignature(workflowGraph);
  const wfTitle = workflowTitle(workflowGraph);
  const stackKey =
    desc.positive || wfSig
      ? createHash('sha1').update(`${wfSig}|${(desc.positive || '').trim().toLowerCase()}`).digest('hex').slice(0, 14)
      : '';

  return {
    width: info.width || desc.sizeNote?.width || null,
    height: info.height || desc.sizeNote?.height || null,
    rawPrompt,
    rawWorkflow,
    wfSig,
    uiSig,
    wfTitle,
    stackKey,
    ...desc,
  };
}

export function describeMetadata(prompt, workflow, dims = {}, filename = '') {
  const graph =
    prompt && typeof prompt === 'object' && !Array.isArray(prompt)
      ? Object.fromEntries(Object.entries(prompt).filter(([, n]) => n && typeof n === 'object' && n.class_type))
      : {};
  const entries = Object.entries(graph);
  const groups = Array.isArray(workflow?.groups)
    ? workflow.groups.map((g) => g?.title).filter((t) => typeof t === 'string')
    : [];
  const titleMap = new Map((Array.isArray(workflow?.nodes) ? workflow.nodes : []).map((n) => [String(n.id), n.title]));
  const title = (id, node) => node._meta?.title || titleMap.get(id) || node.class_type;

  const samplers = entries.filter(([, node]) => SAMPLER.test(node.class_type));
  const outputs = entries.filter(([, n]) => /SaveImage|PreviewImage|SaveAnimatedWEBP/i.test(n.class_type));
  const matching = outputs.filter(([, n]) => {
    const prefix = n.inputs?.filename_prefix;
    const base = typeof prefix === 'string' ? prefix.split(/[\\/]/).pop() : '';
    return base && (filename.startsWith(base + '_') || filename.includes('-' + base + '_'));
  });
  const reachable = ancestors(graph, (matching[0] || outputs[outputs.length - 1])?.[0]);
  const primary = [...samplers].reverse().find(([id]) => reachable.has(id)) || samplers[0];
  const scope = primary ? ancestors(graph, primary[0]) : new Set(entries.map(([id]) => id));
  const inputs = primary?.[1].inputs || {};
  const guider = graph[linkOf(inputs.guider)]?.inputs || {};
  const posLink = linkOf(inputs.positive ?? guider.positive ?? guider.conditioning);
  const negLink = linkOf(inputs.negative ?? guider.negative);

  let positive = posLink ? extractTexts(graph, posLink, 'positive') : '';
  let negative = negLink ? extractTexts(graph, negLink, 'negative') : '';
  if (!posLink && !negLink) {
    const textNodes = entries.filter(([id, n]) => scope.has(id) && TEXT_NODE.test(n.class_type));
    const neg = textNodes.filter(([id, n]) => /negative|负向|负面/i.test(title(id, n)));
    negative = unique(neg.map(([id]) => extractTexts(graph, id, 'negative'))).join('\n\n');
    positive = unique(
      textNodes.filter(([id]) => !neg.some(([nid]) => nid === id)).map(([id]) => extractTexts(graph, id)),
    ).join('\n\n');
  }

  const models = { checkpoint: [], unet: [], clip: [], vae: [], other: [] };
  const loras = [];
  const modelScope = reachable.size ? reachable : scope;
  for (const [id, node] of entries) {
    if (!modelScope.has(id)) continue;
    const ins = node.inputs || {};
    for (const [key, val] of Object.entries(ins)) {
      if (typeof val !== 'string' || !val) continue;
      if (key === 'lora_name') {
        loras.push({
          node: id,
          title: title(id, node),
          name: val,
          strength: scalar(graph, ins.strength_model ?? ins.strength),
          strengthClip: scalar(graph, ins.strength_clip),
        });
        continue;
      }
      let bucket;
      if (/^(ckpt_name|checkpoint_name)$/.test(key)) bucket = 'checkpoint';
      else if (/^(unet_name|diffusion_model_name)$/.test(key)) bucket = 'unet';
      else if (/^(clip_name\d*|t5xxl)$/.test(key)) bucket = 'clip';
      else if (key === 'vae_name') bucket = 'vae';
      else if (/^(control_net_name|ipadapter.*|style_model_name|upscale_model_name|model_name)$/.test(key)) bucket = 'other';
      if (bucket && !models[bucket].includes(val)) models[bucket].push(val);
    }
  }

  const chains = samplers.map(([id, node]) => {
    const ins = node.inputs || {};
    const branch = ancestors(graph, id);
    const find = (pat) => entries.find(([nid, n]) => branch.has(nid) && pat.test(n.class_type))?.[1].inputs || {};
    const noise = find(/^RandomNoise$/);
    const sched = find(/Scheduler$/);
    const sel = find(/^KSamplerSelect$/);
    const guide = find(/Guider$/);
    return {
      node: id,
      type: node.class_type,
      title: title(id, node),
      seed: scalar(graph, ins.seed ?? ins.noise_seed ?? noise.noise_seed),
      steps: scalar(graph, ins.steps ?? sched.steps),
      cfg: scalar(graph, ins.cfg ?? ins.guidance ?? guide.cfg),
      samplerName: scalar(graph, ins.sampler_name ?? sel.sampler_name),
      scheduler: scalar(graph, ins.scheduler ?? sched.scheduler),
      denoise: scalar(graph, ins.denoise ?? sched.denoise),
      startAt: scalar(graph, ins.start_at_step),
      endAt: scalar(graph, ins.end_at_step),
    };
  });

  const latentIds = [...ancestors(graph, linkOf(inputs.latent_image))];
  const latent = latentIds
    .map((id) => graph[id])
    .find((n) => /Empty.*Latent|Latent.*Empty/.test(n?.class_type || '') && n.inputs?.width !== undefined);
  const sizeNote = {
    width: scalar(graph, latent?.inputs.width) ?? dims.width,
    height: scalar(graph, latent?.inputs.height) ?? dims.height,
    batch: scalar(graph, latent?.inputs.batch_size),
  };

  return {
    hasMetadata: entries.length > 0,
    positive,
    negative,
    models,
    loras,
    sampling: chains.find((c) => c.node === primary?.[0]) || chains[0] || {},
    samplingChains: chains,
    sizeNote,
    nodes: entries.map(([id, node]) => ({
      id,
      type: node.class_type,
      title: title(id, node),
      values: Object.entries(node.inputs || {})
        .filter(([, v]) => ['string', 'number', 'boolean'].includes(typeof v))
        .slice(0, 6)
        .map(([k, v]) => `${k}=${String(v).slice(0, 90)}`),
    })),
    groups,
  };
}

export function excerpt(text, max = 140) {
  const flat = typeof text === 'string' ? text.replace(/\s+/g, ' ').trim() : '';
  return flat.length > max ? `${flat.slice(0, max)}…` : flat;
}

/**
 * Parse structured search query tokens:
 *   model:krea2  lora:my_lora  tag:portrait  -watermark  steps:>20  cfg:<=4  ratio:portrait
 *   status:approved  rating:>=4  fav:1  has:lora  has:meta
 */
export function parseSearchQuery(raw) {
  const text = String(raw || '').trim();
  const parsed = {
    terms: [],
    excludes: [],
    models: [],
    loras: [],
    tags: [],
    ratio: null,
    status: null,
    minRating: null,
    favorite: null,
    hasLora: null,
    hasMeta: null,
    stepsCmp: null,
    cfgCmp: null,
    sampler: null,
    seed: null,
  };
  if (!text) return parsed;

  const tokens = text.match(/-?(?:[a-zA-Z]+:"[^"]+"|"[^"]+"|\S+)/g) || [];
  for (const rawTok of tokens) {
    const neg = rawTok.startsWith('-') && rawTok.length > 1;
    const tok = neg ? rawTok.slice(1) : rawTok;
    const colonIdx = tok.indexOf(':');
    if (colonIdx > 0 && !tok.startsWith('"')) {
      const key = tok.slice(0, colonIdx).toLowerCase();
      const val = tok.slice(colonIdx + 1).replace(/^"|"$/g, '').trim();
      if (!val) continue;
      if (key === 'model' || key === 'ckpt') { parsed.models.push(val); continue; }
      if (key === 'lora') { parsed.loras.push(val); continue; }
      if (key === 'tag') { parsed.tags.push(val); continue; }
      if (key === 'ratio') { parsed.ratio = val.toLowerCase(); continue; }
      if (key === 'status') { parsed.status = val.toLowerCase(); continue; }
      if (key === 'sampler') { parsed.sampler = val.toLowerCase(); continue; }
      if (key === 'seed') { parsed.seed = val; continue; }
      if (key === 'fav' || key === 'favorite') { parsed.favorite = val === '1' || val === 'true'; continue; }
      if (key === 'has') {
        if (val.toLowerCase() === 'lora') parsed.hasLora = !neg;
        if (val.toLowerCase() === 'meta') parsed.hasMeta = !neg;
        continue;
      }
      if (key === 'rating') {
        const m = val.match(/^(>=|>|<=|<|=)?(\d)$/);
        if (m) parsed.minRating = Number(m[2]);
        continue;
      }
      if (key === 'steps' || key === 'cfg') {
        const m = val.match(/^(>=|>|<=|<|=)?(\d+(?:\.\d+)?)$/);
        if (m) {
          const cmp = { op: m[1] || '=', value: Number(m[2]) };
          if (key === 'steps') parsed.stepsCmp = cmp;
          else parsed.cfgCmp = cmp;
          continue;
        }
      }
    }
    const clean = tok.replace(/^"|"$/g, '').trim();
    if (!clean) continue;
    if (neg) parsed.excludes.push(clean);
    else parsed.terms.push(clean);
  }
  return parsed;
}
