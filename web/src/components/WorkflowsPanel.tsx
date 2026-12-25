import React, { useEffect, useMemo, useState } from 'react';
import { CheckCircle2, XCircle, HelpCircle, Copy, Download, Search, GitBranch } from 'lucide-react';
import { apiGet, apiUrl, copyToClipboard } from '../api';
import type { DagNode, WorkflowDetail, WorkflowItem } from '../types';

const STAGE_NAMES = ['01 加载模型', '02 LoRA 叠加', '03 提示词与条件', '04 采样与潜空间', '05 精修与输出'];
const STAGE_COLORS = ['#3b82f6', '#8b5cf6', '#10b981', '#f59e0b', '#ec4899'];

function MiniDagSvg({
  nodes,
  edges,
  activeNodeId,
  onSelectNode,
}: {
  nodes: DagNode[];
  edges: Array<{ from: string; to: string; type: string }>;
  activeNodeId: string;
  onSelectNode: (id: string) => void;
}) {
  const layout = useMemo(() => {
    const cols: DagNode[][] = [[], [], [], [], []];
    for (const n of nodes.slice(0, 48)) {
      const s = Math.max(0, Math.min(4, n.stage ?? 2));
      cols[s].push(n);
    }
    const nonEmptyStages = cols.map((list, idx) => ({ stage: idx, list })).filter((c) => c.list.length > 0);
    const nodeW = 148;
    const nodeH = 44;
    const colGap = 54;
    const rowGap = 14;
    const padX = 18;
    const padY = 38;

    const pos = new Map<string, { x: number; y: number; node: DagNode }>();
    let maxRows = 1;
    nonEmptyStages.forEach((col, ci) => {
      maxRows = Math.max(maxRows, col.list.length);
      col.list.forEach((node, ri) => {
        pos.set(node.id, {
          x: padX + ci * (nodeW + colGap),
          y: padY + ri * (nodeH + rowGap),
          node,
        });
      });
    });

    const width = Math.max(460, padX * 2 + nonEmptyStages.length * nodeW + Math.max(0, nonEmptyStages.length - 1) * colGap);
    const height = Math.max(160, padY + maxRows * (nodeH + rowGap) + 16);
    return { nonEmptyStages, pos, width, height, nodeW, nodeH, colGap, padX };
  }, [nodes]);

  return (
    <div style={{ overflowX: 'auto', border: '1px solid var(--border)', borderRadius: 10, background: 'var(--bg)', padding: 6 }}>
      <svg width={layout.width} height={layout.height} style={{ display: 'block' }}>
        {/* Stage headers */}
        {layout.nonEmptyStages.map((col, ci) => (
          <text
            key={col.stage}
            x={layout.padX + ci * (layout.nodeW + layout.colGap)}
            y={20}
            fontSize={11}
            fontWeight={700}
            fill={STAGE_COLORS[col.stage]}
          >
            {STAGE_NAMES[col.stage]} ({col.list.length})
          </text>
        ))}

        {/* Bezier edges */}
        {edges.map((e, idx) => {
          const a = layout.pos.get(e.from);
          const b = layout.pos.get(e.to);
          if (!a || !b) return null;
          const x1 = a.x + layout.nodeW;
          const y1 = a.y + layout.nodeH / 2;
          const x2 = b.x;
          const y2 = b.y + layout.nodeH / 2;
          const dx = Math.max(24, Math.abs(x2 - x1) * 0.45);
          const highlighted = activeNodeId && (e.from === activeNodeId || e.to === activeNodeId);
          return (
            <path
              key={idx}
              d={`M ${x1} ${y1} C ${x1 + dx} ${y1}, ${x2 - dx} ${y2}, ${x2} ${y2}`}
              fill="none"
              stroke={highlighted ? 'var(--accent)' : 'var(--border)'}
              strokeWidth={highlighted ? 2.2 : 1.3}
              opacity={highlighted ? 1 : 0.75}
            />
          );
        })}

        {/* Nodes */}
        {[...layout.pos.values()].map(({ x, y, node }) => {
          const color = STAGE_COLORS[Math.max(0, Math.min(4, node.stage ?? 2))];
          const active = activeNodeId === node.id;
          return (
            <g
              key={node.id}
              transform={`translate(${x}, ${y})`}
              style={{ cursor: 'pointer', opacity: node.muted ? 0.42 : 1 }}
              onClick={() => onSelectNode(node.id)}
            >
              <rect
                width={layout.nodeW}
                height={layout.nodeH}
                rx={8}
                fill="var(--bg-elev)"
                stroke={active ? color : 'var(--border)'}
                strokeWidth={active ? 2 : 1}
              />
              <rect width={4} height={layout.nodeH} rx={2} fill={color} />
              <text x={11} y={18} fontSize={11.5} fontWeight={650} fill="var(--fg)">
                {(node.title || node.label).slice(0, 14)}
              </text>
              <text x={11} y={34} fontSize={10} fill="var(--fg-muted)">
                {node.type.slice(0, 19)}
              </text>
            </g>
          );
        })}
      </svg>
    </div>
  );
}

