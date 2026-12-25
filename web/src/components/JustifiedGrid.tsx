import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Check, Star } from 'lucide-react';
import { apiUrl } from '../api';
import type { AssetItem } from '../types';

interface JustifiedGridProps {
  items: AssetItem[];
  layout: 'justified' | 'card';
  rowHeight: number;
  selectedIds: Set<string>;
  activeId: string;
  scrollTarget?: { id: string; seq: number } | null;
  hasMore: boolean;
  loading: boolean;
  onSelect: (id: string) => void;
  onOpenLightbox: (id: string) => void;
  onTogglePick: (id: string, shiftKey: boolean) => void;
  onQuickFavorite: (item: AssetItem) => void;
  onQuickRate: (item: AssetItem, rating: number) => void;
  onExpandStack?: (stackKey: string) => void;
  onLoadMore: () => void;
}

interface ComputedRow {
  top: number;
  height: number;
  items: Array<{ item: AssetItem; width: number }>;
}

const GAP = 10;

export function JustifiedGrid(props: JustifiedGridProps) {
  const scrollRef = useRef<HTMLDivElement>(null);
  const [containerWidth, setContainerWidth] = useState(900);
  const [scrollTop, setScrollTop] = useState(0);
  const [viewportHeight, setViewportHeight] = useState(700);

  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const ro = new ResizeObserver(() => {
      setContainerWidth(Math.max(240, el.clientWidth - 28));
      setViewportHeight(el.clientHeight || 700);
    });
    ro.observe(el);
    setContainerWidth(Math.max(240, el.clientWidth - 28));
    setViewportHeight(el.clientHeight || 700);
    return () => ro.disconnect();
  }, []);

  const { rows, totalHeight } = useMemo(() => {
    if (props.layout !== 'justified') return { rows: [] as ComputedRow[], totalHeight: 0 };
    const result: ComputedRow[] = [];
    let currentRow: Array<{ item: AssetItem; ar: number }> = [];
    let arSum = 0;
    let y = 0;
    const targetH = props.rowHeight;

    const flush = (isLast: boolean) => {
      if (!currentRow.length) return;
      const availW = containerWidth - GAP * (currentRow.length - 1);
      const naturalH = availW / Math.max(0.1, arSum);
      const h = isLast ? Math.min(targetH, naturalH) : Math.max(110, Math.min(targetH * 1.45, naturalH));
      result.push({
        top: y,
        height: h,
        items: currentRow.map((r) => ({ item: r.item, width: Math.max(60, Math.round(h * r.ar)) })),
      });
      y += h + GAP;
      currentRow = [];
      arSum = 0;
    };

    for (const item of props.items) {
      const ar = Math.max(0.45, Math.min(2.6, item.aspectRatio || (item.w && item.h ? item.w / item.h : 1)));
      currentRow.push({ item, ar });
      arSum += ar;
      if (arSum * targetH + GAP * (currentRow.length - 1) >= containerWidth) {
        flush(false);
      }
    }
    flush(true);
    return { rows: result, totalHeight: y };
  }, [props.items, props.layout, props.rowHeight, containerWidth]);

  // Smoothly scroll to the targeted asset when jumping from LoRA KB / Workflows
  const lastScrolledSeq = useRef(0);
  useEffect(() => {
    const target = props.scrollTarget;
    const scroller = scrollRef.current;
    if (!target || !target.id || !scroller || target.seq === lastScrolledSeq.current) return;
    if (!props.items.some((it) => it.id === target.id)) return;

    lastScrolledSeq.current = target.seq;
    if (props.layout === 'justified') {
      const hitRow = rows.find((r) => r.items.some((cell) => cell.item.id === target.id));
      if (hitRow) {
        const destTop = Math.max(0, hitRow.top - Math.max(60, (scroller.clientHeight - hitRow.height) / 2));
        scroller.scrollTo({ top: destTop, behavior: 'smooth' });
        setScrollTop(destTop);
      }
    } else {
      requestAnimationFrame(() => {
        const el = scroller.querySelector<HTMLElement>(`[data-asset-id="${CSS.escape(target.id)}"]`);
        el?.scrollIntoView({ block: 'center', behavior: 'smooth' });
      });
    }
  }, [props.scrollTarget, props.items, props.layout, rows]);

  function onScroll(e: React.UIEvent<HTMLDivElement>) {
    const el = e.currentTarget;
    setScrollTop(el.scrollTop);
    if (props.hasMore && !props.loading && el.scrollTop + el.clientHeight > el.scrollHeight - 600) {
      props.onLoadMore();
    }
  }

  // Virtualized window for justified rows (overscan 500px)
  const visibleRows = useMemo(() => {
    if (props.layout !== 'justified') return [];
    const minTop = scrollTop - 500;
    const maxBottom = scrollTop + viewportHeight + 500;
    return rows.filter((r) => r.top + r.height >= minTop && r.top <= maxBottom);
  }, [rows, scrollTop, viewportHeight, props.layout]);

  function renderStatusBadge(item: AssetItem) {
    if (item.reviewStatus === 'approved') return <span className="status-pill status-approved">通过</span>;
    if (item.reviewStatus === 'review') return <span className="status-pill status-review">待修</span>;
    if (item.reviewStatus === 'rejected') return <span className="status-pill status-rejected">淘汰</span>;
    return null;
  }

  return (
    <div ref={scrollRef} className="grid-scroll" onScroll={onScroll}>
      {props.items.length === 0 && !props.loading ? (
        <div style={{ textAlign: 'center', padding: '72px 20px', color: 'var(--fg-muted)' }}>
          <div style={{ fontSize: 15, fontWeight: 600, color: 'var(--fg)', marginBottom: 6 }}>没有匹配的图片</div>
          <div style={{ fontSize: 12 }}>试试调整关键词、搜索语法（如 model:krea2 ratio:portrait）或切换左侧视图</div>
        </div>
      ) : props.layout === 'justified' ? (
        <div className="justified-canvas" style={{ height: totalHeight }}>
          {visibleRows.map((row) => (
            <div
              key={row.top}
              className="justified-row"
              style={{ top: row.top, height: row.height }}
            >
              {row.items.map(({ item, width }) => {
                const isSel = props.selectedIds.has(item.id);
                const isAct = props.activeId === item.id;
                const pinnedTop = isSel || item.reviewStatus !== 'none';
                const pinnedBottom = item.favorite || item.rating > 0;
                return (
                  <div
                    key={item.id}
                    data-asset-id={item.id}
                    className={`tile${isSel ? ' selected' : ''}${isAct ? ' active tile-focused' : ''}`}
                    style={{ width, height: row.height }}
                    onClick={(e) => {
                      if (e.shiftKey || e.ctrlKey || e.metaKey) {
                        props.onTogglePick(item.id, e.shiftKey);
                      } else {
                        props.onSelect(item.id);
                      }
                    }}
                    onDoubleClick={() => props.onOpenLightbox(item.id)}
                  >
                    <img
                      src={apiUrl('thumb', { id: item.id, v: item.mtime })}
                      alt={item.name}
                      loading="lazy"
                      decoding="async"
                    />
                    <div className={`tile-overlay-top${pinnedTop ? ' pinned' : ''}`}>
                      <button
                        type="button"
                        className="tile-check"
                        aria-label={`选择 ${item.name}`}
                        onClick={(e) => {
                          e.stopPropagation();
                          props.onTogglePick(item.id, e.shiftKey);
                        }}
                      >
                        {isSel && <Check size={14} strokeWidth={3} />}
                      </button>
                      <div className="tile-badges">
                        {(item.stackCount || 1) > 1 && item.stackKey && props.onExpandStack && (
                          <button
                            type="button"
                            className="status-pill"
                            style={{ background: 'rgba(59,130,246,0.9)', color: '#fff', border: 0, cursor: 'pointer' }}
                            title={`同配方抽卡折叠了 ${item.stackCount} 张，点击展开查看全部`}
                            onClick={(e) => {
                              e.stopPropagation();
                              props.onExpandStack?.(item.stackKey!);
                            }}
                          >
                            ×{item.stackCount} 叠
                          </button>
                        )}
                        {renderStatusBadge(item)}
                      </div>
                    </div>
                    <div className={`tile-overlay-bottom${pinnedBottom ? ' pinned' : ''}`}>
                      <div className="tile-stars" onClick={(e) => e.stopPropagation()}>
                        {[1, 2, 3, 4, 5].map((n) => (
                          <button
                            key={n}
                            type="button"
                            className="tile-star-btn"
                            title={`评 ${n} 星`}
                            onClick={() => props.onQuickRate(item, item.rating === n ? 0 : n)}
                          >
                            <Star
                              size={12}
                              fill={n <= item.rating ? '#fbbf24' : 'none'}
                              color={n <= item.rating ? '#fbbf24' : 'rgba(255,255,255,0.5)'}
                            />
                          </button>
                        ))}
                      </div>
                      {item.palette?.hex?.length ? (
                        <div style={{ display: 'inline-flex', gap: 2 }}>
                          {item.palette.hex.slice(0, 3).map((hex, i) => (
                            <span key={i} style={{ width: 8, height: 8, borderRadius: '50%', background: hex, border: '1px solid rgba(255,255,255,0.45)' }} />
                          ))}
                        </div>
                      ) : null}
                      <button
                        type="button"
                        className="tile-star-btn"
                        title={item.favorite ? '取消收藏' : '收藏'}
                        onClick={(e) => {
                          e.stopPropagation();
                          props.onQuickFavorite(item);
                        }}
                      >
                        <Star
                          size={14}
                          fill={item.favorite ? '#f59e0b' : 'none'}
                          color={item.favorite ? '#f59e0b' : '#fff'}
                        />
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          ))}
        </div>
      ) : (
        <div className="card-grid">
          {props.items.map((item) => {
            const isSel = props.selectedIds.has(item.id);
            const isAct = props.activeId === item.id;
            return (
              <div
                key={item.id}
                data-asset-id={item.id}
                className={`card-tile${isSel ? ' selected' : ''}${isAct ? ' active tile-focused' : ''}`}
                onClick={(e) => {
                  if (e.shiftKey || e.ctrlKey || e.metaKey) props.onTogglePick(item.id, e.shiftKey);
                  else props.onSelect(item.id);
                }}
                onDoubleClick={() => props.onOpenLightbox(item.id)}
              >
                <div className="card-media">
                  <img src={apiUrl('thumb', { id: item.id, v: item.mtime })} alt={item.name} loading="lazy" decoding="async" />
                  <div className={`tile-overlay-top${isSel || item.reviewStatus !== 'none' ? ' pinned' : ''}`}>
                    <button
                      type="button"
                      className="tile-check"
                      onClick={(e) => { e.stopPropagation(); props.onTogglePick(item.id, e.shiftKey); }}
                    >
                      {isSel && <Check size={14} strokeWidth={3} />}
                    </button>
                    <div className="tile-badges">{renderStatusBadge(item)}</div>
                  </div>
                </div>
                <div className="card-body">
                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6 }}>
                    <div className="card-title" title={item.name}>{item.name}</div>
                    <button
                      type="button"
                      className="tile-star-btn"
                      onClick={(e) => { e.stopPropagation(); props.onQuickFavorite(item); }}
                    >
                      <Star size={14} fill={item.favorite ? '#f59e0b' : 'none'} color={item.favorite ? '#f59e0b' : 'var(--fg-muted)'} />
                    </button>
                  </div>
                  <div className="card-excerpt">{item.excerpt || (item.hasMeta ? '含 ComfyUI 参数' : '无元数据')}</div>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {props.hasMore && (
        <div style={{ display: 'flex', justifyContent: 'center', padding: '18px 0 60px' }}>
          <button type="button" className="btn" disabled={props.loading} onClick={props.onLoadMore}>
            {props.loading ? '加载中…' : `加载更多（已显示 ${props.items.length} 张）`}
          </button>
        </div>
      )}
    </div>
  );
}
