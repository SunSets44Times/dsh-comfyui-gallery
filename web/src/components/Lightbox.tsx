import React, { useEffect, useRef, useState } from 'react';
import {
  X,
  ChevronLeft,
  ChevronRight,
  Star,
  CheckCircle2,
  Clock,
  XCircle,
  Trash2,
  Info,
  Send,
  FolderOpen,
  ZoomIn,
  ZoomOut,
  RotateCcw,
  FastForward,
} from 'lucide-react';
import { apiGet, apiUrl } from '../api';
import type { AssetDetail, AssetItem, ReviewStatus } from '../types';

interface LightboxProps {
  items: AssetItem[];
  currentId: string;
  onChangeId: (id: string) => void;
  onClose: () => void;
  onMark: (id: string, patch: { favorite?: boolean; rating?: number; reviewStatus?: ReviewStatus }) => Promise<void>;
  onTrash: (id: string) => Promise<void>;
  onSendToAgent: (id: string) => Promise<void>;
  onReveal: (id: string) => Promise<void>;
}

export function Lightbox(props: LightboxProps) {
  const idx = props.items.findIndex((i) => i.id === props.currentId);
  const [fallbackItem, setFallbackItem] = useState<AssetItem | null>(null);
  const current: AssetItem | null = idx >= 0 ? props.items[idx] : fallbackItem?.id === props.currentId ? fallbackItem : null;
  const [zoom, setZoom] = useState(1);
  const [pan, setPan] = useState({ x: 0, y: 0 });
  const [dragging, setDragging] = useState(false);
  const dragStart = useRef({ x: 0, y: 0, px: 0, py: 0 });
  const [showHud, setShowHud] = useState(false);
  const [autoAdvance, setAutoAdvance] = useState(false);
  const [detail, setDetail] = useState<AssetDetail | null>(null);

  useEffect(() => {
    setZoom(1);
    setPan({ x: 0, y: 0 });
    if (idx >= 0 || !props.currentId) return;
    const ctrl = new AbortController();
    apiGet<AssetDetail>('item', { id: props.currentId }, ctrl.signal)
      .then((d) => {
        setDetail(d);
        setFallbackItem({
          id: d.id,
          name: d.name,
          dir: d.dir,
          sub: d.sub,
          size: d.size,
          mtime: d.mtime,
          w: d.width || 1024,
          h: d.height || 1024,
          aspectRatio: d.aspectRatio || 1,
          hasMeta: d.hasMetadata,
          excerpt: d.positive.slice(0, 120),
          favorite: d.favorite,
          rating: d.rating,
          reviewStatus: d.reviewStatus,
          tags: d.tags,
          boards: d.boards.map((b) => b.id),
        });
      })
      .catch(() => {});
    return () => ctrl.abort();
  }, [props.currentId, idx]);

  useEffect(() => {
    if (!showHud || !props.currentId) return;
    const ctrl = new AbortController();
    apiGet<AssetDetail>('item', { id: props.currentId }, ctrl.signal)
      .then(setDetail)
      .catch(() => {});
    return () => ctrl.abort();
  }, [showHud, props.currentId]);

  function step(delta: number) {
    const next = idx + delta;
    if (next >= 0 && next < props.items.length) {
      props.onChangeId(props.items[next].id);
    }
  }

  async function actAndMaybeAdvance(fn: () => Promise<void>) {
    await fn();
    if (autoAdvance && idx >= 0 && idx < props.items.length - 1) {
      props.onChangeId(props.items[idx + 1].id);
    }
  }

  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      if (e.key === 'Escape' || e.key === ' ') {
        e.preventDefault();
        props.onClose();
        return;
      }
      if (e.key === 'ArrowLeft') { e.preventDefault(); step(-1); return; }
      if (e.key === 'ArrowRight') { e.preventDefault(); step(1); return; }
      if (e.key === 'i' || e.key === 'I') { e.preventDefault(); setShowHud((v) => !v); return; }
      if (e.key === '+' || e.key === '=') { e.preventDefault(); setZoom((z) => Math.min(6, +(z + 0.5).toFixed(2))); return; }
      if (e.key === '-') { e.preventDefault(); setZoom((z) => Math.max(1, +(z - 0.5).toFixed(2))); return; }
      if (e.key === '0') {
        if (zoom > 1) { setZoom(1); setPan({ x: 0, y: 0 }); }
        else if (current) void actAndMaybeAdvance(() => props.onMark(current.id, { rating: 0 }));
        return;
      }
      if (!current) return;
      if (/^[1-5]$/.test(e.key)) {
        e.preventDefault();
        const r = Number(e.key);
        void actAndMaybeAdvance(() => props.onMark(current.id, { rating: current.rating === r ? 0 : r }));
        return;
      }
      if (e.key === 'f' || e.key === 'F') {
        e.preventDefault();
        void actAndMaybeAdvance(() => props.onMark(current.id, { favorite: !current.favorite }));
        return;
      }
      if (e.key === 'a' || e.key === 'A') {
        e.preventDefault();
        void actAndMaybeAdvance(() =>
          props.onMark(current.id, { reviewStatus: current.reviewStatus === 'approved' ? 'none' : 'approved' }),
        );
        return;
      }
      if (e.key === 'r' || e.key === 'R') {
        e.preventDefault();
        void actAndMaybeAdvance(() =>
          props.onMark(current.id, { reviewStatus: current.reviewStatus === 'review' ? 'none' : 'review' }),
        );
        return;
      }
      if (e.key === 'x' || e.key === 'X') {
        e.preventDefault();
        void actAndMaybeAdvance(() =>
          props.onMark(current.id, { reviewStatus: current.reviewStatus === 'rejected' ? 'none' : 'rejected' }),
        );
        return;
      }
      if (e.key === 'Delete' || e.key === 'Backspace') {
        e.preventDefault();
        const nextId = props.items[idx + 1]?.id || props.items[idx - 1]?.id || '';
        void props.onTrash(current.id).then(() => {
          if (nextId) props.onChangeId(nextId);
          else props.onClose();
        });
      }
    }
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [idx, current, zoom, autoAdvance, props.items]);

  if (!current) return null;

  function onWheel(e: React.WheelEvent) {
    e.preventDefault();
    const factor = e.deltaY < 0 ? 1.18 : 0.85;
    setZoom((z) => {
      const next = Math.max(1, Math.min(6, +(z * factor).toFixed(2)));
      if (next === 1) setPan({ x: 0, y: 0 });
      return next;
    });
  }

  function onMouseDown(e: React.MouseEvent) {
    if (zoom <= 1) return;
    setDragging(true);
    dragStart.current = { x: e.clientX, y: e.clientY, px: pan.x, py: pan.y };
  }

  function onMouseMove(e: React.MouseEvent) {
    if (!dragging) return;
    setPan({
      x: dragStart.current.px + (e.clientX - dragStart.current.x),
      y: dragStart.current.py + (e.clientY - dragStart.current.y),
    });
  }

  return (
    <div className="lightbox-backdrop" role="dialog" aria-modal="true" aria-label={`灯箱预览 ${current.name}`}>
      <div className="lightbox-top">
        <div style={{ display: 'flex', alignItems: 'center', gap: 10, minWidth: 0 }}>
          <strong style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{current.name}</strong>
          <span style={{ opacity: 0.65, fontSize: 12 }}>
            {idx + 1} / {props.items.length} · {current.w}×{current.h}
          </span>
        </div>
        <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
          <button
            type="button"
            className={`lb-btn${autoAdvance ? ' active' : ''}`}
            title="开启后：评分 / 收藏 / 审核打标后自动跳到下一张"
            onClick={() => setAutoAdvance((v) => !v)}
          >
            <FastForward size={14} /> 自动下一张
          </button>
          <button type="button" className="lb-btn" onClick={() => setZoom((z) => Math.max(1, +(z - 0.5).toFixed(2)))}>
            <ZoomOut size={14} />
          </button>
          <span style={{ fontSize: 12, minWidth: 42, textAlign: 'center' }}>{Math.round(zoom * 100)}%</span>
          <button type="button" className="lb-btn" onClick={() => setZoom((z) => Math.min(6, +(z + 0.5).toFixed(2)))}>
            <ZoomIn size={14} />
          </button>
          {zoom > 1 && (
            <button type="button" className="lb-btn" onClick={() => { setZoom(1); setPan({ x: 0, y: 0 }); }}>
              <RotateCcw size={14} />
            </button>
          )}
          <button type="button" className={`lb-btn${showHud ? ' active' : ''}`} onClick={() => setShowHud((v) => !v)}>
            <Info size={14} /> 参数 <span className="kbd">I</span>
          </button>
          <button type="button" className="lb-btn" onClick={() => props.onSendToAgent(current.id)}>
            <Send size={14} /> 发给 Agent
          </button>
          <button type="button" className="lb-btn" onClick={props.onClose}>
            <X size={15} /> <span className="kbd">Esc</span>
          </button>
        </div>
      </div>

      <div
        className="lightbox-stage"
        style={{ cursor: zoom > 1 ? (dragging ? 'grabbing' : 'grab') : 'zoom-in' }}
        onWheel={onWheel}
        onMouseDown={onMouseDown}
        onMouseMove={onMouseMove}
        onMouseUp={() => setDragging(false)}
        onMouseLeave={() => setDragging(false)}
        onDoubleClick={() => {
          if (zoom > 1) { setZoom(1); setPan({ x: 0, y: 0 }); }
          else setZoom(2);
        }}
      >
        <img
          src={apiUrl('file', { id: current.id })}
          alt={current.name}
          style={{ transform: `translate(${pan.x}px, ${pan.y}px) scale(${zoom})` }}
        />

        {idx > 0 && (
          <button type="button" className="lightbox-nav-btn prev" onClick={(e) => { e.stopPropagation(); step(-1); }}>
            <ChevronLeft size={24} />
          </button>
        )}
        {idx < props.items.length - 1 && (
          <button type="button" className="lightbox-nav-btn next" onClick={(e) => { e.stopPropagation(); step(1); }}>
            <ChevronRight size={24} />
          </button>
        )}

        {showHud && (
          <div className="lightbox-hud" onClick={(e) => e.stopPropagation()}>
            <div style={{ fontWeight: 700, fontSize: 13 }}>参数浮层</div>
            {detail ? (
              <>
                <div style={{ opacity: 0.75 }}>
                  Sampler: {detail.sampling?.samplerName || '-'} · Steps: {detail.sampling?.steps ?? '-'} · CFG: {detail.sampling?.cfg ?? '-'} · Seed: {detail.sampling?.seed ?? '-'}
                </div>
                {Object.values(detail.models || {}).flat().length > 0 && (
                  <div>
                    <div style={{ opacity: 0.65, marginBottom: 3 }}>模型</div>
                    <div>{Object.values(detail.models || {}).flat().join(' / ')}</div>
                  </div>
                )}
                {detail.loras?.length > 0 && (
                  <div>
                    <div style={{ opacity: 0.65, marginBottom: 3 }}>LoRA ({detail.loras.length})</div>
                    {detail.loras.map((l, i) => (
                      <div key={i} style={{ fontFamily: 'monospace', fontSize: 11 }}>
                        • {l.name} ({l.strength ?? '?'})
                      </div>
                    ))}
                  </div>
                )}
                <div>
                  <div style={{ opacity: 0.65, marginBottom: 3 }}>正向提示词</div>
                  <div style={{ whiteSpace: 'pre-wrap', wordBreak: 'break-word', fontFamily: 'monospace', fontSize: 11.5, lineHeight: 1.5 }}>
                    {detail.positive || '（无）'}
                  </div>
                </div>
              </>
            ) : (
              <div style={{ opacity: 0.65 }}>读取元数据中…</div>
            )}
          </div>
        )}
      </div>

      <div className="lightbox-bottom">
        <button
          type="button"
          className={`lb-btn${current.favorite ? ' active' : ''}`}
          onClick={() => void actAndMaybeAdvance(() => props.onMark(current.id, { favorite: !current.favorite }))}
        >
          <Star size={14} fill={current.favorite ? '#fbbf24' : 'none'} color={current.favorite ? '#fbbf24' : '#fff'} />
          收藏 <span className="kbd">F</span>
        </button>

        <div style={{ display: 'inline-flex', alignItems: 'center', gap: 2, padding: '0 6px' }}>
          {[1, 2, 3, 4, 5].map((n) => (
            <button
              key={n}
              type="button"
              className="lb-btn"
              style={{ width: 28, padding: 0, justifyContent: 'center' }}
              title={`评 ${n} 星`}
              onClick={() => void actAndMaybeAdvance(() => props.onMark(current.id, { rating: current.rating === n ? 0 : n }))}
            >
              <Star size={13} fill={n <= current.rating ? '#fbbf24' : 'none'} color={n <= current.rating ? '#fbbf24' : '#fff'} />
            </button>
          ))}
          <span className="kbd" style={{ marginLeft: 4 }}>1-5</span>
        </div>

        <button
          type="button"
          className={`lb-btn${current.reviewStatus === 'approved' ? ' active' : ''}`}
          onClick={() =>
            void actAndMaybeAdvance(() =>
              props.onMark(current.id, { reviewStatus: current.reviewStatus === 'approved' ? 'none' : 'approved' }),
            )
          }
        >
          <CheckCircle2 size={14} color="#4ade80" /> 通过 <span className="kbd">A</span>
        </button>
        <button
          type="button"
          className={`lb-btn${current.reviewStatus === 'review' ? ' active' : ''}`}
          onClick={() =>
            void actAndMaybeAdvance(() =>
              props.onMark(current.id, { reviewStatus: current.reviewStatus === 'review' ? 'none' : 'review' }),
            )
          }
        >
          <Clock size={14} color="#fbbf24" /> 待修 <span className="kbd">R</span>
        </button>
        <button
          type="button"
          className={`lb-btn${current.reviewStatus === 'rejected' ? ' active' : ''}`}
          onClick={() =>
            void actAndMaybeAdvance(() =>
              props.onMark(current.id, { reviewStatus: current.reviewStatus === 'rejected' ? 'none' : 'rejected' }),
            )
          }
        >
          <XCircle size={14} color="#f87171" /> 淘汰 <span className="kbd">X</span>
        </button>

        <button type="button" className="lb-btn" onClick={() => props.onReveal(current.id)}>
          <FolderOpen size={14} /> 定位文件
        </button>
        <button
          type="button"
          className="lb-btn"
          style={{ borderColor: 'rgba(248,113,113,0.45)', color: '#fca5a5' }}
          onClick={() => {
            const nextId = props.items[idx + 1]?.id || props.items[idx - 1]?.id || '';
            void props.onTrash(current.id).then(() => {
              if (nextId) props.onChangeId(nextId);
              else props.onClose();
            });
          }}
        >
          <Trash2 size={14} /> 回收站 <span className="kbd">Del</span>
        </button>
      </div>
    </div>
  );
}
