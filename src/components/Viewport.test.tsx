import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { Viewport } from "./Viewport";
import { useEditorStore } from "../store/useEditorStore";
import { framePrefetcher } from "../engine/prefetcher";
import * as ipc from "../bridge/ipc";
import type { DocumentMeta } from "../types/webp";

vi.mock("../bridge/ipc", () => ({
  openWebp: vi.fn(),
  openImage: vi.fn(),
  getFrame: vi.fn(),
  getThumbnail: vi.fn(),
  exportFrame: vi.fn(),
  replaceFrame: vi.fn(),
  insertFrames: vi.fn(),
  updateFramePixels: vi.fn(),
  updateTimeline: vi.fn(),
  undo: vi.fn(),
  redo: vi.fn(),
  saveWebp: vi.fn(),
  savePng: vi.fn(),
}));

if (typeof window.PointerEvent === "undefined") {
  class MockPointerEvent extends MouseEvent {
    public pointerId: number;
    constructor(type: string, params: PointerEventInit = {}) {
      super(type, params);
      this.pointerId = params.pointerId ?? 1;
    }
  }
  Object.defineProperty(window, "PointerEvent", {
    writable: true,
    value: MockPointerEvent,
  });
}

const sampleDoc: DocumentMeta = {
  file_path: "C:/demo.webp",
  file_name: "demo.webp",
  canvas_width: 10,
  canvas_height: 10,
  loop_count: 0,
  is_materialized: false,
  can_undo: false,
  can_redo: false,
  riff_metadata: {
    file_size: 512,
    riff_size: 504,
    canvas_width: 10,
    canvas_height: 10,
    is_animated: false,
    has_vp8x: true,
    vp8x_flags: {
      icc: false,
      alpha: true,
      exif: false,
      xmp: false,
      animation: false,
    },
    bg_color: 0,
    loop_count: 0,
    has_iccp: false,
    has_exif: false,
    has_xmp: false,
    chunks: [],
    anmf_frames: [],
  },
  frames: [
    {
      id: 1,
      index: 0,
      duration_ms: 100,
      width: 10,
      height: 10,
      patch_x: 0,
      patch_y: 0,
      patch_width: 10,
      patch_height: 10,
      blend: null,
      dispose: null,
      compression: "Lossless",
      has_alpha_chunk: false,
      payload_bytes: 400,
    },
  ],
};

