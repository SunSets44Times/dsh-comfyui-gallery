import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  Search,
  X,
  RefreshCw,
  LayoutGrid,
  Grid,
  Send,
  Columns,
  Trash2,
  RotateCcw,
  Star,
  CheckCircle2,
  ExternalLink,
  Images,
  Sparkles,
  Box,
  Database,
  Sun,
  Moon,
  GitBranch,
  BarChart3,
  Calendar,
  Layers,
} from 'lucide-react';
import {
  apiGet,
  apiPost,
  apiUrl,
  attachAssetsToAgent,
  attachCompareDiffToAgent,
  attachLoraToAgent,
  attachModelToAgent,
  getStandaloneUrl,
  initMcpBridge,
} from './api';
import { Sidebar } from './components/Sidebar';
import { JustifiedGrid } from './components/JustifiedGrid';
import { DetailDrawer } from './components/DetailDrawer';
import { Lightbox } from './components/Lightbox';
import { CompareView } from './components/CompareView';
import { LoraKBPanel, ModelsInventoryPanel } from './components/AssetsPanels';
import { WorkflowsPanel } from './components/WorkflowsPanel';
import { AnalyticsPanel } from './components/AnalyticsPanel';
import { CalendarHeatmap } from './components/CalendarHeatmap';
import { LiveQueueBar } from './components/LiveQueueBar';
import type {
  AssetDetail,
  AssetItem,
  ComfyLiveStatus,
  DirNode,
  Facets,
  LoraDetailCard,
  ModelInventoryItem,
  ReviewStatus,
} from './types';

type Tab = 'gallery' | 'workflows' | 'loras' | 'models' | 'analytics' | 'compare';

interface ToastState {
  message: string;
  isError?: boolean;
  undoIds?: string[];
}

const COLOR_SWATCHES: Array<{ key: string; label: string; color: string }> = [
  { key: 'red', label: '红', color: '#ef4444' },
  { key: 'orange', label: '橙', color: '#f97316' },
  { key: 'yellow', label: '黄', color: '#eab308' },
  { key: 'green', label: '绿', color: '#22c55e' },
  { key: 'cyan', label: '青', color: '#06b6d4' },
  { key: 'blue', label: '蓝', color: '#3b82f6' },
  { key: 'purple', label: '紫', color: '#a855f7' },
  { key: 'neutral', label: '灰', color: '#6b7280' },
];

function dayRangeMs(isoDay: string): { from?: number; to?: number } {
  if (!isoDay) return {};
  const [y, m, d] = isoDay.split('-').map(Number);
  if (!y || !m || !d) return {};
  const from = new Date(y, m - 1, d, 0, 0, 0, 0).getTime();
  const to = new Date(y, m - 1, d, 23, 59, 59, 999).getTime();
  return { from, to };
}

