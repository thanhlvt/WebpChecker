import { render, screen, fireEvent } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import App from "./App";
import { useEditorStore } from "./store/useEditorStore";
import * as ipc from "./bridge/ipc";

vi.mock("./bridge/ipc", () => ({
  openWebp: vi.fn(),
  openImage: vi.fn(),
  getFrame: vi.fn(async () => new Uint8Array(8 * 8 * 4)),
  getThumbnail: vi.fn(async () => new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10])),
  exportFrame: vi.fn(),
  replaceFrame: vi.fn(),
  insertFrames: vi.fn(),
  updateFramePixels: vi.fn(),
  updateTimeline: vi.fn(),
  undo: vi.fn(async () => ({
    frames: [],
    is_materialized: true,
    can_undo: false,
    can_redo: true,
  })),
  redo: vi.fn(async () => ({
    frames: [],
    is_materialized: true,
    can_undo: true,
    can_redo: false,
  })),
  saveWebp: vi.fn(),
  savePng: vi.fn(),
}));

describe("App", () => {
  beforeEach(() => {
    useEditorStore.setState({
      document: null,
      selectedFrameIndex: 0,
      viewMode: 0,
      rawPatchMode: false,
      zoom: 1,
      panX: 0,
      panY: 0,
      hoveredPixel: null,
      isDirty: false,
      isExportOpen: false,
      activeTool: "pan",
      error: null,
    });
  });

  it("renders Toolbar, Viewport empty state, Inspector, and Status Bar", () => {
    render(<App />);
    expect(screen.getByText("Open WebP / PNG")).toBeInTheDocument();
    expect(
      screen.getByText("Drop a .webp or .png file here or click Open WebP / PNG")
    ).toBeInTheDocument();
    expect(screen.getByText("RIFF & Frame Inspector")).toBeInTheDocument();
    expect(screen.getByText("No file loaded")).toBeInTheDocument();
  });

  it("switches channel view modes immediately via toolbar buttons", () => {
    render(<App />);
    const rgbButton = screen.getByRole("button", { name: "RGB" });
    fireEvent.click(rgbButton);
    expect(useEditorStore.getState().viewMode).toBe(1);

    const heatmapButton = screen.getByRole("button", { name: "Heatmap" });
    fireEvent.click(heatmapButton);
    expect(useEditorStore.getState().viewMode).toBe(3);
  });

  it("handles ArrowRight, ArrowLeft, and Space keyboard shortcuts when a multi-frame document is loaded", () => {
    useEditorStore.setState({
      document: {
        file_path: "C:/a.webp",
        file_name: "a.webp",
        canvas_width: 8,
        canvas_height: 8,
        loop_count: 0,
        is_materialized: false,
        can_undo: false,
        can_redo: false,
        riff_metadata: {
          file_size: 100,
          riff_size: 92,
          canvas_width: 8,
          canvas_height: 8,
          is_animated: true,
          has_vp8x: true,
          vp8x_flags: {
            icc: false,
            alpha: true,
            exif: false,
            xmp: false,
            animation: true,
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
            duration_ms: 80,
            width: 8,
            height: 8,
            patch_x: 0,
            patch_y: 0,
            patch_width: 8,
            patch_height: 8,
            blend: "AlphaBlend",
            dispose: "None",
            compression: "Lossless",
            has_alpha_chunk: false,
            payload_bytes: 50,
          },
          {
            id: 2,
            index: 1,
            duration_ms: 80,
            width: 8,
            height: 8,
            patch_x: 0,
            patch_y: 0,
            patch_width: 8,
            patch_height: 8,
            blend: "AlphaBlend",
            dispose: "None",
            compression: "Lossless",
            has_alpha_chunk: false,
            payload_bytes: 50,
          },
        ],
      },
      selectedFrameIndex: 0,
      isPlaying: false,
    });

    render(<App />);
    fireEvent.keyDown(window, { key: "ArrowRight" });
    expect(useEditorStore.getState().selectedFrameIndex).toBe(1);

    fireEvent.keyDown(window, { key: "ArrowLeft" });
    expect(useEditorStore.getState().selectedFrameIndex).toBe(0);

    fireEvent.keyDown(window, { code: "Space" });
    expect(useEditorStore.getState().isPlaying).toBe(true);

    fireEvent.keyDown(window, { code: "Space" });
    expect(useEditorStore.getState().isPlaying).toBe(false);

    useEditorStore.setState({
      document: {
        ...useEditorStore.getState().document!,
        can_undo: true,
        can_redo: true,
      },
    });
    fireEvent.keyDown(window, { key: "z", ctrlKey: true });
    expect(ipc.undo).toHaveBeenCalledTimes(1);

    fireEvent.keyDown(window, { key: "y", ctrlKey: true });
    expect(ipc.redo).toHaveBeenCalledTimes(1);

    fireEvent.keyDown(window, { key: "s", ctrlKey: true });
    expect(useEditorStore.getState().isExportOpen).toBe(true);
    expect(screen.getByRole("dialog", { name: "Export Animated WebP" })).toBeInTheDocument();
  });

  it("disables playback controls and Space shortcut when a PNG document is loaded", () => {
    useEditorStore.setState({
      document: {
        file_path: "C:/pic.png",
        file_name: "pic.png",
        source_format: "Png",
        canvas_width: 8,
        canvas_height: 8,
        loop_count: 0,
        is_materialized: false,
        can_undo: false,
        can_redo: false,
        riff_metadata: {
          file_size: 100,
          riff_size: 0,
          canvas_width: 8,
          canvas_height: 8,
          is_animated: false,
          has_vp8x: false,
          vp8x_flags: {
            icc: false,
            alpha: true,
            exif: false,
            xmp: false,
            animation: false,
          },
          bg_color: null,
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
            duration_ms: 0,
            width: 8,
            height: 8,
            patch_x: 0,
            patch_y: 0,
            patch_width: 8,
            patch_height: 8,
            blend: null,
            dispose: null,
            compression: "Lossless",
            has_alpha_chunk: false,
            payload_bytes: 100,
          },
        ],
      },
      selectedFrameIndex: 0,
      isPlaying: false,
    });

    render(<App />);
    expect(screen.getByRole("button", { name: "Play" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Step forward" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Save PNG" })).toBeEnabled();

    fireEvent.keyDown(window, { code: "Space" });
    expect(useEditorStore.getState().isPlaying).toBe(false);
  });
});
