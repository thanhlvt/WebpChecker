import { describe, expect, it } from "vitest";
import {
  eraseBrushStamp,
  eraseBrushStroke,
  magicEraseRegion,
} from "./eraseTools";

function makeGrid(
  width: number,
  height: number,
  fill: [number, number, number, number]
): Uint8Array {
  const buf = new Uint8Array(width * height * 4);
  for (let i = 0; i < width * height; i++) {
    const off = i * 4;
    buf[off] = fill[0];
    buf[off + 1] = fill[1];
    buf[off + 2] = fill[2];
    buf[off + 3] = fill[3];
  }
  return buf;
}

function setPx(
  buf: Uint8Array,
  width: number,
  x: number,
  y: number,
  rgba: [number, number, number, number]
) {
  const off = (y * width + x) * 4;
  buf[off] = rgba[0];
  buf[off + 1] = rgba[1];
  buf[off + 2] = rgba[2];
  buf[off + 3] = rgba[3];
}

function getPx(buf: Uint8Array, width: number, x: number, y: number): number[] {
  const off = (y * width + x) * 4;
  return [buf[off], buf[off + 1], buf[off + 2], buf[off + 3]];
}

describe("eraseTools", () => {
  describe("magicEraseRegion", () => {
    it("erases contiguous matching region within color tolerance while preserving separated regions", () => {
      // 5x5 white background with a red vertical barrier at x=2, and slightly off-white pixels near (0,0)
      const buf = makeGrid(5, 5, [250, 250, 250, 255]);
      for (let y = 0; y < 5; y++) {
        setPx(buf, 5, 2, y, [200, 20, 20, 255]);
      }
      // Within tolerance 15 of (250,250,250)
      setPx(buf, 5, 1, 1, [238, 242, 248, 255]);
      // Outside tolerance 15
      setPx(buf, 5, 0, 4, [210, 210, 210, 255]);

      const res = magicEraseRegion(buf, 5, 5, 0, 0, 15, true);
      expect(res.changed).toBe(true);
      // Left side (cols 0..1, 5 rows = 10 px) minus (0,4) out of tolerance => 9 pixels erased
      expect(res.erasedCount).toBe(9);

      expect(getPx(buf, 5, 0, 0)).toEqual([0, 0, 0, 0]);
      expect(getPx(buf, 5, 1, 1)).toEqual([0, 0, 0, 0]);
      expect(getPx(buf, 5, 0, 4)).toEqual([210, 210, 210, 255]);
      // Barrier & right side remain untouched
      expect(getPx(buf, 5, 2, 0)).toEqual([200, 20, 20, 255]);
      expect(getPx(buf, 5, 4, 4)).toEqual([250, 250, 250, 255]);
    });

    it("erases all matching pixels globally when contiguous is false", () => {
      const buf = makeGrid(4, 4, [100, 150, 200, 255]);
      for (let y = 0; y < 4; y++) {
        setPx(buf, 4, 1, y, [0, 0, 0, 255]);
      }

      const res = magicEraseRegion(buf, 4, 4, 0, 0, 0, false);
      expect(res.changed).toBe(true);
      expect(res.erasedCount).toBe(12);
      expect(getPx(buf, 4, 3, 3)).toEqual([0, 0, 0, 0]);
      expect(getPx(buf, 4, 1, 2)).toEqual([0, 0, 0, 255]);
    });

    it("returns changed=false when clicking an already transparent pixel or out of bounds", () => {
      const buf = makeGrid(3, 3, [255, 255, 255, 255]);
      setPx(buf, 3, 1, 1, [10, 20, 30, 0]);

      expect(magicEraseRegion(buf, 3, 3, 1, 1, 20, true)).toEqual({
        changed: false,
        erasedCount: 0,
      });
      expect(magicEraseRegion(buf, 3, 3, -1, 0, 20, true)).toEqual({
        changed: false,
        erasedCount: 0,
      });
    });
  });

  describe("eraseBrushStamp and eraseBrushStroke", () => {
    it("erases a square region of the requested size", () => {
      const buf = makeGrid(6, 6, [50, 100, 150, 255]);
      const changed = eraseBrushStamp(buf, 6, 6, 3, 3, 3, "square");
      expect(changed).toBe(true);

      // Size 3 centered at (3,3) covers x=2..4, y=2..4
      expect(getPx(buf, 6, 2, 2)).toEqual([0, 0, 0, 0]);
      expect(getPx(buf, 6, 4, 4)).toEqual([0, 0, 0, 0]);
      expect(getPx(buf, 6, 1, 1)).toEqual([50, 100, 150, 255]);
      expect(getPx(buf, 6, 5, 5)).toEqual([50, 100, 150, 255]);
    });

    it("erases a circular region excluding corners of the bounding square", () => {
      const buf = makeGrid(7, 7, [255, 0, 0, 255]);
      const changed = eraseBrushStamp(buf, 7, 7, 3, 3, 5, "circle");
      expect(changed).toBe(true);

      // Center is erased; bounding box corners (1,1), (5,1), (1,5), (5,5) are outside radius 2.5
      expect(getPx(buf, 7, 3, 3)).toEqual([0, 0, 0, 0]);
      expect(getPx(buf, 7, 3, 1)).toEqual([0, 0, 0, 0]);
      expect(getPx(buf, 7, 1, 1)).toEqual([255, 0, 0, 255]);
      expect(getPx(buf, 7, 5, 5)).toEqual([255, 0, 0, 255]);
    });

    it("interpolates a continuous stroke across pixels", () => {
      const buf = makeGrid(10, 4, [10, 20, 30, 255]);
      const changed = eraseBrushStroke(buf, 10, 4, 0, 1, 9, 1, 1, "square");
      expect(changed).toBe(true);

      for (let x = 0; x < 10; x++) {
        expect(getPx(buf, 10, x, 1)).toEqual([0, 0, 0, 0]);
      }
      expect(getPx(buf, 10, 5, 0)).toEqual([10, 20, 30, 255]);
      expect(getPx(buf, 10, 5, 2)).toEqual([10, 20, 30, 255]);
    });
  });
});
