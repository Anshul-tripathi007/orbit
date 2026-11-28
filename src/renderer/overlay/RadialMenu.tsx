import { useCallback, useEffect, useMemo, useRef, useState, type DragEvent, type KeyboardEvent, type PointerEvent } from 'react';
import { buildRing, describeSelection, kindForMime } from '@shared/catalog';
import type { FileInfo, FileKind, OverlayPayload, RingGroup, RingItem, RingLeaf } from '@shared/types';
import { Icon } from '../components/Icon';
import {
  C, R_CANCEL, R_INNER_IN, R_INNER_OUT, R_OUTER_IN, R_OUTER_OUT, SIZE,
  hitTest, innerArc, innerLayout, outerLayout, polar, sectorPath, type Hit
} from './geometry';

type Focus = { level: 'inner'; index: number } | { level: 'outer'; index: number } | null;

/** Ring offered in drop mode when the dragged files' types are unknown until the drop. */
function genericDropRing(): RingItem[] {
  const fake = (kind: FileKind, ext: string): FileInfo => ({ path: `/x.${ext}`, name: `x.${ext}`, ext, size: 0, kind, isDirectory: false });
  return buildRing([fake('image', 'heic'), fake('video', 'mov'), fake('audio', 'wav'), fake('pdf', 'pdf'), fake('document', 'docx'), fake('data', 'xlsx')]);
}

function ringFromDrag(e: DragEvent): RingItem[] {
  const items = Array.from(e.dataTransfer.items).filter((i) => i.kind === 'file');
  if (!items.length) return [];
  const files: FileInfo[] = items.map((i, n) => {
    const kind = i.type ? kindForMime(i.type) : 'other';
    return { path: `/drop-${n}`, name: `file ${n + 1}`, ext: '', size: 0, kind, isDirectory: false };
  });
  if (files.every((f) => f.kind === 'other')) return genericDropRing();
  return buildRing(files);
}

function SliceLabel({ item, x, y, active, outer }: { item: RingItem; x: number; y: number; active: boolean; outer?: boolean }) {
  const isFormat = item.icon === 'format' || item.icon === 'ratio' || (item.type === 'action' && item.icon === 'resize' && outer) || (item.type === 'action' && item.icon === 'shrink' && outer);
  const color = active ? '#fff' : 'var(--ring-text)';
  if (isFormat) {
    return (
      <text x={x} y={y + 4.5} textAnchor="middle" fontSize={item.label.length > 4 ? 11.5 : 13} fontWeight={650} letterSpacing={0.2} fill={color} style={{ pointerEvents: 'none' }}>
        {item.label}
      </text>
    );
  }
  return (
    <g style={{ pointerEvents: 'none', color }}>
      <g transform={`translate(${x - 9}, ${y - 16})`}>
        <Icon name={item.icon} size={18} />
      </g>
      <text x={x} y={y + 15} textAnchor="middle" fontSize={10.5} fontWeight={560} fill={color}>
        {item.label}
      </text>
    </g>
  );
}

