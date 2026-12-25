import React, { useEffect, useMemo, useState } from 'react';
import { X } from 'lucide-react';
import { apiGet } from '../api';

interface CalendarDay {
  day: string;
  count: number;
  curated: number;
}

export function buildCalendarWeeks(days: CalendarDay[], now = new Date()) {
  const map = new Map<string, CalendarDay>();
  for (const d of days || []) map.set(d.day, d);

  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const start = new Date(today);
  // Align strictly to Sunday 26 weeks ago
  start.setDate(start.getDate() - 26 * 7 - start.getDay());

  const cols: Array<Array<{ iso: string; count: number; curated: number; future: boolean }>> = [];
  const cur = new Date(start);
  let total = 0;
  let active = 0;

  while (cur <= today || cur.getDay() !== 0) {
    if (cols.length === 0 || cur.getDay() === 0) cols.push([]);
    const iso = `${cur.getFullYear()}-${String(cur.getMonth() + 1).padStart(2, '0')}-${String(cur.getDate()).padStart(2, '0')}`;
    const hit = map.get(iso);
    const count = hit?.count || 0;
    const curated = hit?.curated || 0;
    if (count > 0 && cur <= today) {
      total += count;
      active++;
    }
    cols[cols.length - 1].push({ iso, count, curated, future: cur > today });
    cur.setDate(cur.getDate() + 1);
    if (cols.length > 29) break;
  }
  return { weeks: cols, totalInWindow: total, activeDays: active };
}

export function CalendarHeatmap({
  selectedDay,
  onSelectDay,
  revision,
}: {
  selectedDay: string;
  onSelectDay: (day: string) => void;
  revision: number;
}) {
  const [data, setData] = useState<{ days: CalendarDay[]; maxCount: number } | null>(null);

  useEffect(() => {
    const ctrl = new AbortController();
    apiGet<{ days: CalendarDay[]; maxCount: number }>('calendar', { days: 196 }, ctrl.signal)
      .then(setData)
      .catch(() => {});
    return () => ctrl.abort();
  }, [revision]);

  const { weeks, totalInWindow, activeDays } = useMemo(
    () => buildCalendarWeeks(data?.days || []),
    [data],
  );

  function cellColor(count: number): string {
    if (count <= 0) return 'var(--bg-soft)';
    const max = Math.max(8, data?.maxCount || 20);
    const r = count / max;
    if (r < 0.2) return 'rgba(59, 130, 246, 0.30)';
    if (r < 0.45) return 'rgba(59, 130, 246, 0.55)';
    if (r < 0.75) return 'rgba(59, 130, 246, 0.80)';
    return '#2563eb';
  }

  return (
    <div
      style={{
        padding: '10px 14px',
        borderBottom: '1px solid var(--border)',
        background: 'var(--bg-elev)',
        display: 'flex',
        flexDirection: 'column',
        gap: 8,
        flex: 'none',
      }}
    >
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', fontSize: 12, flexWrap: 'wrap', gap: 6 }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
          <strong>出图日历热力图（近 6 个月）</strong>
          <span style={{ color: 'var(--fg-muted)' }}>
            共 {totalInWindow} 张 · 活跃 {activeDays} 天 · 点击任意日期格子筛选当天出图
          </span>
        </div>
        {selectedDay && (
          <button type="button" className="chip active" onClick={() => onSelectDay('')}>
            已锁定日期：{selectedDay} <X size={11} />
          </button>
        )}
      </div>

      <div style={{ display: 'flex', gap: 3, overflowX: 'auto', paddingBottom: 2 }}>
        {weeks.map((week, wi) => (
          <div key={wi} style={{ display: 'flex', flexDirection: 'column', gap: 3 }}>
            {week.map((cell) => {
              if (cell.future) return <div key={cell.iso} style={{ width: 13, height: 13 }} />;
              const isSelected = selectedDay === cell.iso;
              return (
                <button
                  key={cell.iso}
                  type="button"
                  title={`${cell.iso}：出图 ${cell.count} 张${cell.curated ? `（精选 ${cell.curated}）` : ''}`}
                  onClick={() => onSelectDay(isSelected ? '' : cell.iso)}
                  style={{
                    width: 13,
                    height: 13,
                    padding: 0,
                    borderRadius: 3,
                    border: isSelected ? '2px solid var(--amber)' : '1px solid var(--border)',
                    background: cellColor(cell.count),
                    cursor: 'pointer',
                  }}
                />
              );
            })}
          </div>
        ))}
      </div>
    </div>
  );
}