describe("Viewport background eraser tools", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    framePrefetcher.clear();
    const frameBuf = new Uint8Array(10 * 10 * 4);
    for (let i = 0; i < 100; i++) {
      frameBuf[i * 4] = 240;
      frameBuf[i * 4 + 1] = 240;
      frameBuf[i * 4 + 2] = 240;
      frameBuf[i * 4 + 3] = 255;
    }
    vi.mocked(ipc.getFrame).mockResolvedValue(frameBuf);
    vi.mocked(ipc.updateFramePixels).mockResolvedValue({
      frames: sampleDoc.frames,
      is_materialized: true,
      can_undo: true,
      can_redo: false,
    });

    useEditorStore.setState({
      document: sampleDoc,
      selectedFrameIndex: 0,
      viewMode: 0,
      rawPatchMode: false,
      zoom: 10,
      panX: 0,
      panY: 0,
      fitNonce: 0,
      editRevision: 0,
      thumbRevision: 0,
      hoveredPixel: null,
      activeTool: "pan",
      magicTolerance: 32,
      magicContiguous: true,
      eraserShape: "circle",
      eraserSize: 24,
      isDirty: false,
      error: null,
    });
  });

  it("switches between Pan, Magic Erase, and Brush Erase with configurable tolerance, shape, and size", () => {
    render(<Viewport />);

    expect(screen.getByLabelText("Viewport edit tools")).toBeInTheDocument();

    // Select Magic Eraser and adjust tolerance & contiguous
    fireEvent.click(screen.getByRole("button", { name: "Magic Eraser" }));
    expect(useEditorStore.getState().activeTool).toBe("magic-erase");

    fireEvent.change(screen.getByLabelText("Color tolerance"), {
      target: { value: "64" },
    });
    expect(useEditorStore.getState().magicTolerance).toBe(64);

    fireEvent.click(screen.getByLabelText("Contiguous region"));
    expect(useEditorStore.getState().magicContiguous).toBe(false);

    // Select Brush Eraser and switch shape Circle <-> Square + adjust size
    fireEvent.click(screen.getByRole("button", { name: "Brush Eraser" }));
    expect(useEditorStore.getState().activeTool).toBe("brush-erase");

    fireEvent.click(screen.getByRole("button", { name: "Square eraser" }));
    expect(useEditorStore.getState().eraserShape).toBe("square");

    fireEvent.change(screen.getByLabelText("Eraser size"), {
      target: { value: "12" },
    });
    expect(useEditorStore.getState().eraserSize).toBe(12);
  });

  it("erases region on click in Magic Eraser mode and commits stroke on pointerup in Brush Eraser mode", async () => {
    const { container } = render(<Viewport />);
    const canvas = container.querySelector("canvas")!;
    vi.spyOn(canvas, "getBoundingClientRect").mockReturnValue({
      left: 0,
      top: 0,
      width: 200,
      height: 200,
      right: 200,
      bottom: 200,
      x: 0,
      y: 0,
      toJSON: () => ({}),
    });
    canvas.setPointerCapture = vi.fn();
    canvas.hasPointerCapture = vi.fn(() => true);
    canvas.releasePointerCapture = vi.fn();

    // Wait for initial frame buffer to load and resolve into Viewport
    await waitFor(() => {
      expect(ipc.getFrame).toHaveBeenCalledWith(1, false);
      expect(framePrefetcher.getCached(1, false)).not.toBeNull();
    });
    await new Promise((r) => setTimeout(r, 0));

    // Magic Erase click at center (100, 100) -> image pixel (5, 5)
    fireEvent.click(screen.getByRole("button", { name: "Magic Eraser" }));
    fireEvent.pointerDown(canvas, { button: 0, clientX: 100, clientY: 100 });

    await waitFor(() => {
      expect(ipc.updateFramePixels).toHaveBeenCalledTimes(1);
    });
    const firstArg = vi.mocked(ipc.updateFramePixels).mock.calls[0][1];
    expect(firstArg[0]).toBe(0);
    expect(firstArg[3]).toBe(0);

    // Prepare non-empty frame again for Brush Eraser stroke test
    const freshBuf = new Uint8Array(10 * 10 * 4).fill(200);
    framePrefetcher.setCached(1, false, freshBuf);
    useEditorStore.setState({
      editRevision: useEditorStore.getState().editRevision + 1,
    });

    await waitFor(() => {
      expect(useEditorStore.getState().editRevision).toBeGreaterThan(0);
    });
    await new Promise((r) => setTimeout(r, 0));

    fireEvent.click(screen.getByRole("button", { name: "Brush Eraser" }));
    fireEvent.click(screen.getByRole("button", { name: "Square eraser" }));
    fireEvent.change(screen.getByLabelText("Eraser size"), {
      target: { value: "2" },
    });

    fireEvent.pointerDown(canvas, {
      button: 0,
      pointerId: 1,
      clientX: 100,
      clientY: 100,
    });
    fireEvent.pointerMove(canvas, {
      pointerId: 1,
      clientX: 120,
      clientY: 100,
    });
    fireEvent.pointerUp(canvas, {
      pointerId: 1,
      clientX: 120,
      clientY: 100,
    });

    await waitFor(() => {
      expect(ipc.updateFramePixels).toHaveBeenCalledTimes(2);
    });
    const secondArg = vi.mocked(ipc.updateFramePixels).mock.calls[1][1];
    // Pixel (5,5) erased, pixel (0,0) untouched
    expect(secondArg[(5 * 10 + 5) * 4 + 3]).toBe(0);
    expect(secondArg[3]).toBe(200);
  });
});
