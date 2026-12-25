import React, { useEffect, useState } from 'react';
import { Send, AlertTriangle, CheckCircle2, Sparkles, Search, Image as ImageIcon, Box, Save } from 'lucide-react';
import { apiGet, apiPost, apiUrl } from '../api';
import type { LoraDetailCard, LoraListItem, ModelInventoryItem } from '../types';

const SLOTS = ['', 'utility', 'primary_style', 'texture_material', 'lighting_grade', 'subject', 'modifier_slider'];
const KB_STATUSES = ['untested', 'draft_vlm', 'candidate', 'curated', 'deprecated'];

export function LoraKBPanel({
  initialQuery,
  onOpenAsset,
  onSendLora,
  onNotify,
}: {
  initialQuery?: string;
  onOpenAsset: (assetId: string, context?: { lora?: string }) => void;
  onSendLora: (card: LoraDetailCard) => Promise<void>;
  onNotify?: (msg: string, isError?: boolean) => void;
}) {
  const [q, setQ] = useState(initialQuery || '');
  const [base, setBase] = useState('');
  const [slot, setSlot] = useState('');
  const [onlyProfiled, setOnlyProfiled] = useState(false);
  const [sort, setSort] = useState('profile');
  const [limit, setLimit] = useState(120);
  const [data, setData] = useState<{
    total: number;
    totalAll: number;
    profiledCount: number;
    bases: string[];
    slots: string[];
    items: LoraListItem[];
  } | null>(null);
  const [selectedId, setSelectedId] = useState('');
  const [detail, setDetail] = useState<LoraDetailCard | null>(null);
  const [reviewStatus, setReviewStatus] = useState('curated');
  const [reviewSlot, setReviewSlot] = useState('');
  const [reviewWeight, setReviewWeight] = useState('');
  const [reviewNotes, setReviewNotes] = useState('');
  const [savingKb, setSavingKb] = useState(false);

  useEffect(() => {
    if (initialQuery) setQ(initialQuery);
  }, [initialQuery]);

  useEffect(() => {
    setLimit(120);
  }, [q, base, slot, onlyProfiled, sort]);

  useEffect(() => {
    const ctrl = new AbortController();
    const t = setTimeout(() => {
      apiGet<typeof data>('loras', { q, base, slot, profiled: onlyProfiled ? '1' : '', sort, limit }, ctrl.signal)
        .then(setData)
        .catch(() => {});
    }, 150);
    return () => { clearTimeout(t); ctrl.abort(); };
  }, [q, base, slot, onlyProfiled, sort, limit]);

  useEffect(() => {
    if (!selectedId) { setDetail(null); return; }
    const ctrl = new AbortController();
    apiGet<LoraDetailCard>('loras/item', { id: selectedId, maxSamples: 12 }, ctrl.signal)
      .then((d) => {
        setDetail(d);
        setReviewStatus(d.status === 'facts_only' ? 'curated' : d.status);
        setReviewSlot(d.slot || '');
        setReviewWeight(d.recommendedWeight != null ? String(d.recommendedWeight) : '');
        setReviewNotes(d.notes || '');
      })
      .catch(() => {});
    return () => ctrl.abort();
  }, [selectedId]);

  const statusBadge = (st: string) => {
    if (st === 'curated') return <span className="badge badge-curated">✓ curated</span>;
    if (st === 'draft_vlm') return <span className="badge badge-vlm">M4 初评</span>;
    if (st === 'candidate') return <span className="badge badge-accent">实测中</span>;
    if (st === 'deprecated') return <span className="badge badge-warn">已弃用</span>;
    return <span className="badge">事实层</span>;
  };

  return (
    <div className="asset-panel">
      <div className="asset-list-col">
        <div className="subbar">
          <div className="search-wrap" style={{ maxWidth: 320 }}>
            <Search size={14} className="search-icon" />
            <input className="search-input" value={q} onChange={(e) => setQ(e.target.value)} placeholder="搜索 LoRA 名称、触发词、视觉特征…" />
          </div>
          <select className="select-sm" value={base} onChange={(e) => setBase(e.target.value)}>
            <option value="">全部底模</option>
            {(data?.bases || []).map((b) => <option key={b} value={b}>{b}</option>)}
          </select>
          <select className="select-sm" value={slot} onChange={(e) => setSlot(e.target.value)}>
            <option value="">全部六大槽位</option>
            {(data?.slots || []).map((s) => <option key={s} value={s}>{s}</option>)}
          </select>
          <select className="select-sm" value={sort} onChange={(e) => setSort(e.target.value)}>
            <option value="profile">KB 档案优先</option>
            <option value="usage">本机出图最多</option>
            <option value="name">按名称</option>
          </select>
          <button type="button" className={`chip${onlyProfiled ? ' active' : ''}`} onClick={() => setOnlyProfiled((v) => !v)}>
            <Sparkles size={12} /> 仅看已建 KB 档案 ({data?.profiledCount ?? 0})
          </button>
          <span style={{ marginLeft: 'auto', fontSize: 12, color: 'var(--fg-muted)' }}>
            {data ? `${data.total} / ${data.totalAll} 个 LoRA` : '加载中…'}
          </span>
        </div>

        <div className="asset-scroll">
          <div className="asset-cards">
            {(data?.items || []).map((item) => (
              <div
                key={item.relativePath || item.id}
                className={`kb-card${selectedId === (item.relativePath || item.id) ? ' active' : ''}`}
                onClick={() => setSelectedId(item.relativePath || item.id)}
              >
                <div className="kb-card-thumb">
                  {item.previewCount > 0 ? (
                    <img
                      src={apiUrl('loras/preview', { id: item.relativePath || item.id, i: 0 })}
                      alt={item.displayName}
                      loading="lazy"
                    />
                  ) : item.sampleAssetId ? (
                    <>
                      <img
                        src={apiUrl('thumb', { id: item.sampleAssetId })}
                        alt={item.displayName}
                        loading="lazy"
                      />
                      <span
                        className="status-pill"
                        style={{ position: 'absolute', bottom: 6, right: 6, background: 'rgba(0,0,0,0.68)', color: '#fff' }}
                      >
                        实测样图
                      </span>
                    </>
                  ) : (
                    <span style={{ color: 'var(--fg-muted)', fontSize: 12 }}>暂无预览图</span>
                  )}
                </div>
                <div className="kb-card-body">
                  <div style={{ fontWeight: 650, fontSize: 12.5, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }} title={item.displayName}>
                    {item.displayName}
                  </div>
                  <div className="badge-row">
                    <span className="badge badge-accent">{item.baseModel}</span>
                    {item.slot && <span className="badge">{item.slot}</span>}
                    {statusBadge(item.status)}
                    {item.usageCount > 0 && <span className="badge">{item.usageCount} 张实测图</span>}
                  </div>
                  {item.recommendedWeight != null && (
                    <div style={{ fontSize: 11, color: 'var(--fg-muted)', fontFamily: 'monospace' }}>
                      推荐权重: {item.recommendedWeight}
                      {item.testedWeightRange ? ` · 区间 [${item.testedWeightRange.join(', ')}]` : ''}
                    </div>
                  )}
                  {item.summary && (
                    <div style={{ fontSize: 11, color: 'var(--fg-muted)', display: '-webkit-box', WebkitLineClamp: 2, WebkitBoxOrient: 'vertical', overflow: 'hidden' }}>
                      {item.summary}
                    </div>
                  )}
                </div>
              </div>
            ))}
          </div>
          {data && data.items.length < data.total && (
            <div style={{ display: 'flex', justifyContent: 'center', padding: '18px 0 36px' }}>
              <button type="button" className="btn" onClick={() => setLimit((n) => n + 120)}>
                加载更多 LoRA（已显示 {data.items.length} / {data.total}）
              </button>
            </div>
          )}
        </div>
      </div>

      {detail && (
        <aside className="detail-drawer">
          <div className="detail-head">
            <strong style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{detail.name}</strong>
            <button type="button" className="btn btn-sm" onClick={() => setSelectedId('')}>关闭</button>
          </div>
          <div className="detail-scroll">
            {detail.previewPaths.length > 0 && (
              <div className="detail-preview">
                <img src={apiUrl('loras/preview', { id: detail.relativePath || detail.id, i: 0 })} alt={detail.name} />
              </div>
            )}
            <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
              <button type="button" className="btn btn-primary btn-sm" onClick={() => void onSendLora(detail)}>
                <Send size={13} /> 附带 LoRA 知识卡给 Agent
              </button>
              {statusBadge(detail.status)}
              {detail.slot && <span className="badge">{detail.slot}</span>}
              <span className="badge badge-accent">{detail.baseModel}</span>
            </div>

            <div className="kv-grid">
              <div className="kv-cell">
                <div className="kv-label">本机实测推荐权重</div>
                <div className="kv-val">{detail.recommendedWeight ?? '未实测'}</div>
              </div>
              <div className="kv-cell">
                <div className="kv-label">可用权重区间</div>
                <div className="kv-val">{detail.testedWeightRange ? `[${detail.testedWeightRange.join(', ')}]` : '—'}</div>
              </div>
            </div>

            {detail.hasProfile && (
              <div className="detail-section">
                <h4>人工复核并写回 KB (kb/profiles)</h4>
                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 6 }}>
                  <select className="select-sm" value={reviewStatus} onChange={(e) => setReviewStatus(e.target.value)}>
                    {KB_STATUSES.map((s) => <option key={s} value={s}>状态: {s}</option>)}
                  </select>
                  <select className="select-sm" value={reviewSlot} onChange={(e) => setReviewSlot(e.target.value)}>
                    <option value="">槽位: 未设定</option>
                    {SLOTS.filter(Boolean).map((s) => <option key={s} value={s}>{s}</option>)}
                  </select>
                </div>
                <input
                  type="number"
                  step="0.05"
                  value={reviewWeight}
                  onChange={(e) => setReviewWeight(e.target.value)}
                  placeholder="本机实测推荐权重（如 0.7）"
                  style={{ height: 28, padding: '0 8px', borderRadius: 6, border: '1px solid var(--border)', background: 'var(--bg)', fontSize: 12 }}
                />
                <textarea
                  rows={2}
                  value={reviewNotes}
                  onChange={(e) => setReviewNotes(e.target.value)}
                  placeholder="实测备注…"
                  style={{ padding: 6, borderRadius: 6, border: '1px solid var(--border)', background: 'var(--bg)', fontSize: 12 }}
                />
                <div style={{ display: 'flex', gap: 6 }}>
                  <button
                    type="button"
                    className="btn btn-primary btn-sm"
                    disabled={savingKb}
                    onClick={async () => {
                      setSavingKb(true);
                      try {
                        const updated = await apiPost<LoraDetailCard>('loras/profile', {
                          id: detail.relativePath || detail.id,
                          patch: {
                            status: reviewStatus,
                            slot: reviewSlot || null,
                            recommendedWeight: reviewWeight === '' ? null : Number(reviewWeight),
                            notes: reviewNotes,
                          },
                        });
                        setDetail(updated);
                        onNotify?.(`已安全写回 KB 档案（状态：${updated.status}）`);
                      } catch (e: any) {
                        onNotify?.(e.message, true);
                      } finally {
                        setSavingKb(false);
                      }
                    }}
                  >
                    <Save size={12} /> 保存复核到 YAML
                  </button>
                  {detail.status !== 'curated' && (
                    <button
                      type="button"
                      className="btn btn-soft btn-sm"
                      disabled={savingKb}
                      onClick={async () => {
                        setSavingKb(true);
                        try {
                          const updated = await apiPost<LoraDetailCard>('loras/profile', {
                            id: detail.relativePath || detail.id,
                            patch: { status: 'curated' },
                          });
                          setDetail(updated);
                          setReviewStatus('curated');
                          onNotify?.(`已将「${detail.name}」升级为 curated 正式档案`);
                        } catch (e: any) {
                          onNotify?.(e.message, true);
                        } finally {
                          setSavingKb(false);
                        }
                      }}
                    >
                      <CheckCircle2 size={12} /> 一键升级 curated
                    </button>
                  )}
                </div>
              </div>
            )}

            {detail.triggers.length > 0 && (
              <div className="detail-section">
                <h4>触发词</h4>
                <pre className="prompt-box">{detail.triggers.join(', ')}</pre>
              </div>
            )}

            {detail.visualReview?.summary && (
              <div className="detail-section">
                <h4>视觉审核总结 ({detail.visualReview.source || 'review'})</h4>
                <div style={{ fontSize: 12.5, lineHeight: 1.55 }}>{detail.visualReview.summary}</div>
                {detail.visualFeatures.length > 0 && (
                  <div className="badge-row">
                    {detail.visualFeatures.map((f, i) => <span key={i} className="badge">{f}</span>)}
                  </div>
                )}
              </div>
            )}

            {(detail.strengths.length > 0 || detail.weaknesses.length > 0) && (
              <div className="detail-section">
                <h4>实测优缺点</h4>
                {detail.strengths.map((s, i) => (
                  <div key={i} style={{ display: 'flex', gap: 5, fontSize: 12, color: 'var(--green)' }}>
                    <CheckCircle2 size={13} style={{ flex: 'none', marginTop: 2 }} /> <span>{s}</span>
                  </div>
                ))}
                {detail.weaknesses.map((w, i) => (
                  <div key={i} style={{ display: 'flex', gap: 5, fontSize: 12, color: 'var(--amber)' }}>
                    <AlertTriangle size={13} style={{ flex: 'none', marginTop: 2 }} /> <span>{w}</span>
                  </div>
                ))}
              </div>
            )}

            {detail.conflictingLoras.length > 0 && (
              <div className="detail-section">
                <h4 style={{ color: 'var(--red)' }}>⚠ 已知冲突 LoRA</h4>
                <div className="badge-row">
                  {detail.conflictingLoras.map((c, i) => <span key={i} className="badge badge-warn">{c}</span>)}
                </div>
              </div>
            )}

            <div className="detail-section">
              <h4>
                <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                  <ImageIcon size={13} /> 本机实测出图样图 ({detail.galleryUsage.totalMatches})
                </span>
              </h4>
              {detail.galleryUsage.usedWithModels.length > 0 && (
                <div className="badge-row">
                  {detail.galleryUsage.usedWithModels.map((m) => (
                    <span key={m.model} className="badge">{m.model} ({m.count})</span>
                  ))}
                </div>
              )}
              {detail.galleryUsage.samples.length > 0 ? (
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: 6 }}>
                  {detail.galleryUsage.samples.map((s) => (
                    <div
                      key={s.id}
                      style={{ cursor: 'pointer', borderRadius: 7, overflow: 'hidden', border: '1px solid var(--border)', aspectRatio: '1', background: 'var(--bg-soft)' }}
                      title={`${s.name} (权重 ${s.strengthModel ?? '?'}) · 点击在图库中定位`}
                      onClick={() => onOpenAsset(s.id, { lora: detail.filename.replace(/\.[^.]+$/, '') })}
                    >
                      <img src={apiUrl('thumb', { id: s.id, v: s.mtime })} alt={s.name} style={{ width: '100%', height: '100%', objectFit: 'cover' }} />
                    </div>
                  ))}
                </div>
              ) : (
                <div style={{ fontSize: 12, color: 'var(--fg-muted)' }}>图库中暂无使用该 LoRA 的已索引出图</div>
              )}
            </div>
          </div>
        </aside>
      )}
    </div>
  );
}

