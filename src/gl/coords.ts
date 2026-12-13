import type { HoveredPixel } from "../store/useEditorStore";

export interface ViewportTransform {
  viewportWidth: number;
  viewportHeight: number;
  imageWidth: number;
  imageHeight: number;
  zoom: number;
  panX: number;
  panY: number;
}

export function computeFitZoom(
  viewportWidth: number,
  viewportHeight: number,
  imageWidth: number,
  imageHeight: number,
  padding = 32
): number {
  if (
    viewportWidth <= 0 ||
    viewportHeight <= 0 ||
    imageWidth <= 0 ||
    imageHeight <= 0
  ) {
    return 1;
  }
  const availW = Math.max(16, viewportWidth - padding * 2);
  const availH = Math.max(16, viewportHeight - padding * 2);
  const fit = Math.min(availW / imageWidth, availH / imageHeight);
  return Math.max(0.05, Math.min(fit, 16));
}

export function screenToImagePixel(
  mouseX: number,
  mouseY: number,
  transform: ViewportTransform
): { x: number; y: number } | null {
  const {
    viewportWidth,
    viewportHeight,
    imageWidth,
    imageHeight,
    zoom,
    panX,
    panY,
  } = transform;

  if (imageWidth <= 0 || imageHeight <= 0 || zoom <= 0) {
    return null;
  }

  const left = viewportWidth * 0.5 + panX - (imageWidth * zoom) * 0.5;
  const top = viewportHeight * 0.5 + panY - (imageHeight * zoom) * 0.5;

  const px = Math.floor((mouseX - left) / zoom);
  const py = Math.floor((mouseY - top) / zoom);

  if (px < 0 || py < 0 || px >= imageWidth || py >= imageHeight) {
    return null;
  }

  return { x: px, y: py };
}

export function zoomAtPoint(
  mouseX: number,
  mouseY: number,
  viewportWidth: number,
  viewportHeight: number,
  oldZoom: number,
  oldPanX: number,
  oldPanY: number,
  newZoom: number
): { zoom: number; panX: number; panY: number } {
  const clampedZoom = Math.max(0.05, Math.min(newZoom, 64));
  const dx = (mouseX - (viewportWidth * 0.5 + oldPanX)) / oldZoom;
  const dy = (mouseY - (viewportHeight * 0.5 + oldPanY)) / oldZoom;

  return {
    zoom: clampedZoom,
    panX: mouseX - viewportWidth * 0.5 - dx * clampedZoom,
    panY: mouseY - viewportHeight * 0.5 - dy * clampedZoom,
  };
}

export function readPixelAt(
  rgba: Uint8Array,
  imageWidth: number,
  imageHeight: number,
  x: number,
  y: number
): HoveredPixel | null {
  if (x < 0 || y < 0 || x >= imageWidth || y >= imageHeight) {
    return null;
  }
  const offset = (y * imageWidth + x) * 4;
  if (offset + 3 >= rgba.length) {
    return null;
  }
  return {
    x,
    y,
    r: rgba[offset],
    g: rgba[offset + 1],
    b: rgba[offset + 2],
    a: rgba[offset + 3],
  };
}
