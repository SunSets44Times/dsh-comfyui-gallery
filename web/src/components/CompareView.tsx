import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Columns, SlidersHorizontal, Eye, Send, ArrowLeftRight, Grid } from 'lucide-react';
import { apiGet, apiUrl } from '../api';
import type { AssetDetail } from '../types';

interface CompareViewProps {
  ids: string[];
  onBack: () => void;
  onSendDiffToAgent: (details: AssetDetail[], note: string, diffSummary: string) => Promise<void>;
}

type DiffChunk = { type: 'same' | 'add' | 'del'; text: string };

function tokenizePrompt(str: string): string[] {
  return String(str || '')
    .split(/(\s+|,\s*)/)
    .filter((t) => t.length > 0);
}

/** Lightweight LCS word/tag-level diff for comparing prompts A vs B */
function diffPrompts(aText: string, bText: string): DiffChunk[] {
  const a = tokenizePrompt(aText);
  const b = tokenizePrompt(bText);
  // Cap token size for O(N*M) safety
  if (a.length * b.length > 160000) {
    if (aText === bText) return [{ type: 'same', text: aText }];
    return [
      { type: 'del', text: aText },
      { type: 'add', text: bText },
    ];
  }
  const m = a.length;
  const n = b.length;
  const dp: number[][] = Array.from({ length: m + 1 }, () => new Array(n + 1).fill(0));
  for (let i = m - 1; i >= 0; i--) {
    for (let j = n - 1; j >= 0; j--) {
      dp[i][j] = a[i] === b[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
    }
  }
  const chunks: DiffChunk[] = [];
  let i = 0;
  let j = 0;
  while (i < m && j < n) {
    if (a[i] === b[j]) {
      chunks.push({ type: 'same', text: a[i] });
      i++;
      j++;
    } else if (dp[i + 1][j] >= dp[i][j + 1]) {
      chunks.push({ type: 'del', text: a[i] });
      i++;
    } else {
      chunks.push({ type: 'add', text: b[j] });
      j++;
    }
  }
  while (i < m) chunks.push({ type: 'del', text: a[i++] });
  while (j < n) chunks.push({ type: 'add', text: b[j++] });

  // Merge adjacent same-type chunks
  const merged: DiffChunk[] = [];
  for (const c of chunks) {
    const prev = merged[merged.length - 1];
    if (prev && prev.type === c.type) prev.text += c.text;
    else merged.push({ ...c });
  }
  return merged;
}

export function CompareView(props: CompareViewProps) {
  const [details, setDetails] = useState<AssetDetail[]>([]);
  const [mode, setMode] = useState<'curtain' | 'blink' | 'side' | 'matrix'>('curtain');
  const [splitPct, setSplitPct] = useState(50);
  const [blinkShowB, setBlinkShowB] = useState(false);
  const [swapped, setSwapped] = useState(false);
  const [zoom, setZoom] = useState(1);
  const [agentNote, setAgentNote] = useState('');
  const panes = useRef<Array<HTMLDivElement | null>>([]);
  const stageRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const ctrl = new AbortController();
    Promise.all(props.ids.slice(0, 4).map((id) => apiGet<AssetDetail>('item', { id }, ctrl.signal)))
      .then(setDetails)
      .catch(() => {});
    return () => ctrl.abort();
  }, [props.ids.join(',')]);

  const ordered = useMemo(() => {
    if (!swapped || details.length < 2) return details;
    return [details[1], details[0], ...details.slice(2)];
  }, [details, swapped]);

  const itemA = ordered[0];
  const itemB = ordered[1];

  const posDiff = useMemo(() => (itemA && itemB ? diffPrompts(itemA.positive, itemB.positive) : []), [itemA, itemB]);

  function buildDiffSummary(): string {
    if (!ordered.length) return '';
    const lines: string[] = [];
    const fields: Array<[string, (d: AssetDetail) => string]> = [
      ['尺寸', (d) => `${d.width ?? '?'}x${d.height ?? '?'}`],
      ['Seed', (d) => String(d.sampling?.seed ?? '—')],
      ['Steps', (d) => String(d.sampling?.steps ?? '—')],
      ['CFG', (d) => String(d.sampling?.cfg ?? '—')],
      ['Sampler', (d) => `${d.sampling?.samplerName ?? '—'} / ${d.sampling?.scheduler ?? '—'}`],
      ['模型', (d) => Object.values(d.models || {}).flat().join(', ') || '—'],
      ['LoRA', (d) => d.loras.map((l) => `${l.name}:${l.strength ?? '?'}`).join(', ') || '—'],
    ];
    for (const [label, fn] of fields) {
      const vals = ordered.map(fn);
      if (new Set(vals).size > 1) {
        lines.push(`- ${label}: ${vals.map((v, i) => `${String.fromCharCode(65 + i)}=[${v}]`).join('  VS  ')}`);
      }
    }
    if (itemA && itemB && itemA.positive !== itemB.positive) {
      const removed = posDiff.filter((c) => c.type === 'del').map((c) => c.text.trim()).filter(Boolean);
      const added = posDiff.filter((c) => c.type === 'add').map((c) => c.text.trim()).filter(Boolean);
      lines.push(`- 正向提示词删减(A独有): ${removed.join(' | ').slice(0, 400)}`);
      lines.push(`- 正向提示词新增(B独有): ${added.join(' | ').slice(0, 400)}`);
    }
    return lines.length ? lines.join('\n') : '（采样与提示词完全一致，仅画面或 Seed 细节差异）';
  }

  function handleCurtainPointer(e: React.PointerEvent<HTMLDivElement>) {
    if (e.buttons !== 1 && e.type === 'pointermove') return;
    const rect = stageRef.current?.getBoundingClientRect();
    if (!rect) return;
    const pct = Math.max(2, Math.min(98, ((e.clientX - rect.left) / rect.width) * 100));
    setSplitPct(pct);
  }

  function syncScroll(e: React.UIEvent<HTMLDivElement>) {
    const src = e.currentTarget;
    const rx = src.scrollLeft / Math.max(1, src.scrollWidth - src.clientWidth);
    const ry = src.scrollTop / Math.max(1, src.scrollHeight - src.clientHeight);
    panes.current.forEach((p) => {
      if (!p || p === src) return;
      p.scrollLeft = rx * (p.scrollWidth - p.clientWidth);
      p.scrollTop = ry * (p.scrollHeight - p.clientHeight);
    });
  }

  const allLoraNames = useMemo(() => {
    const set = new Set<string>();
    for (const d of ordered) for (const l of d.loras) set.add(l.name);
    return [...set];
  }, [ordered]);

  if (details.length < 2) {
    return (
      <div className="compare-page">
        <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
          <button type="button" className="btn" onClick={props.onBack}>← 返回图库</button>
          <span>正在加载对比图片…</span>
        </div>
      </div>
    );
  }

  const paramRows: Array<[string, (d: AssetDetail) => string]> = [
    ['尺寸', (d) => `${d.width ?? '?'} × ${d.height ?? '?'}`],
    ['Seed', (d) => String(d.sampling?.seed ?? '—')],
    ['Steps', (d) => String(d.sampling?.steps ?? '—')],
    ['CFG', (d) => String(d.sampling?.cfg ?? '—')],
    ['Sampler', (d) => String(d.sampling?.samplerName ?? '—')],
    ['Scheduler', (d) => String(d.sampling?.scheduler ?? '—')],
    ['Denoise', (d) => String(d.sampling?.denoise ?? '—')],
    ['模型', (d) => Object.values(d.models || {}).flat().join(' / ') || '—'],
  ];

  return (
    <div className="compare-page">
      <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
        <button type="button" className="btn" onClick={props.onBack}>← 返回图库</button>
        <div className="nav-tabs">
          <button type="button" className={`nav-tab${mode === 'curtain' ? ' active' : ''}`} onClick={() => setMode('curtain')}>
            <SlidersHorizontal size={13} /> A/B 卷帘拉杆
          </button>
          <button type="button" className={`nav-tab${mode === 'blink' ? ' active' : ''}`} onClick={() => setMode('blink')}>
            <Eye size={13} /> 原位闪烁对比
          </button>
          <button type="button" className={`nav-tab${mode === 'side' ? ' active' : ''}`} onClick={() => setMode('side')}>
            <Columns size={13} /> 多图同步缩放 ({ordered.length})
          </button>
          <button type="button" className={`nav-tab${mode === 'matrix' ? ' active' : ''}`} onClick={() => setMode('matrix')}>
            <Grid size={13} /> X/Y 参数矩阵
          </button>
        </div>

        {(mode === 'curtain' || mode === 'blink') && (
          <button type="button" className="btn btn-sm" onClick={() => setSwapped((v) => !v)}>
            <ArrowLeftRight size={13} /> 互换 A / B
          </button>
        )}

        {mode === 'side' && (
          <select className="select-sm" value={zoom} onChange={(e) => setZoom(Number(e.target.value))}>
            {[1, 1.5, 2, 3, 4].map((z) => <option key={z} value={z}>{z}× 同步缩放</option>)}
          </select>
        )}
      </div>

      {/* Visual Stage */}
      {mode === 'curtain' && itemA && itemB && (
        <div
          ref={stageRef}
          className="curtain-stage"
          onPointerDown={handleCurtainPointer}
          onPointerMove={handleCurtainPointer}
        >
          <div className="curtain-layer">
            <img src={apiUrl('file', { id: itemB.id })} alt={itemB.name} />
          </div>
          <div className="curtain-layer" style={{ clipPath: `inset(0 ${100 - splitPct}% 0 0)` }}>
            <img src={apiUrl('file', { id: itemA.id })} alt={itemA.name} />
          </div>
          <div className="curtain-divider" style={{ left: `${splitPct}%` }}>
            <div className="curtain-handle">⇄</div>
          </div>
          <div className="curtain-label" style={{ left: 12 }}>A · {itemA.name}</div>
          <div className="curtain-label" style={{ right: 12 }}>B · {itemB.name}</div>
        </div>
      )}

      {mode === 'blink' && itemA && itemB && (
        <div
          className="curtain-stage"
          style={{ cursor: 'pointer' }}
          onMouseDown={() => setBlinkShowB(true)}
          onMouseUp={() => setBlinkShowB(false)}
          onMouseLeave={() => setBlinkShowB(false)}
          onClick={() => setBlinkShowB((v) => !v)}
        >
          <div className="curtain-layer">
            <img src={apiUrl('file', { id: blinkShowB ? itemB.id : itemA.id })} alt={blinkShowB ? itemB.name : itemA.name} />
          </div>
          <div className="curtain-label" style={{ left: 12 }}>
            当前显示：{blinkShowB ? `B · ${itemB.name}` : `A · ${itemA.name}`}（点击或按住鼠标瞬间切换）
          </div>
        </div>
      )}

      {mode === 'side' && (
        <div style={{ display: 'grid', gridTemplateColumns: `repeat(${ordered.length}, minmax(220px, 1fr))`, gap: 10 }}>
          {ordered.map((d, idx) => (
            <div key={d.id} style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
              <div style={{ fontWeight: 600, fontSize: 12, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                {String.fromCharCode(65 + idx)} · {d.name}
              </div>
              <div
                ref={(el) => { panes.current[idx] = el; }}
                onScroll={syncScroll}
                style={{ height: 420, overflow: 'auto', border: '1px solid var(--border)', borderRadius: 10, background: '#0c0e13' }}
              >
                <img src={apiUrl('file', { id: d.id })} alt={d.name} style={{ width: `${zoom * 100}%`, maxWidth: 'none', display: 'block' }} />
              </div>
            </div>
          ))}
        </div>
      )}

      {mode === 'matrix' && (
        <div style={{ display: 'grid', gridTemplateColumns: `repeat(${Math.min(2, ordered.length)}, minmax(260px, 1fr))`, gap: 12 }}>
          {ordered.map((d, idx) => {
            const diffBadge = [
              d.sampling?.cfg != null ? `CFG ${d.sampling.cfg}` : '',
              d.sampling?.steps != null ? `Steps ${d.sampling.steps}` : '',
              d.sampling?.seed != null ? `Seed ${String(d.sampling.seed).slice(0, 10)}` : '',
              d.loras[0] ? `LoRA ${d.loras[0].strength ?? '?'}` : '',
            ].filter(Boolean).join(' · ');
            return (
              <div key={d.id} style={{ borderRadius: 10, overflow: 'hidden', border: '1px solid var(--border)', background: 'var(--bg-elev)' }}>
                <div style={{ padding: '7px 10px', borderBottom: '1px solid var(--border)', display: 'flex', justifyContent: 'space-between', fontSize: 11.5 }}>
                  <strong>{String.fromCharCode(65 + idx)} · {d.name}</strong>
                  <span style={{ color: 'var(--accent)', fontFamily: 'monospace' }}>{diffBadge}</span>
                </div>
                <div style={{ height: 340, background: '#0c0e13', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
                  <img src={apiUrl('file', { id: d.id })} alt={d.name} style={{ maxWidth: '100%', maxHeight: '100%', objectFit: 'contain' }} />
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* Agent Feedback Bar */}
      <div
        style={{
          display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap',
          padding: 12, borderRadius: 10, background: 'var(--bg-elev)', border: '1px solid var(--border)',
        }}
      >
        <input
          value={agentNote}
          onChange={(e) => setAgentNote(e.target.value)}
          placeholder="写一句调优要求（例如：保留图 A 的光影质感，采用图 B 的构图并把画风 LoRA 降到 0.6）…"
          style={{ flex: '1 1 320px', height: 32, padding: '0 10px', borderRadius: 7, border: '1px solid var(--border)', background: 'var(--bg)' }}
        />
        <button
          type="button"
          className="btn btn-primary"
          onClick={() => props.onSendDiffToAgent(ordered, agentNote, buildDiffSummary())}
        >
          <Send size={14} /> 发送对比差异给 Agent 调优
        </button>
      </div>

      {/* Word-level Prompt Diff (A vs B) */}
      {itemA && itemB && (
        <div style={{ padding: 12, borderRadius: 10, background: 'var(--bg-elev)', border: '1px solid var(--border)' }}>
          <div style={{ fontWeight: 700, fontSize: 12.5, marginBottom: 8 }}>
            正向提示词词级差异（<span className="diff-token-del">A 独有</span> / <span className="diff-token-add">B 新增</span>）
          </div>
          <div style={{ fontFamily: 'ui-monospace, Consolas, monospace', fontSize: 12, lineHeight: 1.75, whiteSpace: 'pre-wrap', wordBreak: 'break-word' }}>
            {posDiff.map((c, idx) =>
              c.type === 'same' ? (
                <span key={idx}>{c.text}</span>
              ) : (
                <span key={idx} className={c.type === 'add' ? 'diff-token-add' : 'diff-token-del'}>{c.text}</span>
              ),
            )}
          </div>
        </div>
      )}

      {/* Visual LoRA Strength Comparison */}
      {allLoraNames.length > 0 && (
        <div style={{ padding: 12, borderRadius: 10, background: 'var(--bg-elev)', border: '1px solid var(--border)' }}>
          <div style={{ fontWeight: 700, fontSize: 12.5, marginBottom: 8 }}>LoRA 权重对比</div>
          <table className="compare-table">
            <thead>
              <tr>
                <th style={{ width: 220 }}>LoRA</th>
                {ordered.map((d, i) => <th key={d.id}>{String.fromCharCode(65 + i)} · {d.name}</th>)}
              </tr>
            </thead>
            <tbody>
              {allLoraNames.map((lname) => {
                const vals = ordered.map((d) => {
                  const found = d.loras.find((l) => l.name === lname);
                  return found ? Number(found.strength ?? 1) : null;
                });
                const differs = new Set(vals.map((v) => (v === null ? 'none' : v.toFixed(2)))).size > 1;
                return (
                  <tr key={lname} className={differs ? 'diff-row' : ''}>
                    <td style={{ fontFamily: 'monospace' }}>{lname}</td>
                    {vals.map((v, i) => (
                      <td key={i}>
                        {v === null ? (
                          <span style={{ color: 'var(--fg-muted)' }}>未使用</span>
                        ) : (
                          <div>
                            <strong style={{ fontFamily: 'monospace' }}>{v}</strong>
                            <div className="weight-bar-wrap">
                              <div className="weight-bar-track">
                                <div className="weight-bar-fill" style={{ width: `${Math.min(100, Math.max(4, Math.abs(v) * 66))}%` }} />
                              </div>
                            </div>
                          </div>
                        )}
                      </td>
                    ))}
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}

      {/* Sampling & Parameter Table */}
      <table className="compare-table">
        <thead>
          <tr>
            <th style={{ width: 120 }}>参数</th>
            {ordered.map((d, i) => <th key={d.id}>{String.fromCharCode(65 + i)} · {d.name}</th>)}
          </tr>
        </thead>
        <tbody>
          {paramRows.map(([label, fn]) => {
            const vals = ordered.map(fn);
            const differs = new Set(vals).size > 1;
            return (
              <tr key={label} className={differs ? 'diff-row' : ''}>
                <th>{label}</th>
                {vals.map((v, idx) => <td key={idx} style={{ fontFamily: 'monospace' }}>{v}</td>)}
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
