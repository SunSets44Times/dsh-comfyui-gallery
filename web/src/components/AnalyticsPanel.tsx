import React, { useEffect, useState } from 'react';
import { HardDrive, Sparkles, Palette, Link2, Images, AlertTriangle } from 'lucide-react';
import { apiGet, apiPost } from '../api';
import type { AnalyticsData } from '../types';

const BUCKET_META: Record<string, { label: string; color: string }> = {
  red: { label: '红系', color: '#ef4444' },
  orange: { label: '橙暖', color: '#f97316' },
  yellow: { label: '金黄', color: '#eab308' },
  green: { label: '翠绿', color: '#22c55e' },
  cyan: { label: '青色', color: '#06b6d4' },
  blue: { label: '蓝调', color: '#3b82f6' },
  purple: { label: '紫调', color: '#a855f7' },
  neutral: { label: '黑白灰', color: '#6b7280' },
};

export function AnalyticsPanel({
  onFilterByModel,
  onFilterByLora,
  onFilterByColor,
  onNotify,
}: {
  onFilterByModel: (m: string) => void;
  onFilterByLora: (l: string) => void;
  onFilterByColor: (bucket: string) => void;
  onNotify: (msg: string) => void;
}) {
  const [data, setData] = useState<AnalyticsData | null>(null);
  const [busyPalette, setBusyPalette] = useState(false);

  function refresh() {
    apiGet<AnalyticsData>('analytics').then(setData).catch(() => {});
  }

  useEffect(() => {
    refresh();
  }, []);

  if (!data) {
    return <div style={{ padding: 24, color: 'var(--fg-muted)' }}>正在汇总创作与资产洞察数据…</div>;
  }

  const maxModelCount = Math.max(1, ...data.topModels.map((x) => x.count));
  const maxLoraCount = Math.max(1, ...data.topLoras.map((x) => x.count));
  const maxCatGb = Math.max(1, ...data.storageByCategory.map((x) => x.gb));
  const ratioTotal = Math.max(1, data.ratios.portrait + data.ratios.landscape + data.ratios.square);

  return (
    <div className="compare-page" style={{ gap: 16 }}>
      {/* KPI Cards */}
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))', gap: 12 }}>
        <div className="kv-cell" style={{ padding: 14, background: 'var(--bg-elev)' }}>
          <div className="kv-label" style={{ display: 'flex', alignItems: 'center', gap: 5 }}><Images size={13} /> 总出图规模</div>
          <div style={{ fontSize: 22, fontWeight: 750, marginTop: 4 }}>{data.overview.totalImages.toLocaleString()} 张</div>
          <div style={{ fontSize: 11.5, color: 'var(--fg-muted)', marginTop: 2 }}>
            图库占 {data.overview.totalImageGb} GB · 含参数 {data.overview.withMeta} 张
          </div>
        </div>
        <div className="kv-cell" style={{ padding: 14, background: 'var(--bg-elev)' }}>
          <div className="kv-label" style={{ display: 'flex', alignItems: 'center', gap: 5 }}><Sparkles size={13} /> 精选与通过</div>
          <div style={{ fontSize: 22, fontWeight: 750, marginTop: 4, color: 'var(--green)' }}>
            {data.overview.favorites + data.overview.approved} 张
          </div>
          <div style={{ fontSize: 11.5, color: 'var(--fg-muted)', marginTop: 2 }}>
            收藏 {data.overview.favorites} · 高分 4★+ {data.overview.highRated} · 已通过 {data.overview.approved}
          </div>
        </div>
        <div className="kv-cell" style={{ padding: 14, background: 'var(--bg-elev)' }}>
          <div className="kv-label" style={{ display: 'flex', alignItems: 'center', gap: 5 }}><HardDrive size={13} /> 本地模型总占空间</div>
          <div style={{ fontSize: 22, fontWeight: 750, marginTop: 4 }}>{data.overview.totalModelGb} GB</div>
          <div style={{ fontSize: 11.5, color: 'var(--fg-muted)', marginTop: 2 }}>
            来自本机模型目录 / 台账
          </div>
        </div>
        <div className="kv-cell" style={{ padding: 14, background: 'var(--bg-elev)' }}>
          <div className="kv-label" style={{ display: 'flex', alignItems: 'center', gap: 5, color: 'var(--amber)' }}><AlertTriangle size={13} /> 吃灰模型（0 出图）</div>
          <div style={{ fontSize: 22, fontWeight: 750, marginTop: 4, color: 'var(--amber)' }}>{data.overview.dustModelGb} GB</div>
          <div style={{ fontSize: 11.5, color: 'var(--fg-muted)', marginTop: 2 }}>
            共 {data.overview.dustCount} 个模型/LoRA 在已索引图库中 0 次出场
          </div>
        </div>
      </div>

      {/* Color Palette Indexing + Distribution */}
      <div style={{ padding: 14, borderRadius: 10, background: 'var(--bg-elev)', border: '1px solid var(--border)' }}>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 8, marginBottom: 10 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontWeight: 700 }}>
            <Palette size={15} /> 主色调氛围分布
            <span style={{ fontWeight: 400, fontSize: 12, color: 'var(--fg-muted)' }}>
              （已提取 {data.overview.colorIndexed} / {data.overview.totalImages} 张）
            </span>
          </div>
          <button
            type="button"
            className="btn btn-primary btn-sm"
            disabled={busyPalette || data.paletteJob?.state === 'running'}
            onClick={async () => {
              setBusyPalette(true);
              try {
                await apiPost('palette/start', { limit: 800 });
                onNotify('已启动后台主色调提取（每次 800 张），提取后可在图库按色系筛图');
                setTimeout(refresh, 2500);
              } finally {
                setBusyPalette(false);
              }
            }}
          >
            {data.paletteJob?.state === 'running'
              ? `提取中 ${data.paletteJob.completed}/${data.paletteJob.total}`
              : '后台提取主色调色板'}
          </button>
        </div>

        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
          {data.colorBuckets.length === 0 ? (
            <span style={{ fontSize: 12, color: 'var(--fg-muted)' }}>点击右侧按钮提取图片主色调后，即可在这里按氛围色系一键挑图</span>
          ) : (
            data.colorBuckets.map((b) => {
              const meta = BUCKET_META[b.bucket] || { label: b.bucket, color: '#888' };
              return (
                <button
                  key={b.bucket}
                  type="button"
                  className="chip"
                  style={{ padding: '5px 10px' }}
                  onClick={() => onFilterByColor(b.bucket)}
                >
                  <span className="color-dot" style={{ width: 10, height: 10, background: meta.color }} />
                  <span>{meta.label}</span>
                  <strong>{b.count}</strong>
                </button>
              );
            })
          )}
        </div>
      </div>

      {/* 2-Column Charts: Top Models & Top LoRAs */}
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(360px, 1fr))', gap: 14 }}>
        <div style={{ padding: 14, borderRadius: 10, background: 'var(--bg-elev)', border: '1px solid var(--border)' }}>
          <div style={{ fontWeight: 700, marginBottom: 10 }}>主力底模出图排行（点击筛图）</div>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 7 }}>
            {data.topModels.map((m) => (
              <div key={m.name} style={{ cursor: 'pointer' }} onClick={() => onFilterByModel(m.name)}>
                <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 12 }}>
                  <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', maxWidth: '80%' }} title={m.name}>{m.name}</span>
                  <strong style={{ fontFamily: 'monospace' }}>{m.count}</strong>
                </div>
                <div className="weight-bar-track" style={{ height: 7, marginTop: 3 }}>
                  <div className="weight-bar-fill" style={{ width: `${(m.count / maxModelCount) * 100}%` }} />
                </div>
              </div>
            ))}
          </div>
        </div>

        <div style={{ padding: 14, borderRadius: 10, background: 'var(--bg-elev)', border: '1px solid var(--border)' }}>
          <div style={{ fontWeight: 700, marginBottom: 10 }}>高频 LoRA 排行与平均权重（点击筛图）</div>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 7 }}>
            {data.topLoras.map((l) => (
              <div key={l.name} style={{ cursor: 'pointer' }} onClick={() => onFilterByLora(l.name)}>
                <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 12 }}>
                  <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', maxWidth: '72%' }} title={l.name}>{l.name}</span>
                  <span style={{ fontFamily: 'monospace', color: 'var(--fg-muted)' }}>
                    {l.avgStrength != null ? `均权 ${l.avgStrength} · ` : ''}<strong style={{ color: 'var(--fg)' }}>{l.count}</strong>
                  </span>
                </div>
                <div className="weight-bar-track" style={{ height: 7, marginTop: 3 }}>
                  <div className="weight-bar-fill" style={{ width: `${(l.count / maxLoraCount) * 100}%`, background: '#8b5cf6' }} />
                </div>
              </div>
            ))}
          </div>
        </div>
      </div>

      {/* Storage Treemap Bars & LoRA Co-occurrence */}
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(360px, 1fr))', gap: 14 }}>
        <div style={{ padding: 14, borderRadius: 10, background: 'var(--bg-elev)', border: '1px solid var(--border)' }}>
          <div style={{ fontWeight: 700, marginBottom: 10 }}>模型磁盘占比 vs 吃灰空间（按类别）</div>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
            {data.storageByCategory.slice(0, 8).map((c) => {
              const activeGb = Math.max(0, +(c.gb - c.dustGb).toFixed(1));
              return (
                <div key={c.cat}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 12 }}>
                    <span><strong>{c.cat}</strong> ({c.count} 个)</span>
                    <span style={{ fontFamily: 'monospace' }}>
                      {c.gb} GB <span style={{ color: 'var(--amber)' }}>（吃灰 {c.dustGb} GB）</span>
                    </span>
                  </div>
                  <div className="weight-bar-track" style={{ height: 9, marginTop: 3, display: 'flex' }}>
                    <div style={{ width: `${(activeGb / maxCatGb) * 100}%`, background: 'var(--green)' }} />
                    <div style={{ width: `${(c.dustGb / maxCatGb) * 100}%`, background: 'var(--amber)', opacity: 0.7 }} />
                  </div>
                </div>
              );
            })}
          </div>
        </div>

        <div style={{ padding: 14, borderRadius: 10, background: 'var(--bg-elev)', border: '1px solid var(--border)' }}>
          <div style={{ fontWeight: 700, marginBottom: 10, display: 'flex', alignItems: 'center', gap: 5 }}>
            <Link2 size={14} /> LoRA 黄金搭档（高频共现组合）
          </div>
          {data.cooccurrence.length === 0 ? (
            <div style={{ fontSize: 12, color: 'var(--fg-muted)' }}>暂未统计到高频叠加组合（点顶部「补索引」后自动生成）</div>
          ) : (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
              {data.cooccurrence.map((pair, idx) => (
                <div
                  key={idx}
                  style={{
                    display: 'flex', alignItems: 'center', gap: 6, fontSize: 11.5,
                    padding: '6px 8px', borderRadius: 7, background: 'var(--bg)', border: '1px solid var(--border)',
                  }}
                >
                  <span style={{ flex: 1, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }} title={pair.loraA}>{pair.loraA}</span>
                  <span style={{ color: 'var(--fg-muted)' }}>+</span>
                  <span style={{ flex: 1, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }} title={pair.loraB}>{pair.loraB}</span>
                  <span className="badge badge-accent">{pair.count} 次</span>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>

      {/* Aspect Ratios + Top Dust-Collecting Large Models */}
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(360px, 1fr))', gap: 14 }}>
        <div style={{ padding: 14, borderRadius: 10, background: 'var(--bg-elev)', border: '1px solid var(--border)' }}>
          <div style={{ fontWeight: 700, marginBottom: 10 }}>画幅比例与采样器偏好</div>
          <div style={{ display: 'flex', height: 14, borderRadius: 99, overflow: 'hidden', marginBottom: 8 }}>
            <div style={{ width: `${(data.ratios.portrait / ratioTotal) * 100}%`, background: '#3b82f6' }} title={`竖图 ${data.ratios.portrait}`} />
            <div style={{ width: `${(data.ratios.square / ratioTotal) * 100}%`, background: '#10b981' }} title={`方图 ${data.ratios.square}`} />
            <div style={{ width: `${(data.ratios.landscape / ratioTotal) * 100}%`, background: '#f59e0b' }} title={`横图 ${data.ratios.landscape}`} />
          </div>
          <div style={{ display: 'flex', gap: 14, fontSize: 12, marginBottom: 12 }}>
            <span>🔵 竖图 {data.ratios.portrait}</span>
            <span>🟢 方图 {data.ratios.square}</span>
            <span>🟠 横图 {data.ratios.landscape}</span>
          </div>
          <div className="badge-row">
            {data.samplers.map((s) => (
              <span key={s.name} className="badge">{s.name}: {s.count}</span>
            ))}
          </div>
        </div>

        <div style={{ padding: 14, borderRadius: 10, background: 'var(--bg-elev)', border: '1px solid var(--border)' }}>
          <div style={{ fontWeight: 700, marginBottom: 10 }}>大体积吃灰资产 Top 10（0 出图）</div>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 5, fontSize: 12 }}>
            {data.dustTop.slice(0, 10).map((d) => (
              <div key={d.rel} style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                <span className="badge">{d.cat}</span>
                <span style={{ flex: 1, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }} title={d.rel}>{d.name}</span>
                <strong style={{ fontFamily: 'monospace', color: 'var(--amber)' }}>{d.gb} GB</strong>
              </div>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}