export function WorkflowsPanel({
  onOpenAsset,
  onNotify,
}: {
  onOpenAsset: (id: string, context?: { uiSig?: string }) => void;
  onNotify: (msg: string) => void;
}) {
  const [q, setQ] = useState('');
  const [folder, setFolder] = useState('');
  const [health, setHealth] = useState('');
  const [sort, setSort] = useState('count');
  const [data, setData] = useState<{
    total: number;
    totalAll: number;
    folders: string[];
    healthCounts: { ok: number; error: number; untested: number };
    items: WorkflowItem[];
  } | null>(null);
  const [selectedId, setSelectedId] = useState('');
  const [detail, setDetail] = useState<WorkflowDetail | null>(null);
  const [activeNodeId, setActiveNodeId] = useState('');

  useEffect(() => {
    const ctrl = new AbortController();
    const t = setTimeout(() => {
      apiGet<typeof data>('workflows', { q, folder, health, sort }, ctrl.signal)
        .then(setData)
        .catch(() => {});
    }, 150);
    return () => { clearTimeout(t); ctrl.abort(); };
  }, [q, folder, health, sort]);

  useEffect(() => {
    if (!selectedId) { setDetail(null); return; }
    const ctrl = new AbortController();
    setActiveNodeId('');
    apiGet<WorkflowDetail>('workflows/item', { id: selectedId }, ctrl.signal)
      .then(setDetail)
      .catch(() => {});
    return () => ctrl.abort();
  }, [selectedId]);

  function healthBadge(h: string) {
    if (h === 'ok') return <span className="badge badge-curated"><CheckCircle2 size={10} /> 冒烟通过</span>;
    if (h === 'error') return <span className="badge badge-warn"><XCircle size={10} /> 异常/待修</span>;
    return <span className="badge"><HelpCircle size={10} /> 未测</span>;
  }

  const activeNode = detail?.dag.nodes.find((n) => n.id === activeNodeId) || null;

  return (
    <div className="asset-panel">
      <div className="asset-list-col">
        <div className="subbar">
          <div className="search-wrap" style={{ maxWidth: 280 }}>
            <Search size={14} className="search-icon" />
            <input className="search-input" value={q} onChange={(e) => setQ(e.target.value)} placeholder="搜索工作流名称、底模、文件夹…" />
          </div>
          <select className="select-sm" value={folder} onChange={(e) => setFolder(e.target.value)}>
            <option value="">全部目录</option>
            {(data?.folders || []).map((f) => <option key={f} value={f}>{f}</option>)}
          </select>
          <select className="select-sm" value={health} onChange={(e) => setHealth(e.target.value)}>
            <option value="">全部健康状态</option>
            <option value="ok">✅ 冒烟通过 ({data?.healthCounts.ok ?? 0})</option>
            <option value="error">❌ 异常待修 ({data?.healthCounts.error ?? 0})</option>
            <option value="untested">未测 ({data?.healthCounts.untested ?? 0})</option>
          </select>
          <select className="select-sm" value={sort} onChange={(e) => setSort(e.target.value)}>
            <option value="count">出图最多</option>
            <option value="date">最近使用</option>
            <option value="name">按名称</option>
          </select>
          <span style={{ marginLeft: 'auto', fontSize: 12, color: 'var(--fg-muted)' }}>
            {data ? `${data.total} / ${data.totalAll} 个工作流` : '扫描中…'}
          </span>
        </div>

        <div className="asset-scroll">
          <div className="asset-cards">
            {(data?.items || []).map((wf) => (
              <div
                key={wf.id}
                className={`kb-card${selectedId === wf.id ? ' active' : ''}`}
                onClick={() => setSelectedId(wf.id)}
              >
                <div className="kb-card-thumb">
                  {wf.exampleId ? (
                    <img src={apiUrl('thumb', { id: wf.exampleId, v: wf.lastImageMtime || wf.mtime })} alt={wf.name} loading="lazy" />
                  ) : (
                    <GitBranch size={28} style={{ opacity: 0.25 }} />
                  )}
                </div>
                <div className="kb-card-body">
                  <div style={{ fontWeight: 650, fontSize: 12.5, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }} title={wf.name}>
                    {wf.name}
                  </div>
                  <div className="badge-row">
                    {healthBadge(wf.health)}
                    <span className="badge">{wf.folder}</span>
                    <span className="badge">{wf.nodeCount} 节点</span>
                    {wf.imageCount > 0 && <span className="badge badge-accent">{wf.imageCount} 张图</span>}
                  </div>
                  {wf.checkpoint && (
                    <div style={{ fontSize: 11, color: 'var(--fg-muted)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                      底模：{wf.checkpoint}
                    </div>
                  )}
                </div>
              </div>
            ))}
          </div>
        </div>
      </div>

      {detail && (
        <aside className="detail-drawer detail-drawer-wide">
          <div className="detail-head">
            <strong style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{detail.name}</strong>
            <button type="button" className="btn btn-sm" onClick={() => setSelectedId('')}>关闭</button>
          </div>
          <div className="detail-scroll">
            <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
              {healthBadge(detail.health)}
              <span className="badge">{detail.nodeCount} 节点</span>
              <span className="badge">{detail.dag.loras.length} LoRA</span>
              <span className="badge badge-accent">{detail.imageCount} 张实测图</span>
              <button
                type="button"
                className="btn btn-sm"
                style={{ marginLeft: 'auto' }}
                onClick={async () => {
                  await copyToClipboard(detail.rawText);
                  onNotify('已复制工作流 JSON');
                }}
              >
                <Copy size={12} /> 复制 JSON
              </button>
              <button
                type="button"
                className="btn btn-sm"
                onClick={() => {
                  const blob = new Blob([detail.rawText], { type: 'application/json' });
                  const url = URL.createObjectURL(blob);
                  const a = document.createElement('a');
                  a.href = url;
                  a.download = `${detail.name.split('/').pop() || 'workflow'}.json`;
                  a.click();
                  setTimeout(() => URL.revokeObjectURL(url), 1000);
                }}
              >
                <Download size={12} /> 导出
              </button>
            </div>

            {detail.health === 'error' && detail.healthInfo.errorMessage && (
              <div style={{ padding: 10, borderRadius: 8, background: 'var(--red-soft)', color: 'var(--red)', fontSize: 12 }}>
                <strong>最近冒烟失败 ({detail.healthInfo.errorKind || 'error'})：</strong>
                <div style={{ marginTop: 4, fontFamily: 'monospace', fontSize: 11 }}>{detail.healthInfo.errorMessage}</div>
              </div>
            )}

            <div className="detail-section">
              <h4>交互式管线拓扑图（点击节点查参数）</h4>
              <MiniDagSvg
                nodes={detail.dag.nodes}
                edges={detail.dag.edges}
                activeNodeId={activeNodeId}
                onSelectNode={setActiveNodeId}
              />
              {activeNode && (
                <div style={{ padding: 10, borderRadius: 8, background: 'var(--bg)', border: '1px solid var(--border)', fontSize: 12 }}>
                  <div style={{ fontWeight: 700 }}>#{activeNode.id} {activeNode.title} <span style={{ color: 'var(--fg-muted)', fontWeight: 400 }}>({activeNode.type})</span></div>
                  <div style={{ color: 'var(--fg-muted)', margin: '3px 0 6px' }}>{activeNode.role}</div>
                  {activeNode.params.length > 0 ? (
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 3, fontFamily: 'monospace', fontSize: 11.5 }}>
                      {activeNode.params.map(([k, v], i) => (
                        <div key={i}><span style={{ color: 'var(--fg-muted)' }}>{k}:</span> {v}</div>
                      ))}
                    </div>
                  ) : (
                    <div style={{ color: 'var(--fg-muted)' }}>无直接参数</div>
                  )}
                </div>
              )}
            </div>

            <div className="detail-section">
              <h4>该工作流的出图记录 ({detail.imageCount})</h4>
              {detail.images.length > 0 ? (
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(4, 1fr)', gap: 6 }}>
                  {detail.images.slice(0, 16).map((img) => (
                    <div
                      key={img.id}
                      style={{ cursor: 'pointer', borderRadius: 7, overflow: 'hidden', aspectRatio: '1', border: '1px solid var(--border)', background: 'var(--bg-soft)' }}
                      onClick={() => onOpenAsset(img.id, { uiSig: detail.uiSig })}
                      title={`${img.name} · 点击在图库中定位`}
                    >
                      <img src={apiUrl('thumb', { id: img.id, v: img.mtime })} alt={img.name} style={{ width: '100%', height: '100%', objectFit: 'cover' }} />
                    </div>
                  ))}
                </div>
              ) : (
                <div style={{ fontSize: 12, color: 'var(--fg-muted)' }}>暂无关联出图（点顶部「补索引」后自动关联）</div>
              )}
            </div>
          </div>
        </aside>
      )}
    </div>
  );
}