export function ModelsInventoryPanel({
  onFilterGalleryByModel,
  onSendModel,
}: {
  onFilterGalleryByModel: (model: string) => void;
  onSendModel: (model: ModelInventoryItem) => Promise<void>;
}) {
  const [q, setQ] = useState('');
  const [category, setCategory] = useState('main');
  const [arch, setArch] = useState('');
  const [sort, setSort] = useState('usage');
  const [limit, setLimit] = useState(200);
  const [data, setData] = useState<{
    generatedAt: string | null;
    total: number;
    categories: string[];
    arches: string[];
    items: ModelInventoryItem[];
  } | null>(null);

  useEffect(() => {
    setLimit(200);
  }, [q, category, arch, sort]);

  useEffect(() => {
    const ctrl = new AbortController();
    const t = setTimeout(() => {
      apiGet<typeof data>('models', { q, category, arch, sort, limit }, ctrl.signal)
        .then(setData)
        .catch(() => {});
    }, 150);
    return () => { clearTimeout(t); ctrl.abort(); };
  }, [q, category, arch, sort, limit]);

  return (
    <div className="asset-list-col" style={{ flex: 1 }}>
      <div className="subbar">
        <div className="search-wrap" style={{ maxWidth: 320 }}>
          <Search size={14} className="search-icon" />
          <input className="search-input" value={q} onChange={(e) => setQ(e.target.value)} placeholder="搜索大模型文件名、架构、中文简介…" />
        </div>
        <select className="select-sm" value={category} onChange={(e) => setCategory(e.target.value)}>
          <option value="main">主力底模 (checkpoints/diffusion/unet)</option>
          <option value="all">全部类别</option>
          {(data?.categories || []).map((c) => <option key={c} value={c}>{c}</option>)}
        </select>
        <select className="select-sm" value={arch} onChange={(e) => setArch(e.target.value)}>
          <option value="">全部架构</option>
          {(data?.arches || []).map((a) => <option key={a} value={a}>{a}</option>)}
        </select>
        <select className="select-sm" value={sort} onChange={(e) => setSort(e.target.value)}>
          <option value="usage">出图次数优先</option>
          <option value="size">磁盘体积最大</option>
          <option value="name">按文件名</option>
        </select>
        <span style={{ marginLeft: 'auto', fontSize: 12, color: 'var(--fg-muted)' }}>
          共 {data?.total ?? 0} 个模型
        </span>
      </div>

      <div style={{ flex: 1, overflow: 'auto', padding: 14 }}>
        <table className="compare-table">
          <thead>
            <tr>
              <th>模型文件名</th>
              <th style={{ width: 140 }}>类别</th>
              <th style={{ width: 110 }}>架构</th>
              <th style={{ width: 85 }}>体积</th>
              <th style={{ width: 90 }}>本机出图</th>
              <th>简介 / 备注</th>
              <th style={{ width: 150 }}>操作</th>
            </tr>
          </thead>
          <tbody>
            {(data?.items || []).map((m) => (
              <tr key={m.rel}>
                <td>
                  <div style={{ fontWeight: 600, display: 'flex', alignItems: 'center', gap: 5 }}>
                    <Box size={13} style={{ flex: 'none', color: 'var(--accent)' }} />
                    <span>{m.name}</span>
                  </div>
                  <div style={{ fontSize: 11, color: 'var(--fg-muted)', fontFamily: 'monospace' }}>{m.rel}</div>
                </td>
                <td><span className="badge">{m.cat}</span></td>
                <td><span className="badge badge-accent">{m.arch || '—'}</span></td>
                <td style={{ fontFamily: 'monospace' }}>{m.gb.toFixed(2)} GB</td>
                <td>
                  {m.usageCount > 0 ? (
                    <button type="button" className="chip active" onClick={() => onFilterGalleryByModel(m.name)}>
                      {m.usageCount} 张
                    </button>
                  ) : (
                    <span style={{ color: 'var(--fg-muted)', fontSize: 11.5 }}>0（吃灰）</span>
                  )}
                </td>
                <td style={{ fontSize: 12, color: 'var(--fg-muted)' }}>{m.note || '—'}</td>
                <td>
                  <button type="button" className="btn btn-sm" onClick={() => void onSendModel(m)}>
                    <Send size={12} /> 发给 Agent
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        {data && data.items.length < data.total && (
          <div style={{ display: 'flex', justifyContent: 'center', padding: '18px 0 36px' }}>
            <button type="button" className="btn" onClick={() => setLimit((n) => n + 200)}>
              加载更多模型（已显示 {data.items.length} / {data.total}）
            </button>
          </div>
        )}
      </div>
    </div>
  );
}
