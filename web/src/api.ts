import {
  App as McpApp,
  applyDocumentTheme,
  applyHostStyleVariables,
} from '@modelcontextprotocol/ext-apps';
import type { AssetDetail, LoraDetailCard, ModelInventoryItem } from './types';

declare global {
  interface Window {
    __GALLERY_API_ORIGIN__?: string;
    __GALLERY_STANDALONE_URL__?: string;
  }
}

const mcpApp = new McpApp({ name: 'ComfyUI Gallery', version: '2.0.0' }, {});
let mcpConnected = false;

export function getApiOrigin(): string {
  const raw = window.__GALLERY_API_ORIGIN__ || '';
  if (!raw || raw.includes('__INJECTED_')) return '';
  return raw;
}

export function getStandaloneUrl(): string {
  const raw = window.__GALLERY_STANDALONE_URL__ || '';
  if (!raw || raw.includes('__INJECTED_')) return '';
  return raw;
}

export function apiUrl(route: string, params?: Record<string, string | number | boolean | undefined | null>): string {
  const qs = new URLSearchParams();
  if (params) {
    for (const [k, v] of Object.entries(params)) {
      if (v !== undefined && v !== null && v !== '') qs.set(k, String(v));
    }
  }
  const q = qs.toString();
  return `${getApiOrigin()}/api/${route}${q ? `?${q}` : ''}`;
}

export async function apiGet<T>(route: string, params?: Record<string, string | number | boolean | undefined | null>, signal?: AbortSignal): Promise<T> {
  const res = await fetch(apiUrl(route, params), { signal });
  if (!res.ok) {
    let msg = `请求失败 (${res.status})`;
    try { msg = (await res.json()).error || msg; } catch { /* ignore */ }
    throw new Error(msg);
  }
  return res.json();
}

export async function apiText(route: string, params?: Record<string, string | number | undefined>, signal?: AbortSignal): Promise<string> {
  const res = await fetch(apiUrl(route, params), { signal });
  if (!res.ok) {
    let msg = `请求失败 (${res.status})`;
    try { msg = (await res.json()).error || msg; } catch { /* ignore */ }
    throw new Error(msg);
  }
  return res.text();
}

export async function apiPost<T>(route: string, body: unknown): Promise<T> {
  const res = await fetch(apiUrl(route), {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body ?? {}),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `请求失败 (${res.status})`);
  return data;
}

export async function copyToClipboard(text: string): Promise<void> {
  if (navigator.clipboard && window.isSecureContext) {
    await navigator.clipboard.writeText(text);
    return;
  }
  const ta = document.createElement('textarea');
  ta.value = text;
  ta.style.position = 'fixed';
  ta.style.opacity = '0';
  document.body.appendChild(ta);
  ta.select();
  const ok = document.execCommand('copy');
  ta.remove();
  if (!ok) throw new Error('无法写入剪贴板');
}

function applyTheme(ctx: any) {
  if (!ctx) return;
  if (ctx.theme) {
    applyDocumentTheme(ctx.theme);
    document.documentElement.dataset.theme = ctx.theme;
  }
  if (ctx.styles?.variables) {
    applyHostStyleVariables(ctx.styles.variables);
  }
}

export async function initMcpBridge(): Promise<boolean> {
  mcpApp.ontoolinput = () => {};
  mcpApp.ontoolresult = () => {};
  mcpApp.onhostcontextchanged = (ctx) => applyTheme(ctx);
  try {
    await mcpApp.connect();
    applyTheme(mcpApp.getHostContext?.());
    mcpConnected = true;
  } catch {
    // Standalone browser mode — detect OS dark mode
    const dark = window.matchMedia?.('(prefers-color-scheme: dark)').matches;
    document.documentElement.dataset.theme = dark ? 'dark' : 'light';
    mcpConnected = false;
  }
  return mcpConnected;
}

export function canAttachToChat(): boolean {
  return Boolean(mcpConnected && mcpApp.getHostCapabilities?.()?.updateModelContext);
}

async function sendBlocksToAgent(blocks: Array<{ label: string; text: string }>): Promise<'chat' | 'clipboard'> {
  if (canAttachToChat()) {
    await mcpApp.updateModelContext({
      content: blocks.map((b) => ({
        type: 'text',
        text: b.text,
        _meta: { 'com.google.antigravity/ui': { label: b.label } },
      })),
    });
    return 'chat';
  }
  await copyToClipboard(blocks.map((b) => b.text).join('\n\n---\n\n'));
  return 'clipboard';
}

