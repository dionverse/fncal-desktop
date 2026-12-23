'use strict';

// Geometry for the frameless widget. The native window contains a transparent
// SHADOW_INSET border around the visible card. Windows display/workArea values
// and BrowserWindow bounds are all in DIP, so the same numbers work at every
// display scale (100%, 125%, 150%, ...). All functions here are pure so the
// multi-monitor/negative-origin cases can be unit tested without Electron.

const SHADOW_INSET = 10;
const SNAP_THRESHOLD = 20;
const EDGE_H = new Set(['left', 'right']);
const EDGE_V = new Set(['top', 'bottom']);

function finite(value, fallback = 0) {
  const n = Number(value);
  return Number.isFinite(n) ? n : fallback;
}

function normalizeWorkArea(area) {
  return {
    x: Math.round(finite(area && area.x)),
    y: Math.round(finite(area && area.y)),
    width: Math.max(0, Math.round(finite(area && area.width))),
    height: Math.max(0, Math.round(finite(area && area.height))),
  };
}

function visualBounds(bounds, pad = SHADOW_INSET) {
  const x = Math.round(finite(bounds && bounds.x));
  const y = Math.round(finite(bounds && bounds.y));
  const width = Math.max(1, Math.round(finite(bounds && bounds.width, 1)));
  const height = Math.max(1, Math.round(finite(bounds && bounds.height, 1)));
  const inset = Math.max(0, Math.round(finite(pad)));
  return { x: x + inset, y: y + inset, width: Math.max(0, width - inset * 2), height: Math.max(0, height - inset * 2) };
}

// Detect proximity using the visible card edge, not the transparent window
// border. The threshold zone is measured from the work-area edge on both sides.
// Returned bounds put the CARD `gap` DIP inside the edge (gap 0 = flush); only
// the transparent shadow padding may reach the edge.
function snapBounds(bounds, workAreaInput, options = {}) {
  const pad = Math.max(0, Math.round(finite(options.pad, SHADOW_INSET)));
  const threshold = Math.max(1, finite(options.threshold, SNAP_THRESHOLD));
  const gap = Math.max(0, Math.round(finite(options.gap, 0)));
  const preferH = EDGE_H.has(options.preferHorizontal) ? options.preferHorizontal : null;
  const preferV = EDGE_V.has(options.preferVertical) ? options.preferVertical : null;
  const wa = normalizeWorkArea(workAreaInput);
  const width = Math.max(1, Math.round(finite(bounds.width, 1)));
  const height = Math.max(1, Math.round(finite(bounds.height, 1)));
  const x = Math.round(finite(bounds.x));
  const y = Math.round(finite(bounds.y));
  const visW = width - pad * 2;
  const visH = height - pad * 2;
  let nx = x;
  let ny = y;
  let horizontal = null;
  let vertical = null;

  if (visW > 0 && visW <= wa.width) {
    const maxOffset = wa.width - visW;
    const gx = Math.min(gap, Math.floor(maxOffset / 2));
    // Catch from the work-area edge (symmetric threshold zone), then land the
    // visible card `gx` inside it.
    const leftEdge = (x + pad) - wa.x;
    const rightEdge = (wa.x + wa.width) - (x + width - pad);
    const candidates = [];
    if (Math.abs(leftEdge) <= threshold) candidates.push({ side: 'left', gap: Math.abs(leftEdge), x: wa.x + gx - pad });
    if (Math.abs(rightEdge) <= threshold) candidates.push({ side: 'right', gap: Math.abs(rightEdge), x: wa.x + wa.width - gx - width + pad });
    candidates.sort((a, b) => (a.gap - b.gap) || ((a.side === preferH ? 0 : 1) - (b.side === preferH ? 0 : 1)));
    if (candidates.length) {
      horizontal = candidates[0].side;
      nx = candidates[0].x;
    }
  }

  if (visH > 0 && visH <= wa.height) {
    const maxOffset = wa.height - visH;
    const gy = Math.min(gap, Math.floor(maxOffset / 2));
    const topEdge = (y + pad) - wa.y;
    const bottomEdge = (wa.y + wa.height) - (y + height - pad);
    const candidates = [];
    if (Math.abs(topEdge) <= threshold) candidates.push({ side: 'top', gap: Math.abs(topEdge), y: wa.y + gy - pad });
    if (Math.abs(bottomEdge) <= threshold) candidates.push({ side: 'bottom', gap: Math.abs(bottomEdge), y: wa.y + wa.height - gy - height + pad });
    candidates.sort((a, b) => (a.gap - b.gap) || ((a.side === preferV ? 0 : 1) - (b.side === preferV ? 0 : 1)));
    if (candidates.length) {
      vertical = candidates[0].side;
      ny = candidates[0].y;
    }
  }

  return {
    snapped: Boolean(horizontal || vertical),
    horizontal,
    vertical,
    bounds: { x: nx, y: ny, width, height },
  };
}

