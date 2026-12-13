export type ViewportTool = "pan" | "magic-erase" | "brush-erase";
export type EraserShape = "circle" | "square";

export interface MagicEraseResult {
  changed: boolean;
  erasedCount: number;
}

/**
 * Flood-fills (or globally erases) pixels whose RGB color is within `tolerance`
 * (max per-channel delta, 0..255) of the seed pixel at `(startX, startY)`.
 * Matched pixels are cleared to straight-alpha transparent `(0, 0, 0, 0)`.
 */
export function magicEraseRegion(
  rgba: Uint8Array,
  width: number,
  height: number,
  startX: number,
  startY: number,
  tolerance: number,
  contiguous = true
): MagicEraseResult {
  if (
    width <= 0 ||
    height <= 0 ||
    startX < 0 ||
    startY < 0 ||
    startX >= width ||
    startY >= height
  ) {
    return { changed: false, erasedCount: 0 };
  }

  const expectedLen = width * height * 4;
  if (rgba.length < expectedLen) {
    return { changed: false, erasedCount: 0 };
  }

  const clampedTol = Math.max(0, Math.min(255, Math.round(tolerance)));
  const seedIdx = startY * width + startX;
  const seedOff = seedIdx * 4;
  const seedA = rgba[seedOff + 3];
  if (seedA === 0) {
    return { changed: false, erasedCount: 0 };
  }

  const seedR = rgba[seedOff];
  const seedG = rgba[seedOff + 1];
  const seedB = rgba[seedOff + 2];

  const matchesSeed = (off: number): boolean => {
    if (rgba[off + 3] === 0) return false;
    const dr = Math.abs(rgba[off] - seedR);
    const dg = Math.abs(rgba[off + 1] - seedG);
    const db = Math.abs(rgba[off + 2] - seedB);
    return dr <= clampedTol && dg <= clampedTol && db <= clampedTol;
  };

  let erasedCount = 0;

  if (!contiguous) {
    const totalPixels = width * height;
    for (let i = 0; i < totalPixels; i++) {
      const off = i * 4;
      if (matchesSeed(off)) {
        rgba[off] = 0;
        rgba[off + 1] = 0;
        rgba[off + 2] = 0;
        rgba[off + 3] = 0;
        erasedCount++;
      }
    }
    return { changed: erasedCount > 0, erasedCount };
  }

  const totalPixels = width * height;
  const visited = new Uint8Array(totalPixels);
  const queue = new Int32Array(totalPixels);
  let head = 0;
  let tail = 0;

  visited[seedIdx] = 1;
  queue[tail++] = seedIdx;

  while (head < tail) {
    const idx = queue[head++];
    const off = idx * 4;
    if (!matchesSeed(off)) {
      continue;
    }

    rgba[off] = 0;
    rgba[off + 1] = 0;
    rgba[off + 2] = 0;
    rgba[off + 3] = 0;
    erasedCount++;

    const x = idx % width;
    const y = (idx - x) / width;

    if (x > 0) {
      const left = idx - 1;
      if (!visited[left]) {
        visited[left] = 1;
        queue[tail++] = left;
      }
    }
    if (x + 1 < width) {
      const right = idx + 1;
      if (!visited[right]) {
        visited[right] = 1;
        queue[tail++] = right;
      }
    }
    if (y > 0) {
      const up = idx - width;
      if (!visited[up]) {
        visited[up] = 1;
        queue[tail++] = up;
      }
    }
    if (y + 1 < height) {
      const down = idx + width;
      if (!visited[down]) {
        visited[down] = 1;
        queue[tail++] = down;
      }
    }
  }

  return { changed: erasedCount > 0, erasedCount };
}

/**
 * Computes the top-left integer image bounds for a brush of `size` centered at `(cx, cy)`.
 */
export function getBrushBounds(
  cx: number,
  cy: number,
  size: number
): { minX: number; minY: number; maxX: number; maxY: number; centerX: number; centerY: number } {
  const s = Math.max(1, Math.round(size));
  const halfFloor = Math.floor(s / 2);
  const minX = cx - halfFloor;
  const minY = cy - halfFloor;
  const maxX = minX + s - 1;
  const maxY = minY + s - 1;
  // Center of the [minX..maxX+1] x [minY..maxY+1] box in pixel-edge coordinates
  const centerX = minX + s * 0.5;
  const centerY = minY + s * 0.5;
  return { minX, minY, maxX, maxY, centerX, centerY };
}

/**
 * Stamps a single circle or square eraser imprint centered at `(cx, cy)`.
 * Returns `true` if at least one non-transparent pixel was cleared.
 */
export function eraseBrushStamp(
  rgba: Uint8Array,
  width: number,
  height: number,
  cx: number,
  cy: number,
  size: number,
  shape: EraserShape
): boolean {
  if (width <= 0 || height <= 0 || rgba.length < width * height * 4) {
    return false;
  }

  const s = Math.max(1, Math.min(512, Math.round(size)));
  const { minX, minY, maxX, maxY, centerX, centerY } = getBrushBounds(cx, cy, s);
  const radius = s * 0.5;
  const radiusSq = radius * radius;

  const startX = Math.max(0, minX);
  const endX = Math.min(width - 1, maxX);
  const startY = Math.max(0, minY);
  const endY = Math.min(height - 1, maxY);

  if (startX > endX || startY > endY) {
    return false;
  }

  let changed = false;

  for (let y = startY; y <= endY; y++) {
    const dy = y + 0.5 - centerY;
    for (let x = startX; x <= endX; x++) {
      if (shape === "circle" && s > 1) {
        const dx = x + 0.5 - centerX;
        if (dx * dx + dy * dy > radiusSq) {
          continue;
        }
      }
      const off = (y * width + x) * 4;
      if (
        rgba[off] !== 0 ||
        rgba[off + 1] !== 0 ||
        rgba[off + 2] !== 0 ||
        rgba[off + 3] !== 0
      ) {
        rgba[off] = 0;
        rgba[off + 1] = 0;
        rgba[off + 2] = 0;
        rgba[off + 3] = 0;
        changed = true;
      }
    }
  }

  return changed;
}

/**
 * Interpolates a continuous eraser stroke from `(x0, y0)` to `(x1, y1)`.
 * Returns `true` if at least one pixel was modified.
 */
export function eraseBrushStroke(
  rgba: Uint8Array,
  width: number,
  height: number,
  x0: number,
  y0: number,
  x1: number,
  y1: number,
  size: number,
  shape: EraserShape
): boolean {
  const dx = x1 - x0;
  const dy = y1 - y0;
  const dist = Math.hypot(dx, dy);
  const stepSpacing = Math.max(1, Math.min(dist, Math.max(1, size * 0.25)));
  const steps = Math.max(1, Math.ceil(dist / stepSpacing));

  let anyChanged = false;
  for (let i = 0; i <= steps; i++) {
    const t = steps === 0 ? 0 : i / steps;
    const px = Math.round(x0 + dx * t);
    const py = Math.round(y0 + dy * t);
    if (eraseBrushStamp(rgba, width, height, px, py, size, shape)) {
      anyChanged = true;
    }
  }
  return anyChanged;
}
