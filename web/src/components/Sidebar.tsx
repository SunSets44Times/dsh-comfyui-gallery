import React, { useState } from 'react';
import {
  Folder,
  FolderOpen,
  Star,
  CheckCircle2,
  Clock,
  XCircle,
  Trash2,
  Images,
  Plus,
  Sparkles,
  Layers,
  X,
} from 'lucide-react';
import type { Board, DirNode, Facets, ReviewStatus } from '../types';

const BOARD_COLORS = ['#3b82f6', '#10b981', '#f59e0b', '#ec4899', '#8b5cf6', '#06b6d4'];

interface SidebarProps {
  facets: Facets | null;
  tree: DirNode[];
  activeDir: string;
  activeBoard: string;
  favoriteOnly: boolean;
  minRating: number;
  reviewStatus: ReviewStatus | '';
  trashedMode: boolean;
  onResetFilters: () => void;
  onSelectFavorite: () => void;
  onSelectRating: (r: number) => void;
  onSelectReview: (s: ReviewStatus) => void;
  onSelectTrash: () => void;
  onSelectDir: (dir: string) => void;
  onSelectBoard: (boardId: string) => void;
  onCreateBoard: (name: string, color: string) => Promise<void>;
  onDeleteBoard: (boardId: string) => Promise<void>;
}

export function Sidebar(props: SidebarProps) {
  const [addingBoard, setAddingBoard] = useState(false);
  const [boardName, setBoardName] = useState('');
  const [expandedDirs, setExpandedDirs] = useState<Record<string, boolean>>({});

  const isAll =
    !props.activeDir &&
    !props.activeBoard &&
    !props.favoriteOnly &&
    !props.minRating &&
    !props.reviewStatus &&
    !props.trashedMode;

  async function submitBoard(e: React.FormEvent) {
    e.preventDefault();
    if (!boardName.trim()) return;
    const color = BOARD_COLORS[Math.floor(Math.random() * BOARD_COLORS.length)];
    await props.onCreateBoard(boardName.trim(), color);
    setBoardName('');
    setAddingBoard(false);
  }

  function renderTree(nodes: DirNode[], depth = 0) {
    return nodes.map((node) => {
      const hasChildren = node.children.length > 0;
      const expanded = expandedDirs[node.path] ?? depth === 0;
      const active = !props.trashedMode && props.activeDir === node.path;
      return (
        <div key={node.path}>
          <button
            type="button"
            className={`side-item${active ? ' active' : ''}`}
            style={{ paddingLeft: 8 + depth * 14 }}
            onClick={() => {
              props.onSelectDir(active ? '' : node.path);
              if (hasChildren) setExpandedDirs((s) => ({ ...s, [node.path]: !expanded }));
            }}
            title={node.path}
          >
            {hasChildren && expanded ? <FolderOpen size={14} /> : <Folder size={14} />}
            <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{node.name}</span>
            <span className="side-count">{node.count}</span>
          </button>
          {hasChildren && expanded && <div>{renderTree(node.children, depth + 1)}</div>}
        </div>
      );
    });
  }

  return (
    <aside className="sidebar" aria-label="图库导航侧栏">
      <div>
        <div className="sidebar-section-title">智能视图</div>
        <button type="button" className={`side-item${isAll ? ' active' : ''}`} onClick={props.onResetFilters}>
          <Images size={14} />
          <span>全部图片</span>
          <span className="side-count">{props.facets?.total ?? 0}</span>
        </button>
        <button
          type="button"
          className={`side-item${!props.trashedMode && props.favoriteOnly ? ' active' : ''}`}
          onClick={props.onSelectFavorite}
        >
          <Star size={14} color="#f59e0b" />
          <span>精选收藏</span>
          <span className="side-count">{props.facets?.favorites ?? 0}</span>
        </button>
        <button
          type="button"
          className={`side-item${!props.trashedMode && props.minRating === 4 ? ' active' : ''}`}
          onClick={() => props.onSelectRating(props.minRating === 4 ? 0 : 4)}
        >
          <Sparkles size={14} color="#8b5cf6" />
          <span>高分 4★+</span>
          <span className="side-count">{props.facets?.rated ?? 0}</span>
        </button>
        <button
          type="button"
          className={`side-item${!props.trashedMode && props.reviewStatus === 'approved' ? ' active' : ''}`}
          onClick={() => props.onSelectReview('approved')}
        >
          <CheckCircle2 size={14} color="var(--green)" />
          <span>已通过 Approved</span>
          <span className="side-count">{props.facets?.reviewCounts.approved ?? 0}</span>
        </button>
        <button
          type="button"
          className={`side-item${!props.trashedMode && props.reviewStatus === 'review' ? ' active' : ''}`}
          onClick={() => props.onSelectReview('review')}
        >
          <Clock size={14} color="var(--amber)" />
          <span>待精修 Review</span>
          <span className="side-count">{props.facets?.reviewCounts.review ?? 0}</span>
        </button>
        <button
          type="button"
          className={`side-item${!props.trashedMode && props.reviewStatus === 'rejected' ? ' active' : ''}`}
          onClick={() => props.onSelectReview('rejected')}
        >
          <XCircle size={14} color="var(--red)" />
          <span>待清理 Rejected</span>
          <span className="side-count">{props.facets?.reviewCounts.rejected ?? 0}</span>
        </button>
        <button
          type="button"
          className={`side-item${props.trashedMode ? ' active' : ''}`}
          onClick={props.onSelectTrash}
        >
          <Trash2 size={14} />
          <span>回收站</span>
          <span className="side-count">{props.facets?.trashCount ?? 0}</span>
        </button>
      </div>

      <div>
        <div className="sidebar-section-title">
          <span>虚拟合集 (Boards)</span>
          <button
            type="button"
            className="btn btn-icon btn-sm"
            style={{ width: 22, height: 22, border: 0 }}
            title="新建合集"
            onClick={() => setAddingBoard((v) => !v)}
          >
            <Plus size={13} />
          </button>
        </div>
        {addingBoard && (
          <form className="board-create-row" onSubmit={submitBoard}>
            <input
              autoFocus
              placeholder="合集名称…"
              value={boardName}
              onChange={(e) => setBoardName(e.target.value)}
            />
            <button type="submit" className="btn btn-primary btn-sm">建</button>
          </form>
        )}
        {(props.facets?.boards || []).length === 0 ? (
          <div style={{ padding: '4px 8px', fontSize: 11.5, color: 'var(--fg-muted)' }}>
            暂无合集，点 + 创建
          </div>
        ) : (
          (props.facets?.boards || []).map((b: Board) => (
            <div key={b.id} style={{ display: 'flex', alignItems: 'center', gap: 2 }}>
              <button
                type="button"
                className={`side-item${!props.trashedMode && props.activeBoard === b.id ? ' active' : ''}`}
                onClick={() => props.onSelectBoard(props.activeBoard === b.id ? '' : b.id)}
              >
                <span className="color-dot" style={{ background: b.color }} />
                <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{b.name}</span>
                <span className="side-count">{b.count}</span>
              </button>
              <button
                type="button"
                title="删除合集（不影响原图）"
                style={{ border: 0, background: 'transparent', color: 'var(--fg-muted)', cursor: 'pointer', padding: 3 }}
                onClick={() => props.onDeleteBoard(b.id)}
              >
                <X size={11} />
              </button>
            </div>
          ))
        )}
      </div>

      <div>
        <div className="sidebar-section-title">
          <span>物理目录</span>
          <Layers size={12} />
        </div>
        {renderTree(props.tree)}
      </div>
    </aside>
  );
}
