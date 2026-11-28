/** Pure geometry for the radial menu (kept separate so it can be unit-tested). */

export const SIZE = 560;
export const C = SIZE / 2;
export const R_CANCEL = 46;
export const R_INNER_IN = 58;
export const R_INNER_OUT = 150;
export const R_OUTER_IN = 158;
export const R_OUTER_OUT = 240;
export const GAP_PX = 3;

const rad = (deg: number) => (deg * Math.PI) / 180;

export function polar(r: number, deg: number): [number, number] {
  return [C + r * Math.cos(rad(deg)), C + r * Math.sin(rad(deg))];
}

/** SVG path for an annular sector between angles a0..a1 (degrees, clockwise from +x). */
export function sectorPath(rIn: number, rOut: number, a0: number, a1: number, gap = GAP_PX): string {
  const gi = ((gap / 2 / rIn) * 180) / Math.PI;
  const go = ((gap / 2 / rOut) * 180) / Math.PI;
  const span = a1 - a0;
  if (span >= 359.9) {
    // Full ring: two half arcs.
    const [ox, oy] = polar(rOut, a0);
    const [ox2, oy2] = polar(rOut, a0 + 180);
    const [ix, iy] = polar(rIn, a0);
    const [ix2, iy2] = polar(rIn, a0 + 180);
    return `M${ox},${oy}A${rOut},${rOut} 0 1 1 ${ox2},${oy2}A${rOut},${rOut} 0 1 1 ${ox},${oy}ZM${ix},${iy}A${rIn},${rIn} 0 1 0 ${ix2},${iy2}A${rIn},${rIn} 0 1 0 ${ix},${iy}Z`;
  }
  const [x1, y1] = polar(rOut, a0 + go);
  const [x2, y2] = polar(rOut, a1 - go);
  const [x3, y3] = polar(rIn, a1 - gi);
  const [x4, y4] = polar(rIn, a0 + gi);
  const large = span - 2 * go > 180 ? 1 : 0;
  const largeIn = span - 2 * gi > 180 ? 1 : 0;
  return `M${x1.toFixed(2)},${y1.toFixed(2)}A${rOut},${rOut} 0 ${large} 1 ${x2.toFixed(2)},${y2.toFixed(2)}L${x3.toFixed(2)},${y3.toFixed(2)}A${rIn},${rIn} 0 ${largeIn} 0 ${x4.toFixed(2)},${y4.toFixed(2)}Z`;
}

export interface InnerLayout {
  span: number;
  start: number;
}

/** Inner slices: the first is centred at 12 o'clock. */
export function innerLayout(n: number): InnerLayout {
  const span = 360 / Math.max(1, n);
  return { span, start: -90 - span / 2 };
}

export function innerArc(i: number, l: InnerLayout): [number, number] {
  return [l.start + i * l.span, l.start + (i + 1) * l.span];
}

export interface OuterLayout {
  span: number;
  start: number;
  end: number;
}

/** Submenu arc centred on the parent slice. */
export function outerLayout(m: number, parentMid: number): OuterLayout {
  const span = Math.min(36, 330 / Math.max(1, m));
  const total = span * m;
  const start = parentMid - total / 2;
  return { span, start, end: start + total };
}

export function normDeg(d: number): number {
  return ((d % 360) + 360) % 360;
}

/** Returns true if angle `a` lies within [a0, a1] (degrees, any wrap). */
export function angleWithin(a: number, a0: number, a1: number): boolean {
  const span = a1 - a0;
  if (span >= 360) return true;
  return normDeg(a - a0) <= span;
}

export type Hit =
  | { zone: 'cancel' }
  | { zone: 'inner'; index: number }
  | { zone: 'outer'; index: number }
  | { zone: 'between' }
  | { zone: 'outside' };

export function hitTest(x: number, y: number, n: number, open: { parent: number; count: number } | null): Hit {
  const dx = x - C;
  const dy = y - C;
  const r = Math.hypot(dx, dy);
  const a = (Math.atan2(dy, dx) * 180) / Math.PI;
  if (r < R_INNER_IN - 4) return { zone: 'cancel' };
  const inner = innerLayout(n);
  if (r <= R_INNER_OUT + 4) {
    const idx = Math.floor(normDeg(a - inner.start) / inner.span) % n;
    return { zone: 'inner', index: idx };
  }
  if (open) {
    const [p0, p1] = innerArc(open.parent, inner);
    const o = outerLayout(open.count, (p0 + p1) / 2);
    if (r <= R_OUTER_OUT + 18 && angleWithin(a, o.start, o.end)) {
      if (r < R_OUTER_IN - 2) return { zone: 'between' };
      const idx = Math.min(open.count - 1, Math.floor(normDeg(a - o.start) / o.span));
      return { zone: 'outer', index: idx };
    }
  }
  if (r <= R_OUTER_IN) return { zone: 'between' };
  return { zone: 'outside' };
}