export function formatAssetForAgent(d: AssetDetail): string {
  const lines = [`图片: ${d.name}`, `路径: ${d.path}`];
  if (d.width && d.height) lines.push(`尺寸: ${d.width}x${d.height}`);
  const models = Object.entries(d.models || {})
    .filter(([, arr]) => arr?.length)
    .map(([k, arr]) => `${k}=${arr.join(', ')}`);
  if (models.length) lines.push(`模型: ${models.join(' | ')}`);
  if (d.loras?.length) {
    lines.push(
      `LoRA: ${d.loras.map((l) => `${l.name}(m=${l.strength ?? '?'}, c=${l.strengthClip ?? '?'})`).join(', ')}`,
    );
  }
  const s = d.sampling || {};
  const sp = [
    s.samplerName && `sampler=${s.samplerName}`,
    s.scheduler && `scheduler=${s.scheduler}`,
    s.steps != null && `steps=${s.steps}`,
    s.cfg != null && `cfg=${s.cfg}`,
    s.seed != null && `seed=${s.seed}`,
    s.denoise != null && `denoise=${s.denoise}`,
  ].filter(Boolean);
  if (sp.length) lines.push(`采样参数: ${sp.join(', ')}`);
  if (d.positive) lines.push(`正向提示词:\n${d.positive}`);
  if (d.negative) lines.push(`负向提示词:\n${d.negative}`);
  if (d.note) lines.push(`人工备注: ${d.note}`);
  return lines.join('\n');
}

export async function attachAssetsToAgent(ids: string[]): Promise<'chat' | 'clipboard'> {
  const slice = ids.slice(0, 20);
  const details = await Promise.all(slice.map((id) => apiGet<AssetDetail>('item', { id })));
  return sendBlocksToAgent(details.map((d) => ({ label: `图库: ${d.name}`, text: formatAssetForAgent(d) })));
}

export async function attachCompareDiffToAgent(
  details: AssetDetail[],
  note: string,
  diffSummary: string,
): Promise<'chat' | 'clipboard'> {
  const lines = [
    `【图库对比审图反馈（共 ${details.length} 张）】`,
    note.trim() ? `用户调优指令: ${note.trim()}` : '',
    '',
    '参与对比的图片：',
    ...details.map((d, i) => `${String.fromCharCode(65 + i)}. ${d.name} (${d.width ?? '?'}x${d.height ?? '?'}) — ${d.path}`),
    '',
    '关键参数与提示词差异：',
    diffSummary,
  ].filter((x) => x !== undefined);
  return sendBlocksToAgent([{ label: `对比调优 (${details.length}张)`, text: lines.join('\n') }]);
}

export async function attachLoraToAgent(card: LoraDetailCard): Promise<'chat' | 'clipboard'> {
  const lines = [
    `LoRA: ${card.name} (${card.filename})`,
    `路径: ${card.path}`,
    `底模: ${card.baseModel}${card.slot ? ` | 槽位: ${card.slot}` : ''} | 状态: ${card.status}`,
    `调用: ${card.callRef}`,
    card.triggers.length ? `触发词: ${card.triggers.join(', ')}` : '',
    card.recommendedWeight != null ? `实测推荐权重: ${card.recommendedWeight}` : '',
    card.testedWeightRange ? `实测可用区间: [${card.testedWeightRange.join(', ')}]` : '',
    card.visualFeatures.length ? `视觉特征: ${card.visualFeatures.join('、')}` : '',
    card.strengths.length ? `优势: ${card.strengths.join('；')}` : '',
    card.weaknesses.length ? `短板/注意: ${card.weaknesses.join('；')}` : '',
    card.conflictingLoras.length ? `冲突 LoRA: ${card.conflictingLoras.join(', ')}` : '',
  ].filter(Boolean);
  return sendBlocksToAgent([{ label: `LoRA: ${card.name}`, text: lines.join('\n') }]);
}

export async function attachModelToAgent(model: ModelInventoryItem): Promise<'chat' | 'clipboard'> {
  const lines = [
    `大模型: ${model.name}`,
    `类别: ${model.cat} | 架构: ${model.arch || '未知'} | 量化: ${model.quant || '-'} | 体积: ${model.gb.toFixed(2)} GB`,
    `相对路径: ${model.rel}`,
    `绝对路径: ${model.absPath}`,
    model.note ? `简介: ${model.note}` : '',
  ].filter(Boolean);
  return sendBlocksToAgent([{ label: `模型: ${model.name}`, text: lines.join('\n') }]);
}
