import React from 'react';
import { Activity, Wifi, WifiOff } from 'lucide-react';
import type { ComfyLiveStatus } from '../types';

export function LiveQueueBar({ status }: { status: ComfyLiveStatus | null }) {
  if (!status) return null;
  const active = status.connected && (status.runningPromptId || status.queueRemaining > 0 || status.progressMax > 0);
  const pct = status.progressMax > 0 ? Math.min(100, Math.round((status.progressValue / status.progressMax) * 100)) : 0;

  return (
    <div
      style={{
        display: 'flex',
        alignItems: 'center',
        gap: 10,
        padding: '4px 14px',
        fontSize: 11.5,
        borderBottom: '1px solid var(--border)',
        background: active ? 'var(--accent-soft)' : 'var(--bg)',
        color: active ? 'var(--accent)' : 'var(--fg-muted)',
        flex: 'none',
      }}
    >
      <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5, fontWeight: 600 }}>
        {status.connected ? (
          <>
            <Wifi size={12} color="var(--green)" />
            <span style={{ color: 'var(--green)' }}>ComfyUI 实时连接</span>
          </>
        ) : (
          <>
            <WifiOff size={12} />
            <span>ComfyUI 未运行（离线浏览模式）</span>
          </>
        )}
      </span>

      {active && (
        <>
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
            <Activity size={12} />
            {status.currentNode ? `执行节点 #${status.currentNode}` : '准备执行中'}
            {status.progressMax > 0 ? ` · 步数 ${status.progressValue}/${status.progressMax} (${pct}%)` : ''}
            {status.queueRemaining > 0 ? ` · 队列剩余 ${status.queueRemaining}` : ''}
          </span>
          <div
            style={{
              flex: '0 1 180px',
              height: 6,
              borderRadius: 99,
              background: 'var(--bg-soft)',
              overflow: 'hidden',
              border: '1px solid var(--border)',
            }}
          >
            <div
              style={{
                width: `${Math.max(6, pct)}%`,
                height: '100%',
                background: 'var(--accent)',
                transition: 'width 0.15s ease',
              }}
            />
          </div>
        </>
      )}

      {status.connected && !active && (
        <span style={{ opacity: 0.85 }}>Agent 出图完成后将自动刷新入库</span>
      )}
    </div>
  );
}