export function RadialMenu({ payload, onChoose, onCancel, onDropFiles }: {
  payload: OverlayPayload;
  onChoose: (leaf: RingLeaf, paths?: string[]) => void;
  onCancel: () => void;
  onDropFiles: (paths: string[]) => void;
}) {
  const [items, setItems] = useState<RingItem[]>(payload.items);
  const [title, setTitle] = useState({ title: payload.title, subtitle: payload.subtitle });
  const [hover, setHover] = useState<Hit>({ zone: 'outside' });
  const [openGroup, setOpenGroup] = useState<number | null>(null);
  const [focus, setFocus] = useState<Focus>(null);
  const [closing, setClosing] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const svgRef = useRef<SVGSVGElement>(null);
  const pressRef = useRef<{ x: number; y: number; moved: boolean } | null>(null);
  const openTimer = useRef<number | null>(null);

  useEffect(() => {
    setItems(payload.items);
    setTitle({ title: payload.title, subtitle: payload.subtitle });
    setHover({ zone: 'outside' });
    setOpenGroup(null);
    setFocus(null);
    setClosing(false);
    requestAnimationFrame(() => rootRef.current?.focus());
  }, [payload]);

  const inner = useMemo(() => innerLayout(items.length), [items.length]);
  const group = openGroup !== null && items[openGroup]?.type === 'group' ? (items[openGroup] as RingGroup) : null;
  const outer = useMemo(() => {
    if (openGroup === null || !group) return null;
    const [a0, a1] = innerArc(openGroup, inner);
    return outerLayout(group.children.length, (a0 + a1) / 2);
  }, [openGroup, group, inner]);

  const scheduleOpen = useCallback((index: number | null) => {
    if (openTimer.current) window.clearTimeout(openTimer.current);
    openTimer.current = null;
    if (index === null) return setOpenGroup(null);
    openTimer.current = window.setTimeout(() => setOpenGroup(index), payload.reducedMotion ? 0 : 70);
  }, [payload.reducedMotion]);

  const localPoint = (clientX: number, clientY: number): [number, number] => {
    const rect = svgRef.current!.getBoundingClientRect();
    return [((clientX - rect.left) / rect.width) * SIZE, ((clientY - rect.top) / rect.height) * SIZE];
  };

  const evaluate = useCallback((x: number, y: number): Hit => {
    const h = hitTest(x, y, items.length, group ? { parent: openGroup!, count: group.children.length } : null);
    setHover(h);
    setFocus(null);
    if (h.zone === 'inner') {
      const it = items[h.index];
      if (it?.type === 'group') {
        if (openGroup !== h.index) scheduleOpen(h.index);
      } else if (openGroup !== null) scheduleOpen(null);
    }
    return h;
  }, [items, group, openGroup, scheduleOpen]);

  const choose = useCallback((leaf: RingLeaf, paths?: string[]) => {
    setClosing(true);
    onChoose(leaf, paths);
  }, [onChoose]);

  const cancel = useCallback(() => {
    setClosing(true);
    onCancel();
  }, [onCancel]);

  const activateHit = useCallback((h: Hit, paths?: string[]) => {
    if (h.zone === 'cancel' || h.zone === 'outside') return cancel();
    if (h.zone === 'inner') {
      const it = items[h.index];
      if (!it) return;
      if (it.type === 'group') {
        if (paths) onDropFiles(paths); // dropped on a group: reopen the ring for these files
        else setOpenGroup(openGroup === h.index ? null : h.index);
        return;
      }
      return choose(it, paths);
    }
    if (h.zone === 'outer' && group) {
      const leaf = group.children[h.index];
      if (leaf) choose(leaf, paths);
    }
  }, [items, group, openGroup, choose, cancel, onDropFiles]);

  // ── pointer ──
  const onPointerMove = (e: PointerEvent) => {
    const [x, y] = localPoint(e.clientX, e.clientY);
    if (pressRef.current && Math.hypot(x - pressRef.current.x, y - pressRef.current.y) > 8) pressRef.current.moved = true;
    evaluate(x, y);
  };
  const onPointerDown = (e: PointerEvent) => {
    const [x, y] = localPoint(e.clientX, e.clientY);
    pressRef.current = { x, y, moved: false };
  };
  const onPointerUp = (e: PointerEvent) => {
    const [x, y] = localPoint(e.clientX, e.clientY);
    const press = pressRef.current;
    pressRef.current = null;
    const h = evaluate(x, y);
    // Press-drag-release on a group slice does nothing (the submenu is already open on hover).
    if (press?.moved && h.zone === 'inner' && items[h.index]?.type === 'group') return;
    activateHit(h);
  };

  // ── OS drag-and-drop (drop mode and dragging onto the ring in select mode) ──
  const onDragEnter = (e: DragEvent) => {
    e.preventDefault();
    if (payload.mode === 'drop' && items.length === 0) {
      const ring = ringFromDrag(e);
      setItems(ring);
      const count = Array.from(e.dataTransfer.items).filter((i) => i.kind === 'file').length;
      setTitle(count ? { title: `${count} file${count > 1 ? 's' : ''}`, subtitle: 'Release over an action' } : describeSelection([]));
    }
  };
  const onDragOver = (e: DragEvent) => {
    e.preventDefault();
    e.dataTransfer.dropEffect = 'copy';
    const [x, y] = localPoint(e.clientX, e.clientY);
    evaluate(x, y);
  };
  const onDrop = (e: DragEvent) => {
    e.preventDefault();
    const paths = Array.from(e.dataTransfer.files).map((f) => window.orbit.getPathForFile(f)).filter(Boolean);
    const [x, y] = localPoint(e.clientX, e.clientY);
    const h = hitTest(x, y, items.length, group ? { parent: openGroup!, count: group.children.length } : null);
    if (!paths.length) return cancel();
    activateHit(h, paths);
  };

  // ── keyboard ──
  const onKeyDown = (e: KeyboardEvent) => {
    const k = e.key;
    if (k === 'Escape') {
      e.preventDefault();
      if (focus?.level === 'outer' || openGroup !== null) {
        setOpenGroup(null);
        setFocus(openGroup !== null ? { level: 'inner', index: openGroup } : null);
      } else cancel();
      return;
    }
    const n = items.length;
    if (!n) return;
    const next = (dir: 1 | -1) => {
      if (focus?.level === 'outer' && group) {
        const m = group.children.length;
        setFocus({ level: 'outer', index: (focus.index + dir + m) % m });
      } else {
        const cur = focus?.level === 'inner' ? focus.index : dir === 1 ? -1 : 0;
        setFocus({ level: 'inner', index: (cur + dir + n) % n });
        setOpenGroup(null);
      }
    };
    if (k === 'ArrowRight' || k === 'ArrowDown' || (k === 'Tab' && !e.shiftKey)) {
      e.preventDefault();
      if (k === 'ArrowRight' && focus?.level === 'inner' && items[focus.index]?.type === 'group') {
        setOpenGroup(focus.index);
        setFocus({ level: 'outer', index: 0 });
      } else next(1);
    } else if (k === 'ArrowLeft' || k === 'ArrowUp' || (k === 'Tab' && e.shiftKey)) {
      e.preventDefault();
      if (k === 'ArrowLeft' && focus?.level === 'outer') {
        setFocus({ level: 'inner', index: openGroup ?? 0 });
        setOpenGroup(null);
      } else next(-1);
    } else if (k === 'Backspace' && focus?.level === 'outer') {
      setFocus({ level: 'inner', index: openGroup ?? 0 });
      setOpenGroup(null);
    } else if (k === 'Enter' || k === ' ') {
      e.preventDefault();
      if (focus?.level === 'outer' && group) {
        const leaf = group.children[focus.index];
        if (leaf) choose(leaf);
      } else if (focus?.level === 'inner') {
        const it = items[focus.index]!;
        if (it.type === 'group') {
          setOpenGroup(focus.index);
          setFocus({ level: 'outer', index: 0 });
        } else choose(it);
      } else setFocus({ level: 'inner', index: 0 });
    } else if (/^[1-9]$/.test(k)) {
      const idx = Number(k) - 1;
      const list = focus?.level === 'outer' && group ? group.children : items;
      const it = list[idx];
      if (!it) return;
      if (it.type === 'group') {
        setOpenGroup(idx);
        setFocus({ level: 'outer', index: 0 });
      } else choose(it);
    }
  };

  // ── derived display ──
  const activeInner = focus?.level === 'inner' ? focus.index : hover.zone === 'inner' ? hover.index : openGroup;
  const activeOuter = focus?.level === 'outer' ? focus.index : hover.zone === 'outer' ? hover.index : null;
  const activeItem: RingItem | undefined =
    activeOuter !== null && group ? group.children[activeOuter] : activeInner !== null && activeInner !== undefined ? items[activeInner] : undefined;
  const cancelHover = hover.zone === 'cancel' && !focus;
  const centerTitle = cancelHover ? 'Cancel' : activeItem ? (activeItem.type === 'action' ? activeItem.hint ?? activeItem.label : activeItem.label) : title.title;
  const centerSub = cancelHover ? 'Esc' : activeItem ? (activeItem.type === 'group' ? `${activeItem.children.length} options` : title.title) : title.subtitle;
  const activeId = activeItem ? `slice-${activeItem.id.replace(/[^a-zA-Z0-9_-]/g, '_')}` : undefined;

  const dark = payload.theme === 'dark';
  const style = {
    '--ring-bg': dark ? 'rgba(34,34,42,0.86)' : 'rgba(250,250,253,0.9)',
    '--ring-slice': dark ? 'rgba(255,255,255,0.06)' : 'rgba(20,20,40,0.045)',
    '--ring-slice-hover': dark ? '#7c77ff' : '#5b55e6',
    '--ring-text': dark ? '#ececf1' : '#1f1f27',
    '--ring-muted': dark ? '#a0a0ab' : '#6b6b76',
    '--ring-stroke': dark ? 'rgba(255,255,255,0.10)' : 'rgba(0,0,0,0.08)'
  } as React.CSSProperties;

  return (
    <div
      ref={rootRef}
      tabIndex={0}
      role="menu"
      aria-label={`Orbit conversions for ${title.title}`}
      aria-activedescendant={activeId}
      onKeyDown={onKeyDown}
      onDragEnter={onDragEnter}
      onDragOver={onDragOver}
      onDrop={onDrop}
      className="outline-none"
      style={{ width: SIZE, height: SIZE, ...style }}
    >
      <div
        className={`ring-root ${payload.reducedMotion ? 'ring-static' : ''} ${closing ? 'ring-closing' : ''}`}
        style={{ width: SIZE, height: SIZE }}
      >
        <svg
          ref={svgRef}
          width={SIZE}
          height={SIZE}
          viewBox={`0 0 ${SIZE} ${SIZE}`}
          onPointerMove={onPointerMove}
          onPointerDown={onPointerDown}
          onPointerUp={onPointerUp}
          onPointerLeave={() => !pressRef.current && setHover({ zone: 'outside' })}
          style={{ overflow: 'visible' }}
        >
          <defs>
            <filter id="ring-shadow" x="-30%" y="-30%" width="160%" height="160%">
              <feDropShadow dx="0" dy="10" stdDeviation="16" floodColor="#0b0b1e" floodOpacity={dark ? 0.55 : 0.22} />
            </filter>
            <radialGradient id="glass" cx="50%" cy="35%" r="70%">
              <stop offset="0%" stopColor={dark ? 'rgba(60,60,74,0.92)' : 'rgba(255,255,255,0.96)'} />
              <stop offset="100%" stopColor={dark ? 'rgba(28,28,36,0.9)' : 'rgba(240,240,247,0.92)'} />
            </radialGradient>
          </defs>

          {/* outer submenu */}
          {group && outer && (
            <g className="ring-outer" key={`outer-${openGroup}`}>
              <path d={sectorPath(R_OUTER_IN - 4, R_OUTER_OUT + 4, outer.start - 1, outer.end + 1, 0)} fill="url(#glass)" stroke="var(--ring-stroke)" filter="url(#ring-shadow)" />
              {group.children.map((child, i) => {
                const a0 = outer.start + i * outer.span;
                const a1 = a0 + outer.span;
                const [lx, ly] = polar((R_OUTER_IN + R_OUTER_OUT) / 2, (a0 + a1) / 2);
                const active = activeOuter === i;
                return (
                  <g key={child.id} id={`slice-${child.id.replace(/[^a-zA-Z0-9_-]/g, '_')}`} role="menuitem" aria-label={child.hint ?? child.label} className="ring-slice" style={{ animationDelay: `${i * 14}ms` }}>
                    <path d={sectorPath(R_OUTER_IN, R_OUTER_OUT, a0, a1)} fill={active ? 'var(--ring-slice-hover)' : 'var(--ring-slice)'} className="transition-[fill] duration-100" />
                    <SliceLabel item={child} x={lx} y={ly} active={active} outer />
                  </g>
                );
              })}
            </g>
          )}

          {/* inner ring */}
          <circle cx={C} cy={C} r={R_INNER_OUT + 6} fill="url(#glass)" stroke="var(--ring-stroke)" filter="url(#ring-shadow)" />
          {items.map((item, i) => {
            const [a0, a1] = innerArc(i, inner);
            const [lx, ly] = polar((R_INNER_IN + R_INNER_OUT) / 2 + 4, (a0 + a1) / 2);
            const active = activeInner === i;
            const groupOpen = openGroup === i;
            return (
              <g
                key={item.id}
                id={`slice-${item.id.replace(/[^a-zA-Z0-9_-]/g, '_')}`}
                role="menuitem"
                aria-haspopup={item.type === 'group' ? 'menu' : undefined}
                aria-expanded={item.type === 'group' ? groupOpen : undefined}
                aria-label={item.type === 'action' ? item.hint ?? item.label : `${item.label} submenu`}
                className="ring-slice"
                style={{ animationDelay: `${i * 12}ms` }}
              >
                <path
                  d={sectorPath(R_INNER_IN, R_INNER_OUT, a0, a1)}
                  fill={active ? 'var(--ring-slice-hover)' : 'var(--ring-slice)'}
                  className="transition-[fill] duration-100"
                />
                {item.type === 'group' && (
                  <path d={sectorPath(R_INNER_OUT - 5, R_INNER_OUT - 2, a0 + inner.span * 0.35, a1 - inner.span * 0.35, 0)} fill={active ? 'rgba(255,255,255,0.8)' : 'var(--ring-muted)'} opacity={0.6} />
                )}
                <SliceLabel item={item} x={lx} y={ly} active={active} />
              </g>
            );
          })}

          {/* center / cancel zone */}
          <circle cx={C} cy={C} r={R_CANCEL} fill={cancelHover ? 'rgba(220,59,59,0.14)' : dark ? 'rgba(255,255,255,0.04)' : 'rgba(0,0,0,0.03)'} stroke="var(--ring-stroke)" className="transition-[fill] duration-100" />
          {cancelHover ? (
            <g transform={`translate(${C - 11}, ${C - 18})`} style={{ color: '#dc3b3b' }}>
              <Icon name="x" size={22} />
            </g>
          ) : null}
          <foreignObject x={C - R_CANCEL + 4} y={C - (cancelHover ? 2 : 22)} width={(R_CANCEL - 4) * 2} height={44} style={{ pointerEvents: 'none' }}>
            <div className="flex h-full flex-col items-center justify-start text-center leading-tight" style={{ color: 'var(--ring-text)' }}>
              <div className="w-full truncate px-0.5 text-[11px] font-semibold" title={centerTitle}>{centerTitle}</div>
              <div className="w-full truncate text-[10px]" style={{ color: 'var(--ring-muted)' }}>{centerSub}</div>
            </div>
          </foreignObject>
        </svg>
      </div>
      <div aria-live="polite" className="sr-only">{activeItem ? (activeItem.type === 'action' ? activeItem.hint ?? activeItem.label : `${activeItem.label}, submenu`) : ''}</div>
    </div>
  );
}
