import React, { useEffect, useState } from 'react';
import {
  X,
  Maximize2,
  Send,
  FolderOpen,
  Trash2,
  RotateCcw,
  Star,
  Copy,
  Check,
  Tag,
  Plus,
  ExternalLink,
  Wand2,
  BookmarkPlus,
  Play,
  Dices,
} from 'lucide-react';
import { apiGet, apiPost, apiText, apiUrl, copyToClipboard } from '../api';
import type { AssetDetail, Board, ReviewStatus } from '../types';

interface DetailDrawerProps {
  assetId: string;
  boards: Board[];
  onClose: () => void;
  onOpenLightbox: (id: string) => void;
  onMark: (id: string, patch: { favorite?: boolean; rating?: number; reviewStatus?: ReviewStatus; tags?: string[]; note?: string }) => Promise<void>;
  onBoardToggle: (boardId: string, assetId: string, inBoard: boolean) => Promise<void>;
  onTrash: (id: string) => Promise<void>;
  onRestore: (id: string) => Promise<void>;
  onSendToAgent: (id: string) => Promise<void>;
  onReveal: (id: string) => Promise<void>;
  onFilterByModel: (model: string) => void;
  onFilterByLora: (lora: string) => void;
  onJumpToLoraKB: (lora: string) => void;
  onFilterByTag: (tag: string) => void;
  onNotify?: (msg: string, isError?: boolean) => void;
}

function CopyMini({ value, label }: { value: string; label?: string }) {
  const [ok, setOk] = useState(false);
  return (
    <button
      type="button"
      className="btn btn-sm"
      style={{ height: 22, padding: '0 6px', fontSize: 11 }}
      onClick={async () => {
        await copyToClipboard(value);
        setOk(true);
        setTimeout(() => setOk(false), 1500);
      }}
    >
      {ok ? <Check size={11} color="var(--green)" /> : <Copy size={11} />}
      <span>{ok ? '已复制' : label || '复制'}</span>
    </button>
  );
}