function anchorFromSnap(snapResult, workAreaInput, displayId = null) {
  if (!snapResult || !snapResult.snapped) return null;
  const wa = normalizeWorkArea(workAreaInput);
  const visual = visualBounds(snapResult.bounds);
  const maxOffsetX = Math.max(0, wa.width - visual.width);
  const maxOffsetY = Math.max(0, wa.height - visual.height);
  return {
    horizontal: EDGE_H.has(snapResult.horizontal) ? snapResult.horizontal : null,
    vertical: EDGE_V.has(snapResult.vertical) ? snapResult.vertical : null,
    offsetX: Math.max(0, Math.min(maxOffsetX, Math.round(visual.x - wa.x))),
    offsetY: Math.max(0, Math.min(maxOffsetY, Math.round(visual.y - wa.y))),
    displayId: displayId == null ? null : String(displayId),
  };
}

function normalizeAnchor(anchor) {
  if (!anchor || typeof anchor !== 'object') return null;
  const horizontal = EDGE_H.has(anchor.horizontal) ? anchor.horizontal : null;
  const vertical = EDGE_V.has(anchor.vertical) ? anchor.vertical : null;
  if (!horizontal && !vertical) return null;
  return {
    horizontal,
    vertical,
    offsetX: Math.max(0, Math.round(finite(anchor.offsetX))),
    offsetY: Math.max(0, Math.round(finite(anchor.offsetY))),
    displayId: anchor.displayId == null ? null : String(anchor.displayId),
  };
}

// Re-create the exact outer bounds for a stored dock anchor on a display's
// current workArea. This also re-anchors after scale/resolution/taskbar changes.
// `gap` keeps the visible card slightly off the edge so it does not look
// cramped against the screen border.
function boundsForDock(anchorInput, workAreaInput, widthInput, heightInput, options = {}) {
  const anchor = normalizeAnchor(anchorInput);
  if (!anchor) return null;
  const pad = Math.max(0, Math.round(finite(options.pad, SHADOW_INSET)));
  const gap = Math.max(0, Math.round(finite(options.gap, 0)));
  const wa = normalizeWorkArea(workAreaInput);
  const width = Math.max(1, Math.round(finite(widthInput, 1)));
  const height = Math.max(1, Math.round(finite(heightInput, 1)));
  const visual = visualBounds({ x: 0, y: 0, width, height }, pad);
  const maxX = Math.max(0, wa.width - visual.width);
  const maxY = Math.max(0, wa.height - visual.height);
  const gx = Math.min(gap, Math.floor(maxX / 2));
  const gy = Math.min(gap, Math.floor(maxY / 2));
  let visualX;
  let visualY;
  if (anchor.horizontal === 'left') visualX = gx;
  else if (anchor.horizontal === 'right') visualX = maxX - gx;
  else visualX = Math.max(gx, Math.min(maxX - gx, anchor.offsetX));
  if (anchor.vertical === 'top') visualY = gy;
  else if (anchor.vertical === 'bottom') visualY = maxY - gy;
  else visualY = Math.max(gy, Math.min(maxY - gy, anchor.offsetY));
  return {
    x: wa.x + visualX - pad,
    y: wa.y + visualY - pad,
    width,
    height,
  };
}