export function App() {
  const [tab, setTab] = useState<Tab>('gallery');
  const [searchInput, setSearchInput] = useState('');
  const [query, setQuery] = useState('');
  const [activeDir, setActiveDir] = useState('');
  const [activeBoard, setActiveBoard] = useState('');
  const [favoriteOnly, setFavoriteOnly] = useState(false);
  const [minRating, setMinRating] = useState(0);
  const [reviewStatus, setReviewStatus] = useState<ReviewStatus | ''>('');
  const [ratio, setRatio] = useState('');
  const [colorBucket, setColorBucket] = useState('');
  const [selectedDay, setSelectedDay] = useState('');
  const [showCalendar, setShowCalendar] = useState(false);
  const [stackMode, setStackMode] = useState(false);
  const [expandedStackKey, setExpandedStackKey] = useState('');
  const [activeUiSig, setActiveUiSig] = useState('');
  const pendingLocateRef = useRef('');
  const [scrollTarget, setScrollTarget] = useState<{ id: string; seq: number } | null>(null);
  const scrollSeqRef = useRef(1);
  const [sort, setSort] = useState('desc');
  const [trashedMode, setTrashedMode] = useState(false);
  const [layout, setLayout] = useState<'justified' | 'card'>(() => {
    try { return (localStorage.getItem('cg2-layout') as 'justified' | 'card') || 'justified'; } catch { return 'justified'; }
  });
  const [rowHeight, setRowHeight] = useState(215);

  const [items, setItems] = useState<AssetItem[]>([]);
  const [total, setTotal] = useState(0);
  const [offset, setOffset] = useState(0);
  const [loading, setLoading] = useState(false);
  const [revision, setRevision] = useState(0);

  const [facets, setFacets] = useState<Facets | null>(null);
  const [tree, setTree] = useState<DirNode[]>([]);
  const [comfyStatus, setComfyStatus] = useState<ComfyLiveStatus | null>(null);
  const [activeId, setActiveId] = useState('');
  const [lightboxId, setLightboxId] = useState('');
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const lastPickedRef = useRef<string>('');
  const [compareIds, setCompareIds] = useState<string[]>([]);
  const [loraJumpQuery, setLoraJumpQuery] = useState('');
  const [toast, setToast] = useState<ToastState | null>(null);
  const [ctxMenu, setCtxMenu] = useState<{ x: number; y: number } | null>(null);
  const [isDark, setIsDark] = useState(() => document.documentElement.dataset.theme === 'dark');

  const searchRef = useRef<HTMLInputElement>(null);
  const toastTimer = useRef<number>();
  const standaloneUrl = getStandaloneUrl();

  const notify = useCallback((message: string, opts?: { isError?: boolean; undoIds?: string[] }) => {
    setToast({ message, isError: opts?.isError, undoIds: opts?.undoIds });
    window.clearTimeout(toastTimer.current);
    toastTimer.current = window.setTimeout(() => setToast(null), opts?.undoIds ? 7000 : 3200);
  }, []);

  useEffect(() => {
    void initMcpBridge().then(() => {
      setIsDark(document.documentElement.dataset.theme === 'dark');
    });
    apiGet<ComfyLiveStatus>('comfy/status').then(setComfyStatus).catch(() => {});
  }, []);

  // SSE live updates (scan, index progress, live ComfyUI WS status)
  useEffect(() => {
    let es: EventSource | null = null;
    try {
      es = new EventSource(apiUrl('events'));
      es.addEventListener('scan', (ev: MessageEvent) => {
        setRevision((r) => r + 1);
        try {
          const payload = JSON.parse(ev.data);
          if (payload?.added > 0) notify(`检测到 ${payload.added} 张新出图，已自动入库`);
        } catch { /* ignore */ }
      });
      es.addEventListener('index', () => {
        apiGet<Facets>('facets').then(setFacets).catch(() => {});
      });
      es.addEventListener('comfy', (ev: MessageEvent) => {
        try { setComfyStatus(JSON.parse(ev.data)); } catch { /* ignore */ }
      });
    } catch { /* ignore */ }
    return () => es?.close();
  }, [notify]);

  useEffect(() => {
    const t = setTimeout(() => {
      setQuery(searchInput);
      setOffset(0);
    }, 220);
    return () => clearTimeout(t);
  }, [searchInput]);

  useEffect(() => {
    try { localStorage.setItem('cg2-layout', layout); } catch { /* ignore */ }
  }, [layout]);

  useEffect(() => {
    const ctrl = new AbortController();
    Promise.all([
      apiGet<Facets>('facets', {}, ctrl.signal),
      apiGet<{ tree: DirNode[] }>('tree', {}, ctrl.signal),
    ])
      .then(([f, t]) => {
        setFacets(f);
        setTree(t.tree || []);
      })
      .catch(() => {});
    return () => ctrl.abort();
  }, [revision]);

  useEffect(() => {
    if (tab !== 'gallery') return;
    const ctrl = new AbortController();
    setLoading(true);
    const range = dayRangeMs(selectedDay);
    const loc = offset === 0 ? pendingLocateRef.current : '';
    apiGet<{ total: number; items: AssetItem[] }>(
      'list',
      {
        q: query,
        dir: activeDir,
        board: activeBoard,
        favorite: favoriteOnly ? '1' : '',
        rating: minRating || '',
        reviewStatus,
        ratio,
        color: colorBucket,
        from: range.from,
        to: range.to,
        stack: stackMode && !expandedStackKey && !loc ? '1' : '',
        stackKey: expandedStackKey,
        uiSig: activeUiSig,
        locateId: loc,
        sort,
        trashed: trashedMode ? '1' : '',
        offset,
        limit: 80,
      },
      ctrl.signal,
    )
      .then((res) => {
        setTotal(res.total);
        setItems((old) =>
          offset === 0 ? res.items : [...old, ...res.items.filter((x) => !old.some((p) => p.id === x.id))],
        );
        if (loc && offset === 0) {
          pendingLocateRef.current = '';
          scrollSeqRef.current += 1;
          setScrollTarget({ id: loc, seq: scrollSeqRef.current });
        }
      })
      .catch((e) => { if (e.name !== 'AbortError') notify(e.message, { isError: true }); })
      .finally(() => { if (!ctrl.signal.aborted) setLoading(false); });
    return () => ctrl.abort();
  }, [
    tab, query, activeDir, activeBoard, favoriteOnly, minRating, reviewStatus,
    ratio, colorBucket, selectedDay, stackMode, expandedStackKey, activeUiSig, sort, trashedMode,
    offset, revision, notify,
  ]);

  // Global keyboard shortcuts
  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if (lightboxId || tab !== 'gallery') return;
      const target = e.target as HTMLElement | null;
      const tag = target?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || target?.isContentEditable) {
        if (e.key === 'Escape') target?.blur();
        return;
      }
      if (e.key === '/') {
        e.preventDefault();
        searchRef.current?.focus();
        return;
      }
      if (e.key === 'Escape') {
        if (activeId) setActiveId('');
        else if (selectedIds.size) setSelectedIds(new Set());
        return;
      }
      if (e.key === ' ' && activeId) {
        e.preventDefault();
        setLightboxId(activeId);
        return;
      }
      if ((e.key === 'ArrowLeft' || e.key === 'ArrowRight') && activeId) {
        const idx = items.findIndex((i) => i.id === activeId);
        const next = idx + (e.key === 'ArrowRight' ? 1 : -1);
        if (next >= 0 && next < items.length) {
          e.preventDefault();
          setActiveId(items[next].id);
        }
      }
    }
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [lightboxId, tab, activeId, items, selectedIds]);

  function reloadAll() {
    setOffset(0);
    setRevision((r) => r + 1);
  }

  function resetAllFilters() {
    setSearchInput('');
    setQuery('');
    setActiveDir('');
    setActiveBoard('');
    setFavoriteOnly(false);
    setMinRating(0);
    setReviewStatus('');
    setRatio('');
    setColorBucket('');
    setSelectedDay('');
    setExpandedStackKey('');
    setActiveUiSig('');
    setTrashedMode(false);
    setOffset(0);
  }

  function jumpToAsset(aid: string, ctx?: { lora?: string; uiSig?: string }) {
    setActiveDir('');
    setActiveBoard('');
    setFavoriteOnly(false);
    setMinRating(0);
    setReviewStatus('');
    setRatio('');
    setColorBucket('');
    setSelectedDay('');
    setExpandedStackKey('');
    setTrashedMode(false);
    setStackMode(false);
    if (ctx?.lora) {
      const qStr = `lora:"${ctx.lora}"`;
      setSearchInput(qStr);
      setQuery(qStr);
      setActiveUiSig('');
    } else if (ctx?.uiSig) {
      setSearchInput('');
      setQuery('');
      setActiveUiSig(ctx.uiSig);
    } else {
      setSearchInput('');
      setQuery('');
      setActiveUiSig('');
    }
    setOffset(0);
    setActiveId(aid);
    pendingLocateRef.current = aid;
    setTab('gallery');
    setRevision((r) => r + 1);
  }

  function togglePick(id: string, shiftKey: boolean) {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (shiftKey && lastPickedRef.current) {
        const a = items.findIndex((x) => x.id === lastPickedRef.current);
        const b = items.findIndex((x) => x.id === id);
        if (a >= 0 && b >= 0) {
          const [start, end] = a < b ? [a, b] : [b, a];
          for (let i = start; i <= end; i++) next.add(items[i].id);
          return next;
        }
      }
      if (next.has(id)) next.delete(id);
      else next.add(id);
      lastPickedRef.current = id;
      return next;
    });
  }

  async function applyMark(
    ids: string[],
    patch: { favorite?: boolean; rating?: number; reviewStatus?: ReviewStatus; tags?: string[]; addTags?: string[]; note?: string },
  ) {
    await apiPost('marks', { ids, patch });
    setItems((prev) =>
      prev.map((item) => {
        if (!ids.includes(item.id)) return item;
        return {
          ...item,
          favorite: patch.favorite !== undefined ? patch.favorite : item.favorite,
          rating: patch.rating !== undefined ? patch.rating : item.rating,
          reviewStatus: patch.reviewStatus !== undefined ? patch.reviewStatus : item.reviewStatus,
          tags: patch.tags !== undefined ? patch.tags : item.tags,
        };
      }),
    );
    apiGet<Facets>('facets').then(setFacets).catch(() => {});
  }

  async function moveToTrash(ids: string[]) {
    const res = await apiPost<{ trashed: Array<{ id: string }> }>('trash', { ids });
    const removed = new Set(res.trashed.map((x) => x.id));
    setItems((prev) => prev.filter((x) => !removed.has(x.id)));
    setTotal((t) => Math.max(0, t - removed.size));
    setSelectedIds((prev) => new Set([...prev].filter((x) => !removed.has(x))));
    if (removed.has(activeId)) setActiveId('');
    apiGet<Facets>('facets').then(setFacets).catch(() => {});
    notify(`已移入回收站 ${removed.size} 张图片`, { undoIds: [...removed] });
  }

  async function restoreFromTrash(ids: string[]) {
    const res = await apiPost<{ restored: Array<{ id: string }> }>('trash/restore', { ids });
    notify(`已还原 ${res.restored.length} 张图片`);
    setSelectedIds(new Set());
    reloadAll();
  }

  async function purgeTrash(ids?: string[]) {
    const res = await apiPost<{ purged: number }>('trash/purge', { ids: ids || [] });
    notify(`已彻底清空 ${res.purged} 张图片`);
    setSelectedIds(new Set());
    setActiveId('');
    reloadAll();
  }

  async function sendAssets(ids: string[]) {
    try {
      const mode = await attachAssetsToAgent(ids);
      notify(mode === 'chat' ? `已将 ${ids.length} 张图片及参数附带到当前对话` : `已复制 ${ids.length} 张图片参数到剪贴板`);
    } catch (e: any) {
      notify(e.message, { isError: true });
    }
  }

  async function sendCompare(details: AssetDetail[], note: string, diffSummary: string) {
    try {
      const mode = await attachCompareDiffToAgent(details, note, diffSummary);
      notify(mode === 'chat' ? '已将对比差异与调优指令发到对话上下文' : '已复制对比差异与调优指令到剪贴板');
    } catch (e: any) {
      notify(e.message, { isError: true });
    }
  }

  async function sendLora(card: LoraDetailCard) {
    try {
      const mode = await attachLoraToAgent(card);
      notify(mode === 'chat' ? `已将 LoRA「${card.name}」知识卡附带到对话` : `已复制 LoRA「${card.name}」知识卡到剪贴板`);
    } catch (e: any) {
      notify(e.message, { isError: true });
    }
  }

  async function sendModel(model: ModelInventoryItem) {
    try {
      const mode = await attachModelToAgent(model);
      notify(mode === 'chat' ? `已将模型「${model.name}」附带到对话` : `已复制模型「${model.name}」信息到剪贴板`);
    } catch (e: any) {
      notify(e.message, { isError: true });
    }
  }

  function applyQuickQuery(qStr: string) {
    setActiveDir('');
    setActiveBoard('');
    setFavoriteOnly(false);
    setMinRating(0);
    setReviewStatus('');
    setRatio('');
    setColorBucket('');
    setSelectedDay('');
    setExpandedStackKey('');
    setActiveUiSig('');
    setTrashedMode(false);
    setSearchInput(qStr);
    setQuery(qStr);
    setOffset(0);
    setActiveId('');
    setTab('gallery');
  }

  function toggleTheme() {
    const next = !isDark;
    setIsDark(next);
    document.documentElement.dataset.theme = next ? 'dark' : 'light';
  }

  useEffect(() => {
    if (!ctxMenu) return;
    const hide = () => setCtxMenu(null);
    window.addEventListener('click', hide);
    window.addEventListener('keydown', hide);
    return () => {
      window.removeEventListener('click', hide);
      window.removeEventListener('keydown', hide);
    };
  }, [ctxMenu]);

  const indexing = facets?.scanner?.index?.state === 'running';
  const unindexed = facets ? Math.max(0, facets.total - facets.indexed) : 0;

  return (
    <div
      className="app-shell"
      onContextMenu={(e) => {
        const tag = (e.target as HTMLElement | null)?.tagName;
        if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'PRE') return;
        e.preventDefault();
        setCtxMenu({
          x: Math.min(e.clientX, window.innerWidth - 190),
          y: Math.min(e.clientY, window.innerHeight - 180),
        });
      }}
    >
      <header className="topbar">
        <div className="brand">
          <span>ComfyUI 图库</span>
          <span className="brand-badge">v2</span>
        </div>

        <nav className="nav-tabs" aria-label="主导航">
          <button type="button" className={`nav-tab${tab === 'gallery' ? ' active' : ''}`} onClick={() => setTab('gallery')}>
            <Images size={14} /> 图片库
          </button>
          <button type="button" className={`nav-tab${tab === 'workflows' ? ' active' : ''}`} onClick={() => setTab('workflows')}>
            <GitBranch size={14} /> 工作流
          </button>
          <button type="button" className={`nav-tab${tab === 'loras' ? ' active' : ''}`} onClick={() => setTab('loras')}>
            <Sparkles size={14} /> LoRA 知识库
          </button>
          <button type="button" className={`nav-tab${tab === 'models' ? ' active' : ''}`} onClick={() => setTab('models')}>
            <Box size={14} /> 模型台账
          </button>
          <button type="button" className={`nav-tab${tab === 'analytics' ? ' active' : ''}`} onClick={() => setTab('analytics')}>
            <BarChart3 size={14} /> 洞察看板
          </button>
          {compareIds.length >= 2 && (
            <button type="button" className={`nav-tab${tab === 'compare' ? ' active' : ''}`} onClick={() => setTab('compare')}>
              <Columns size={14} /> 对比 ({compareIds.length})
            </button>
          )}
        </nav>

        {tab === 'gallery' && (
          <div className="search-wrap">
            <Search size={14} className="search-icon" />
            <input
              ref={searchRef}
              className="search-input"
              value={searchInput}
              onChange={(e) => setSearchInput(e.target.value)}
              placeholder="搜提示词/文件名，支持 model: lora: tag: -排除 ratio:portrait rating:>=4  (/ 聚焦)"
            />
            {searchInput && (
              <button type="button" className="search-clear" onClick={() => { setSearchInput(''); setQuery(''); }}>
                <X size={13} />
              </button>
            )}
          </div>
        )}

        <div style={{ display: 'flex', alignItems: 'center', gap: 6, marginLeft: 'auto' }}>
          {tab === 'gallery' && unindexed > 0 && (
            <button
              type="button"
              className={`btn btn-sm${indexing ? ' btn-soft' : ''}`}
              title="补全剩余图片的完整采样、工作流指纹与 LoRA 索引"
              onClick={async () => {
                await apiPost(indexing ? 'index/cancel' : 'index/start', {});
                apiGet<Facets>('facets').then(setFacets).catch(() => {});
              }}
            >
              <Database size={13} />
              {indexing
                ? `索引中 ${facets?.scanner?.index.completed}/${facets?.scanner?.index.total}`
                : `补索引 (${unindexed})`}
            </button>
          )}
          <button
            type="button"
            className="btn btn-sm"
            title="扫描新图并刷新列表"
            onClick={async () => {
              await apiPost('refresh', {});
              reloadAll();
              notify('已刷新本地图库索引');
            }}
          >
            <RefreshCw size={13} /> 刷新
          </button>
          <button type="button" className="btn btn-icon" title="切换浅色/深色主题" onClick={toggleTheme}>
            {isDark ? <Sun size={14} /> : <Moon size={14} />}
          </button>
          {standaloneUrl && (
            <a
              href={standaloneUrl}
              target="_blank"
              rel="noreferrer"
              className="btn btn-sm"
              style={{ textDecoration: 'none' }}
              title="在独立浏览器窗口全屏打开图库"
            >
              <ExternalLink size={13} /> 浏览器全屏
            </a>
          )}
        </div>
      </header>

      <LiveQueueBar status={comfyStatus} />

      {tab === 'gallery' && (
        <div className="workspace">
          <Sidebar
            facets={facets}
            tree={tree}
            activeDir={activeDir}
            activeBoard={activeBoard}
            favoriteOnly={favoriteOnly}
            minRating={minRating}
            reviewStatus={reviewStatus}
            trashedMode={trashedMode}
            onResetFilters={resetAllFilters}
            onSelectFavorite={() => { setTrashedMode(false); setFavoriteOnly((v) => !v); setOffset(0); }}
            onSelectRating={(r) => { setTrashedMode(false); setMinRating(r); setOffset(0); }}
            onSelectReview={(s) => { setTrashedMode(false); setReviewStatus((cur) => (cur === s ? '' : s)); setOffset(0); }}
            onSelectTrash={() => { setTrashedMode(true); setActiveId(''); setSelectedIds(new Set()); setOffset(0); }}
            onSelectDir={(d) => { setTrashedMode(false); setActiveDir(d); setOffset(0); }}
            onSelectBoard={(b) => { setTrashedMode(false); setActiveBoard(b); setOffset(0); }}
            onCreateBoard={async (name, color) => {
              await apiPost('boards', { name, color });
              setRevision((r) => r + 1);
            }}
            onDeleteBoard={async (id) => {
              await apiPost('boards/delete', { id });
              if (activeBoard === id) setActiveBoard('');
              setRevision((r) => r + 1);
            }}
          />

          <div className="center-col">
            <div className="subbar">
              <span style={{ fontWeight: 650, fontSize: 12.5 }}>
                {trashedMode ? `回收站 (${total})` : expandedStackKey ? `展开同配方抽卡 (${total} 张)` : `${total} ${stackMode ? '组' : '张'}`}
              </span>

              {expandedStackKey && (
                <button type="button" className="chip active" onClick={() => { setExpandedStackKey(''); setOffset(0); }}>
                  ← 返回折叠视图
                </button>
              )}
              {activeUiSig && (
                <button type="button" className="chip active" onClick={() => { setActiveUiSig(''); setOffset(0); }}>
                  已按工作流筛选 <X size={11} />
                </button>
              )}

              {!trashedMode && (
                <>
                  <button
                    type="button"
                    className={`chip${showCalendar || selectedDay ? ' active' : ''}`}
                    onClick={() => setShowCalendar((v) => !v)}
                  >
                    <Calendar size={12} /> {selectedDay ? `日期: ${selectedDay}` : '日历热力图'}
                  </button>

                  <button
                    type="button"
                    className={`chip${stackMode ? ' active' : ''}`}
                    title="把同一套工作流和提示词连跑出来的多张抽卡图自动叠成一张封面"
                    onClick={() => { setStackMode((v) => !v); setExpandedStackKey(''); setOffset(0); }}
                  >
                    <Layers size={12} /> 同配方折叠
                  </button>

                  <select className="select-sm" value={ratio} onChange={(e) => { setRatio(e.target.value); setOffset(0); }}>
                    <option value="">全部画幅</option>
                    <option value="portrait">竖图</option>
                    <option value="landscape">横图</option>
                    <option value="square">方图</option>
                  </select>

                  <select className="select-sm" value={sort} onChange={(e) => { setSort(e.target.value); setOffset(0); }}>
                    <option value="desc">最新在前</option>
                    <option value="asc">最早在前</option>
                    <option value="rating">评分最高</option>
                    <option value="size">文件最大</option>
                    <option value="name">按文件名</option>
                  </select>

                  {/* Color Swatch Filter */}
                  <div style={{ display: 'inline-flex', alignItems: 'center', gap: 3 }} title="按画面主色调筛选（可在洞察看板一键提取全库色板）">
                    {COLOR_SWATCHES.map((sw) => (
                      <button
                        key={sw.key}
                        type="button"
                        title={`筛选 ${sw.label} 色系`}
                        onClick={() => { setColorBucket((cur) => (cur === sw.key ? '' : sw.key)); setOffset(0); }}
                        style={{
                          width: 15,
                          height: 15,
                          borderRadius: '50%',
                          padding: 0,
                          background: sw.color,
                          border: colorBucket === sw.key ? '2px solid var(--fg)' : '1px solid var(--border)',
                          transform: colorBucket === sw.key ? 'scale(1.2)' : 'none',
                          cursor: 'pointer',
                        }}
                      />
                    ))}
                  </div>

                  <div className="nav-tabs" style={{ marginLeft: 'auto' }}>
                    <button
                      type="button"
                      className={`nav-tab${layout === 'justified' ? ' active' : ''}`}
                      style={{ padding: '3px 7px' }}
                      onClick={() => setLayout('justified')}
                    >
                      <LayoutGrid size={13} /> 瀑布流
                    </button>
                    <button
                      type="button"
                      className={`nav-tab${layout === 'card' ? ' active' : ''}`}
                      style={{ padding: '3px 7px' }}
                      onClick={() => setLayout('card')}
                    >
                      <Grid size={13} /> 卡片
                    </button>
                  </div>

                  {layout === 'justified' && (
                    <input
                      type="range"
                      min={140}
                      max={320}
                      value={rowHeight}
                      onChange={(e) => setRowHeight(Number(e.target.value))}
                      title="调整瀑布流行高"
                      style={{ width: 76, accentColor: 'var(--accent)' }}
                    />
                  )}
                </>
              )}

              {trashedMode && total > 0 && (
                <button type="button" className="btn btn-danger btn-sm" onClick={() => void purgeTrash()}>
                  <Trash2 size={13} /> 清空全部回收站
                </button>
              )}
            </div>

            {showCalendar && !trashedMode && (
              <CalendarHeatmap
                selectedDay={selectedDay}
                onSelectDay={(d) => { setSelectedDay(d); setOffset(0); }}
                revision={revision}
              />
            )}

            <JustifiedGrid
              items={items}
              layout={layout}
              rowHeight={rowHeight}
              selectedIds={selectedIds}
              activeId={activeId}
              scrollTarget={scrollTarget}
              hasMore={items.length < total}
              loading={loading}
              onSelect={setActiveId}
              onOpenLightbox={setLightboxId}
              onTogglePick={togglePick}
              onQuickFavorite={(it) => void applyMark([it.id], { favorite: !it.favorite })}
              onQuickRate={(it, r) => void applyMark([it.id], { rating: r })}
              onExpandStack={(sk) => { setExpandedStackKey(sk); setOffset(0); }}
              onLoadMore={() => setOffset(items.length)}
            />
          </div>

          {activeId && (
            <DetailDrawer
              assetId={activeId}
              boards={facets?.boards || []}
              onClose={() => setActiveId('')}
              onOpenLightbox={setLightboxId}
              onMark={(id, patch) => applyMark([id], patch)}
              onBoardToggle={async (boardId, assetId, inBoard) => {
                await apiPost('boards/items', { boardId, ids: [assetId], action: inBoard ? 'remove' : 'add' });
                apiGet<Facets>('facets').then(setFacets).catch(() => {});
              }}
              onTrash={(id) => moveToTrash([id])}
              onRestore={(id) => restoreFromTrash([id])}
              onSendToAgent={(id) => sendAssets([id])}
              onReveal={async (id) => { await apiPost('reveal', { id }); }}
              onFilterByModel={(m) => applyQuickQuery(`model:"${m}"`)}
              onFilterByLora={(l) => applyQuickQuery(`lora:"${l}"`)}
              onJumpToLoraKB={(l) => { setLoraJumpQuery(l); setTab('loras'); }}
              onFilterByTag={(t) => applyQuickQuery(`tag:"${t}"`)}
              onNotify={(msg, isError) => notify(msg, { isError })}
            />
          )}
        </div>
      )}

      {tab === 'workflows' && (
        <WorkflowsPanel
          onOpenAsset={(aid, ctx) => jumpToAsset(aid, ctx)}
          onNotify={(msg) => notify(msg)}
        />
      )}

      {tab === 'loras' && (
        <LoraKBPanel
          initialQuery={loraJumpQuery}
          onOpenAsset={(aid, ctx) => jumpToAsset(aid, ctx)}
          onSendLora={sendLora}
          onNotify={(msg, isError) => notify(msg, { isError })}
        />
      )}

      {tab === 'models' && (
        <ModelsInventoryPanel
          onFilterGalleryByModel={(m) => applyQuickQuery(`model:"${m}"`)}
          onSendModel={sendModel}
        />
      )}

      {tab === 'analytics' && (
        <AnalyticsPanel
          onFilterByModel={(m) => applyQuickQuery(`model:"${m}"`)}
          onFilterByLora={(l) => applyQuickQuery(`lora:"${l}"`)}
          onFilterByColor={(c) => { setColorBucket(c); setTab('gallery'); setOffset(0); }}
          onNotify={(msg) => notify(msg)}
        />
      )}

      {tab === 'compare' && (
        <CompareView
          ids={compareIds}
          onBack={() => setTab('gallery')}
          onSendDiffToAgent={sendCompare}
        />
      )}

      {tab === 'gallery' && selectedIds.size > 0 && (
        <div className="bulk-bar">
          <strong style={{ fontSize: 12.5, padding: '0 4px' }}>已选 {selectedIds.size} 张</strong>
          {!trashedMode ? (
            <>
              <button type="button" className="btn btn-primary btn-sm" onClick={() => void sendAssets([...selectedIds])}>
                <Send size={13} /> 发给 Agent
              </button>
              <button
                type="button"
                className="btn btn-sm"
                disabled={selectedIds.size < 2 || selectedIds.size > 4}
                onClick={() => { setCompareIds([...selectedIds].slice(0, 4)); setTab('compare'); }}
              >
                <Columns size={13} /> 对比 ({selectedIds.size}/4)
              </button>
              <button
                type="button"
                className="btn btn-sm"
                onClick={() => void applyMark([...selectedIds], { favorite: true }).then(() => notify('已批量收藏'))}
              >
                <Star size={13} /> 收藏
              </button>
              <button
                type="button"
                className="btn btn-sm"
                onClick={() => void applyMark([...selectedIds], { reviewStatus: 'approved' }).then(() => notify('已批量标记为通过'))}
              >
                <CheckCircle2 size={13} color="var(--green)" /> 通过
              </button>
              {(facets?.boards || []).length > 0 && (
                <select
                  className="select-sm"
                  style={{ height: 26 }}
                  value=""
                  onChange={async (e) => {
                    const bid = e.target.value;
                    if (!bid) return;
                    await apiPost('boards/items', { boardId: bid, ids: [...selectedIds], action: 'add' });
                    apiGet<Facets>('facets').then(setFacets).catch(() => {});
                    notify(`已将 ${selectedIds.size} 张图加入合集`);
                  }}
                >
                  <option value="">+ 加入合集…</option>
                  {(facets?.boards || []).map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
                </select>
              )}
              <button type="button" className="btn btn-danger btn-sm" onClick={() => void moveToTrash([...selectedIds])}>
                <Trash2 size={13} /> 回收站
              </button>
            </>
          ) : (
            <>
              <button type="button" className="btn btn-primary btn-sm" onClick={() => void restoreFromTrash([...selectedIds])}>
                <RotateCcw size={13} /> 批量还原
              </button>
              <button type="button" className="btn btn-danger btn-sm" onClick={() => void purgeTrash([...selectedIds])}>
                <Trash2 size={13} /> 彻底删除
              </button>
            </>
          )}
          <button type="button" className="btn btn-sm" onClick={() => setSelectedIds(new Set())}>取消选择</button>
        </div>
      )}

      {lightboxId && (
        <Lightbox
          items={items}
          currentId={lightboxId}
          onChangeId={(id) => { setLightboxId(id); setActiveId(id); }}
          onClose={() => setLightboxId('')}
          onMark={(id, patch) => applyMark([id], patch)}
          onTrash={(id) => moveToTrash([id])}
          onSendToAgent={(id) => sendAssets([id])}
          onReveal={async (id) => { await apiPost('reveal', { id }); }}
        />
      )}

      {ctxMenu && (
        <div
          style={{
            position: 'fixed',
            left: ctxMenu.x,
            top: ctxMenu.y,
            zIndex: 300,
            minWidth: 176,
            padding: 5,
            borderRadius: 9,
            background: 'var(--bg-elev)',
            border: '1px solid var(--border)',
            boxShadow: 'var(--shadow)',
            display: 'flex',
            flexDirection: 'column',
            gap: 2,
          }}
          onClick={(e) => e.stopPropagation()}
        >
          <button
            type="button"
            className="side-item"
            onClick={async () => {
              setCtxMenu(null);
              await apiPost('refresh', {});
              reloadAll();
              notify('已刷新图库列表');
            }}
          >
            <RefreshCw size={13} /> 刷新图库列表
          </button>
          <button
            type="button"
            className="side-item"
            onClick={() => {
              setCtxMenu(null);
              window.location.reload();
            }}
          >
            <RotateCcw size={13} /> 重载整个界面
          </button>
          <button
            type="button"
            className="side-item"
            onClick={() => {
              setCtxMenu(null);
              resetAllFilters();
              setTab('gallery');
            }}
          >
            <Images size={13} /> 重置筛选并回图库
          </button>
          {standaloneUrl && (
            <button
              type="button"
              className="side-item"
              onClick={() => {
                setCtxMenu(null);
                window.open(standaloneUrl, '_blank', 'noopener,noreferrer');
              }}
            >
              <ExternalLink size={13} /> 在浏览器全屏打开
            </button>
          )}
        </div>
      )}

      {toast && (
        <div className={`toast${toast.isError ? ' toast-error' : ''}`} role="status">
          <span>{toast.message}</span>
          {toast.undoIds && toast.undoIds.length > 0 && (
            <button
              type="button"
              className="btn btn-sm"
              style={{ background: '#fff', color: '#111', border: 0 }}
              onClick={() => {
                const ids = toast.undoIds!;
                setToast(null);
                void restoreFromTrash(ids);
              }}
            >
              <RotateCcw size={12} /> 撤销
            </button>
          )}
        </div>
      )}
    </div>
  );
}