export function DetailDrawer(props: DetailDrawerProps) {
  const [detail, setDetail] = useState<AssetDetail | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [tagInput, setTagInput] = useState('');
  const [noteDraft, setNoteDraft] = useState('');
  const [rawKind, setRawKind] = useState<'' | 'prompt' | 'workflow'>('');
  const [rawBody, setRawBody] = useState<string | null>(null);
  const [interrogateEngine, setInterrogateEngine] = useState<'wd14' | 'florence2'>('wd14');
  const [interrogating, setInterrogating] = useState(false);
  const [reuseDraft, setReuseDraft] = useState<{
    draftId: string;
    fields: Array<{ node: string; key: string; value: string | number; type: string; multiline?: boolean; isSeed?: boolean; label: string }>;
  } | null>(null);
  const [reuseValues, setReuseValues] = useState<Record<string, string | number>>({});
  const [reuseBusy, setReuseBusy] = useState(false);

  useEffect(() => {
    const ctrl = new AbortController();
    setLoading(true);
    setError('');
    setRawKind('');
    setRawBody(null);
    setReuseDraft(null);
    setReuseValues({});
    apiGet<AssetDetail>('item', { id: props.assetId }, ctrl.signal)
      .then((d) => {
        setDetail(d);
        setNoteDraft(d.note || '');
      })
      .catch((e) => { if (e.name !== 'AbortError') setError(e.message); })
      .finally(() => { if (!ctrl.signal.aborted) setLoading(false); });
    return () => ctrl.abort();
  }, [props.assetId]);

  useEffect(() => {
    if (!rawKind) { setRawBody(null); return; }
    const ctrl = new AbortController();
    apiText('raw', { id: props.assetId, kind: rawKind }, ctrl.signal)
      .then(setRawBody)
      .catch((e) => { if (e.name !== 'AbortError') setRawBody(`读取失败: ${e.message}`); });
    return () => ctrl.abort();
  }, [rawKind, props.assetId]);

  async function patchLocal(patch: { favorite?: boolean; rating?: number; reviewStatus?: ReviewStatus; tags?: string[]; note?: string }) {
    if (!detail) return;
    await props.onMark(detail.id, patch);
    setDetail((old) => (old ? { ...old, ...patch } : old));
  }

  async function addTag(e: React.FormEvent) {
    e.preventDefault();
    if (!detail || !tagInput.trim()) return;
    const next = [...new Set([...detail.tags, ...tagInput.split(/[,，]/).map((s) => s.trim()).filter(Boolean)])];
    setTagInput('');
    await patchLocal({ tags: next });
  }

  async function removeTag(t: string) {
    if (!detail) return;
    await patchLocal({ tags: detail.tags.filter((x) => x !== t) });
  }

  const allModels = detail ? Object.entries(detail.models || {}).flatMap(([cat, arr]) => (arr || []).map((name) => ({ cat, name }))) : [];
  const boardIds = new Set((detail?.boards || []).map((b) => b.id));

  return (
    <aside className="detail-drawer" aria-label="图片详情">
      <div className="detail-head">
        <strong style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', fontSize: 13 }}>
          {detail?.name || '加载详情…'}
        </strong>
        <button type="button" className="btn btn-icon btn-sm" onClick={props.onClose} aria-label="关闭详情">
          <X size={14} />
        </button>
      </div>

      <div className="detail-scroll">
        {loading && !detail && <div style={{ color: 'var(--fg-muted)', padding: 16 }}>正在解析图片元数据…</div>}
        {error && <div style={{ color: 'var(--red)' }}>{error}</div>}
        {detail && (
          <>
            <div className="detail-preview" onClick={() => props.onOpenLightbox(detail.id)} title="点击打开极速灯箱 (Space)">
              <img src={apiUrl('file', { id: detail.id })} alt={detail.name} decoding="async" />
            </div>

            <div style={{ fontSize: 11.5, color: 'var(--fg-muted)' }}>
              {new Date(detail.mtime).toLocaleString('zh-CN', { hour12: false })} · {(detail.size / 1048576).toFixed(2)} MB
              {detail.width && detail.height ? ` · ${detail.width} × ${detail.height}` : ''}
            </div>

            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
              <button type="button" className="btn btn-primary btn-sm" onClick={() => props.onSendToAgent(detail.id)}>
                <Send size={13} /> 发给 Agent
              </button>
              <button type="button" className="btn btn-sm" onClick={() => props.onOpenLightbox(detail.id)}>
                <Maximize2 size={13} /> 灯箱
              </button>
              {detail.deletedAt == null ? (
                <>
                  <button
                    type="button"
                    className="btn btn-sm"
                    title="将该图的底模、LoRA、权重与采样参数导出为 kb/recipes/ 配方卡"
                    onClick={async () => {
                      try {
                        const res = await apiPost<{ id: string; path: string }>('recipes/export', { assetId: detail.id });
                        props.onNotify?.(`已导出配方卡 kb/recipes/${res.id}.yaml`);
                      } catch (e: any) {
                        props.onNotify?.(e.message, true);
                      }
                    }}
                  >
                    <BookmarkPlus size={13} /> 存配方
                  </button>
                  <button type="button" className="btn btn-sm" onClick={() => props.onReveal(detail.id)}>
                    <FolderOpen size={13} /> 定位
                  </button>
                  <button type="button" className="btn btn-danger btn-sm" onClick={() => props.onTrash(detail.id)}>
                    <Trash2 size={13} /> 回收站
                  </button>
                </>
              ) : (
                <button type="button" className="btn btn-primary btn-sm" onClick={() => props.onRestore(detail.id)}>
                  <RotateCcw size={13} /> 从回收站还原
                </button>
              )}
            </div>

            {/* Instant Triage Marks */}
            <div className="detail-section">
              <h4>快速标注（即时保存）</h4>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                <button
                  type="button"
                  className={`btn btn-sm${detail.favorite ? ' btn-soft' : ''}`}
                  onClick={() => void patchLocal({ favorite: !detail.favorite })}
                >
                  <Star size={13} fill={detail.favorite ? '#f59e0b' : 'none'} color={detail.favorite ? '#f59e0b' : 'currentColor'} />
                  {detail.favorite ? '已收藏' : '收藏'}
                </button>
                <div style={{ display: 'inline-flex', gap: 2 }}>
                  {[1, 2, 3, 4, 5].map((n) => (
                    <button
                      key={n}
                      type="button"
                      className="btn btn-icon btn-sm"
                      style={{ width: 24, height: 24 }}
                      onClick={() => void patchLocal({ rating: detail.rating === n ? 0 : n })}
                    >
                      <Star size={12} fill={n <= detail.rating ? '#f59e0b' : 'none'} color={n <= detail.rating ? '#f59e0b' : 'var(--fg-muted)'} />
                    </button>
                  ))}
                </div>
              </div>

              <div style={{ display: 'flex', gap: 4 }}>
                {(
                  [
                    ['approved', '通过'],
                    ['review', '待精修'],
                    ['rejected', '淘汰'],
                  ] as Array<[ReviewStatus, string]>
                ).map(([st, label]) => (
                  <button
                    key={st}
                    type="button"
                    className={`chip${detail.reviewStatus === st ? ' active' : ''}`}
                    onClick={() => void patchLocal({ reviewStatus: detail.reviewStatus === st ? 'none' : st })}
                  >
                    {label}
                  </button>
                ))}
              </div>

              {/* Tags */}
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 5 }}>
                {detail.tags.map((t) => (
                  <span key={t} className="chip" style={{ cursor: 'default' }}>
                    <span style={{ cursor: 'pointer' }} onClick={() => props.onFilterByTag(t)}>#{t}</span>
                    <X size={11} style={{ cursor: 'pointer' }} onClick={() => void removeTag(t)} />
                  </span>
                ))}
              </div>
              <form onSubmit={addTag} style={{ display: 'flex', gap: 4 }}>
                <input
                  value={tagInput}
                  onChange={(e) => setTagInput(e.target.value)}
                  placeholder="添加标签（逗号分隔）…"
                  style={{ flex: 1, height: 26, padding: '0 8px', borderRadius: 6, border: '1px solid var(--border)', background: 'var(--bg)', fontSize: 12 }}
                />
                <button type="submit" className="btn btn-sm"><Plus size={12} /></button>
              </form>

              {/* Boards */}
              {props.boards.length > 0 && (
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4 }}>
                  {props.boards.map((b) => {
                    const inside = boardIds.has(b.id);
                    return (
                      <button
                        key={b.id}
                        type="button"
                        className={`chip${inside ? ' active' : ''}`}
                        onClick={async () => {
                          await props.onBoardToggle(b.id, detail.id, inside);
                          setDetail((old) =>
                            old
                              ? {
                                  ...old,
                                  boards: inside
                                    ? old.boards.filter((x) => x.id !== b.id)
                                    : [...old.boards, { id: b.id, name: b.name, color: b.color }],
                                }
                              : old,
                          );
                        }}
                      >
                        <span className="color-dot" style={{ background: b.color }} />
                        {b.name}
                      </button>
                    );
                  })}
                </div>
              )}

              <textarea
                rows={2}
                value={noteDraft}
                onChange={(e) => setNoteDraft(e.target.value)}
                onBlur={() => {
                  if (noteDraft !== detail.note) void patchLocal({ note: noteDraft });
                }}
                placeholder="审图备注（失焦自动保存）…"
                style={{ width: '100%', padding: 7, borderRadius: 7, border: '1px solid var(--border)', background: 'var(--bg)', fontSize: 12, resize: 'vertical' }}
              />
            </div>

            {/* Prompts */}
            <div className="detail-section">
              <h4>
                <span>正向提示词 ({detail.positive.length})</span>
                {detail.positive && <CopyMini value={detail.positive} />}
              </h4>
              <pre className="prompt-box">{detail.positive || '（无正向提示词）'}</pre>
            </div>

            {detail.negative && (
              <div className="detail-section">
                <h4>
                  <span>负向提示词</span>
                  <CopyMini value={detail.negative} />
                </h4>
                <pre className="prompt-box">{detail.negative}</pre>
              </div>
            )}

            {/* Sampling Parameters */}
            <div className="detail-section">
              <h4>采样参数</h4>
              <div className="kv-grid">
                {[
                  ['Seed', detail.sampling?.seed],
                  ['Steps', detail.sampling?.steps],
                  ['CFG', detail.sampling?.cfg],
                  ['Sampler', detail.sampling?.samplerName],
                  ['Scheduler', detail.sampling?.scheduler],
                  ['Denoise', detail.sampling?.denoise],
                ].map(([k, v]) => (
                  <div key={String(k)} className="kv-cell">
                    <div className="kv-label">{k}</div>
                    <div className="kv-val">{v !== undefined && v !== null ? String(v) : '—'}</div>
                  </div>
                ))}
              </div>
            </div>

            {/* Bidirectional Models & LoRAs */}
            <div className="detail-section">
              <h4>模型与 LoRA（点击可筛选 / 查 KB）</h4>
              {allModels.length > 0 && (
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: 5 }}>
                  {allModels.map((m, idx) => (
                    <button
                      key={idx}
                      type="button"
                      className="clickable-pill"
                      title={`按模型筛选：${m.name}`}
                      onClick={() => props.onFilterByModel(m.name)}
                    >
                      <span className="badge" style={{ padding: '0 4px' }}>{m.cat}</span>
                      <span>{m.name}</span>
                    </button>
                  ))}
                </div>
              )}
              {detail.loras.length > 0 ? (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
                  {detail.loras.map((l, idx) => (
                    <div key={idx} style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
                      <button
                        type="button"
                        className="clickable-pill"
                        style={{ flex: 1 }}
                        title="按此 LoRA 筛选图库"
                        onClick={() => props.onFilterByLora(l.name)}
                      >
                        <Tag size={11} />
                        <span>{l.name}</span>
                        <span style={{ marginLeft: 'auto', opacity: 0.7, fontFamily: 'monospace' }}>
                          {l.strength ?? '?'}
                        </span>
                      </button>
                      <button
                        type="button"
                        className="btn btn-icon btn-sm"
                        style={{ width: 24, height: 24 }}
                        title="在 LoRA 知识库中查看档案"
                        onClick={() => props.onJumpToLoraKB(l.name)}
                      >
                        <ExternalLink size={11} />
                      </button>
                    </div>
                  ))}
                </div>
              ) : (
                <div style={{ fontSize: 12, color: 'var(--fg-muted)' }}>未使用 LoRA</div>
              )}
            </div>

            {/* Dual-Engine Interrogate & Direct ComfyUI Reuse */}
            {detail.deletedAt == null && (
              <div className="detail-section">
                <h4>
                  <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                    <Wand2 size={13} /> 双引擎提示词反推 & 快速复用
                  </span>
                </h4>
                <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                  <select
                    className="select-sm"
                    style={{ height: 26, flex: 1 }}
                    value={interrogateEngine}
                    onChange={(e) => setInterrogateEngine(e.target.value as 'wd14' | 'florence2')}
                  >
                    <option value="wd14">WD14 标签反推（CPU 离线）</option>
                    <option value="florence2">Florence-2 自然语言（ComfyUI GPU）</option>
                  </select>
                  <button
                    type="button"
                    className="btn btn-primary btn-sm"
                    disabled={interrogating}
                    onClick={async () => {
                      setInterrogating(true);
                      try {
                        const res = await apiPost<{ engine: string; text: string; elapsedSec: number }>('interrogate/run', {
                          id: detail.id,
                          engine: interrogateEngine,
                        });
                        setDetail((old) =>
                          old
                            ? {
                                ...old,
                                wd14Text: res.engine === 'wd14' ? res.text : old.wd14Text,
                                florenceText: res.engine === 'florence2' ? res.text : old.florenceText,
                              }
                            : old,
                        );
                        props.onNotify?.(`${res.engine === 'wd14' ? 'WD14' : 'Florence-2'} 反推完成 (${res.elapsedSec}s)`);
                      } catch (e: any) {
                        props.onNotify?.(e.message, true);
                      } finally {
                        setInterrogating(false);
                      }
                    }}
                  >
                    {interrogating ? '反推中…' : '开始反推'}
                  </button>
                </div>

                {detail.wd14Text && (
                  <div>
                    <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 11, color: 'var(--fg-muted)', marginBottom: 3 }}>
                      <span>WD14 反推结果</span>
                      <CopyMini value={detail.wd14Text} />
                    </div>
                    <pre className="prompt-box" style={{ maxHeight: 110, fontSize: 11 }}>{detail.wd14Text}</pre>
                  </div>
                )}
                {detail.florenceText && (
                  <div>
                    <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 11, color: 'var(--fg-muted)', marginBottom: 3 }}>
                      <span>Florence-2 自然语言描述</span>
                      <CopyMini value={detail.florenceText} />
                    </div>
                    <pre className="prompt-box" style={{ maxHeight: 110, fontSize: 11 }}>{detail.florenceText}</pre>
                  </div>
                )}

                {!reuseDraft ? (
                  <button
                    type="button"
                    className="btn btn-sm"
                    disabled={!detail.hasMetadata}
                    onClick={async () => {
                      try {
                        const d = await apiPost<typeof reuseDraft>('reuse/prepare', { id: detail.id });
                        setReuseDraft(d);
                        setReuseValues({});
                      } catch (e: any) {
                        props.onNotify?.(e.message, true);
                      }
                    }}
                  >
                    <Play size={12} /> 微调参数并直连 ComfyUI 重跑
                  </button>
                ) : (
                  <div style={{ padding: 10, borderRadius: 8, background: 'var(--bg)', border: '1px solid var(--border)', display: 'flex', flexDirection: 'column', gap: 8 }}>
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                      <strong style={{ fontSize: 12 }}>微调参数直连提交</strong>
                      <div style={{ display: 'flex', gap: 4 }}>
                        <button
                          type="button"
                          className="btn btn-sm"
                          onClick={() => {
                            const seedField = reuseDraft.fields.find((f) => f.isSeed);
                            if (seedField) {
                              const rand = Math.floor(Math.random() * 900000000000) + 1000;
                              setReuseValues((v) => ({ ...v, [`${seedField.node}:${seedField.key}`]: rand }));
                            }
                          }}
                        >
                          <Dices size={12} /> 随机 Seed
                        </button>
                        <button type="button" className="btn btn-sm" onClick={() => setReuseDraft(null)}>收起</button>
                      </div>
                    </div>
                    {reuseDraft.fields.slice(0, 10).map((f) => {
                      const k = `${f.node}:${f.key}`;
                      const val = k in reuseValues ? reuseValues[k] : f.value;
                      return (
                        <label key={k} style={{ display: 'flex', flexDirection: 'column', gap: 3, fontSize: 11 }}>
                          <span style={{ color: 'var(--fg-muted)' }}>{f.label}</span>
                          {f.multiline ? (
                            <textarea
                              rows={3}
                              value={String(val)}
                              onChange={(e) => setReuseValues((old) => ({ ...old, [k]: e.target.value }))}
                              style={{ padding: 6, borderRadius: 6, border: '1px solid var(--border)', background: 'var(--bg-elev)', fontSize: 11.5 }}
                            />
                          ) : (
                            <input
                              type={f.type === 'number' ? 'number' : 'text'}
                              step="any"
                              value={String(val)}
                              onChange={(e) => setReuseValues((old) => ({ ...old, [k]: e.target.value }))}
                              style={{ height: 26, padding: '0 7px', borderRadius: 6, border: '1px solid var(--border)', background: 'var(--bg-elev)', fontSize: 11.5 }}
                            />
                          )}
                        </label>
                      );
                    })}
                    <button
                      type="button"
                      className="btn btn-primary btn-sm"
                      disabled={reuseBusy}
                      onClick={async () => {
                        setReuseBusy(true);
                        try {
                          const edits = Object.entries(reuseValues).map(([k, value]) => {
                            const [node, key] = k.split(':');
                            return { node, key, value };
                          });
                          const res = await apiPost<{ promptId: string }>('reuse/submit', { draftId: reuseDraft.draftId, edits });
                          props.onNotify?.(`已提交至 ComfyUI 队列 (${res.promptId.slice(0, 8)})`);
                        } catch (e: any) {
                          props.onNotify?.(e.message, true);
                        } finally {
                          setReuseBusy(false);
                        }
                      }}
                    >
                      <Play size={12} /> {reuseBusy ? '提交中…' : '提交到 ComfyUI 生成'}
                    </button>
                  </div>
                )}
              </div>
            )}

            {/* Raw JSON */}
            <div className="detail-section">
              <h4>原始 ComfyUI 数据</h4>
              <div style={{ display: 'flex', gap: 6 }}>
                <button
                  type="button"
                  className={`btn btn-sm${rawKind === 'prompt' ? ' btn-soft' : ''}`}
                  onClick={() => setRawKind(rawKind === 'prompt' ? '' : 'prompt')}
                >
                  API Prompt JSON
                </button>
                <button
                  type="button"
                  className={`btn btn-sm${rawKind === 'workflow' ? ' btn-soft' : ''}`}
                  onClick={() => setRawKind(rawKind === 'workflow' ? '' : 'workflow')}
                >
                  UI Workflow JSON
                </button>
                {rawBody && <CopyMini value={rawBody} label="复制 JSON" />}
              </div>
              {rawBody && <pre className="prompt-box" style={{ maxHeight: 260, fontSize: 11 }}>{rawBody}</pre>}
              <div style={{ fontSize: 11, color: 'var(--fg-muted)', wordBreak: 'break-all' }}>{detail.path}</div>
            </div>
          </>
        )}
      </div>
    </aside>
  );
}