// Keep a non-docked remembered window reachable. Electron accepts negative
// coordinates for monitors left/above the primary display.
function normalizeSavedBounds(saved, workAreaInput) {
  const wa = normalizeWorkArea(workAreaInput);
  const width = Math.max(1, Math.round(finite(saved && saved.width, 1)));
  const height = Math.max(1, Math.round(finite(saved && saved.height, 1)));
  const vis = visualBounds({ x: roundOr(saved && saved.x, wa.x), y: roundOr(saved && saved.y, wa.y), width, height });
  const minVisible = 72;
  const minX = wa.x - vis.width + minVisible;
  const maxX = wa.x + wa.width - minVisible;
  const minY = wa.y;
  const maxY = wa.y + wa.height - minVisible;
  return {
    x: Math.max(minX, Math.min(maxX, roundOr(saved && saved.x, wa.x))),
    y: Math.max(minY, Math.min(maxY, roundOr(saved && saved.y, wa.y))),
    width,
    height,
  };
}

// Anchor for an existing docked window at `bounds`: the stored sides are kept
// and only the offsets are refreshed. A temporarily smaller work area or an
// exact-fit tie between left and right must never rewrite the stored side.
function anchorForBounds(anchorInput, workAreaInput, boundsInput, options = {}) {
  const stored = normalizeAnchor(anchorInput);
  if (!stored) return null;
  const pad = Math.max(0, Math.round(finite(options.pad, SHADOW_INSET)));
  const wa = normalizeWorkArea(workAreaInput);
  const visual = visualBounds(boundsInput, pad);
  return {
    horizontal: stored.horizontal,
    vertical: stored.vertical,
    offsetX: Math.max(0, Math.min(Math.max(0, wa.width - visual.width), Math.round(visual.x - wa.x))),
    offsetY: Math.max(0, Math.min(Math.max(0, wa.height - visual.height), Math.round(visual.y - wa.y))),
    displayId: stored.displayId,
  };
}

// Re-anchor a docked window after a resize or display change. Anchored sides
// are re-derived from the stored gap; a free axis keeps the window's current
// position (e.g. the unanchored edge was just resized) instead of snapping
// back to a stale offset.
function reanchorBounds(anchorInput, workAreaInput, currentInput, options = {}) {
  const stored = normalizeAnchor(anchorInput);
  if (!stored) return null;
  const pad = Math.max(0, Math.round(finite(options.pad, SHADOW_INSET)));
  const wa = normalizeWorkArea(workAreaInput);
  const width = Math.max(1, Math.round(finite(currentInput && currentInput.width, 1)));
  const height = Math.max(1, Math.round(finite(currentInput && currentInput.height, 1)));
  const current = { x: Math.round(finite(currentInput && currentInput.x)), y: Math.round(finite(currentInput && currentInput.y)), width, height };
  const visual = visualBounds(current, pad);
  const bounds = boundsForDock({
    ...stored,
    offsetX: stored.horizontal ? stored.offsetX : visual.x - wa.x,
    offsetY: stored.vertical ? stored.offsetY : visual.y - wa.y,
  }, wa, width, height, { pad, gap: options.gap });
  if (!bounds) return null;
  return { bounds, anchor: anchorForBounds(stored, wa, bounds, { pad }) };
}

function roundOr(value, fallback) {
  const n = Number(value);
  return Number.isFinite(n) ? Math.round(n) : fallback;
}

module.exports = {
  SHADOW_INSET,
  SNAP_THRESHOLD,
  visualBounds,
  snapBounds,
  anchorFromSnap,
  normalizeAnchor,
  boundsForDock,
  normalizeSavedBounds,
  anchorForBounds,
  reanchorBounds,
};
