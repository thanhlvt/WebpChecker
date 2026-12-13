import { describe, expect, it } from "vitest";
import {
  computeFitZoom,
  readPixelAt,
  screenToImagePixel,
  zoomAtPoint,
} from "./coords";

describe("GL coordinate & eyedropper math", () => {
  it("computeFitZoom fits image inside viewport with padding", () => {
    const zoom = computeFitZoom(800, 600, 1600, 800, 40);
    // Available: 720 x 520 => min(720/1600, 520/800) = min(0.45, 0.65) = 0.45
    expect(zoom).toBeCloseTo(0.45, 5);
  });

  it("screenToImagePixel maps centered, zoomed, and panned coordinates accurately", () => {
    // Viewport 400x300, image 100x100, zoom=2 => scaled 200x200
    // With panX=20, panY=-10: left = 200 + 20 - 100 = 120, top = 150 - 10 - 100 = 40
    const transform = {
      viewportWidth: 400,
      viewportHeight: 300,
      imageWidth: 100,
      imageHeight: 100,
      zoom: 2,
      panX: 20,
      panY: -10,
    };

    expect(screenToImagePixel(120, 40, transform)).toEqual({ x: 0, y: 0 });
    expect(screenToImagePixel(121, 41, transform)).toEqual({ x: 0, y: 0 });
    expect(screenToImagePixel(122, 42, transform)).toEqual({ x: 1, y: 1 });
    expect(screenToImagePixel(319, 239, transform)).toEqual({ x: 99, y: 99 });
    expect(screenToImagePixel(119, 40, transform)).toBeNull();
    expect(screenToImagePixel(320, 240, transform)).toBeNull();
  });

  it("zoomAtPoint keeps the pixel under the cursor anchored", () => {
    const mouseX = 250;
    const mouseY = 180;
    const vw = 800;
    const vh = 600;
    const oldZoom = 1;
    const oldPanX = 0;
    const oldPanY = 0;

    const next = zoomAtPoint(
      mouseX,
      mouseY,
      vw,
      vh,
      oldZoom,
      oldPanX,
      oldPanY,
      4
    );

    const before = screenToImagePixel(mouseX, mouseY, {
      viewportWidth: vw,
      viewportHeight: vh,
      imageWidth: 400,
      imageHeight: 400,
      zoom: oldZoom,
      panX: oldPanX,
      panY: oldPanY,
    });
    const after = screenToImagePixel(mouseX, mouseY, {
      viewportWidth: vw,
      viewportHeight: vh,
      imageWidth: 400,
      imageHeight: 400,
      zoom: next.zoom,
      panX: next.panX,
      panY: next.panY,
    });

    expect(before).not.toBeNull();
    expect(after).toEqual(before);
  });

  it("readPixelAt extracts straight RGBA bytes without premultiplication", () => {
    const rgba = new Uint8Array(2 * 2 * 4);
    // (1, 0) => offset 4
    rgba[4] = 200;
    rgba[5] = 100;
    rgba[6] = 50;
    rgba[7] = 128;

    expect(readPixelAt(rgba, 2, 2, 1, 0)).toEqual({
      x: 1,
      y: 0,
      r: 200,
      g: 100,
      b: 50,
      a: 128,
    });
    expect(readPixelAt(rgba, 2, 2, 2, 0)).toBeNull();
  });
});
