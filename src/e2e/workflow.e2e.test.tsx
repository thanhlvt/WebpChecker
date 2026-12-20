import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import App from "../App";
import { useEditorStore } from "../store/useEditorStore";
import { framePrefetcher } from "../engine/prefetcher";
import type {
  DocumentMeta,
  EncodeOptions,
  FrameMeta,
  SaveStats,
  TimelineAction,
  TimelineSnapshot,
} from "../types/webp";
import { open, save } from "@tauri-apps/plugin-dialog";

// Stateful in-memory simulator mimicking the Rust Tauri backend across all 6 steps
class BackendSimulator {
  private frames: FrameMeta[] = [];
  private isMaterialized = false;
  private nextId = 10;
  private undoStack: FrameMeta[][] = [];
  private redoStack: FrameMeta[][] = [];
  public exported: Array<{ frameId: number; path: string }> = [];
  public savedCalls: Array<{ path: string; options: EncodeOptions }> = [];

  reset() {
    this.frames = [
      {
        id: 1,
        index: 0,
        duration_ms: 100,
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
        payload_bytes: 120,
      },
      {
        id: 2,
        index: 1,
        duration_ms: 150,
        width: 8,
        height: 8,
        patch_x: 2,
        patch_y: 2,
        patch_width: 4,
        patch_height: 4,
        blend: "NoBlend",
        dispose: "Background",
        compression: "LossyWithAlpha",
        has_alpha_chunk: true,
        payload_bytes: 90,
      },
      {
        id: 3,
        index: 2,
        duration_ms: 200,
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
        payload_bytes: 110,
      },
    ];
    this.isMaterialized = false;
    this.nextId = 10;
    this.undoStack = [];
    this.redoStack = [];
    this.exported = [];
    this.savedCalls = [];
  }

  private snapshot(): TimelineSnapshot {
    const indexed = this.frames.map((f, i) => ({
      ...f,
      index: i,
      ...(this.isMaterialized
        ? {
            patch_x: 0,
            patch_y: 0,
            patch_width: f.width,
            patch_height: f.height,
            blend: null,
            dispose: null,
          }
        : {}),
    }));
    this.frames = indexed;
    return {
      frames: indexed,
      is_materialized: this.isMaterialized,
      can_undo: this.undoStack.length > 0,
      can_redo: this.redoStack.length > 0,
    };
  }

  private pushUndo() {
    this.undoStack.push(this.frames.map((f) => ({ ...f })));
    this.redoStack = [];
  }

  async handleInvoke(cmd: string, args: Record<string, unknown> = {}) {
    switch (cmd) {
      case "open_image":
      case "open_webp": {
        this.reset();
        const path = String(args.path ?? "C:/sample.webp");
        const isPng = path.toLowerCase().endsWith(".png");
        if (isPng) {
          this.frames = [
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
              payload_bytes: 256,
            },
          ];
        }
        const doc: DocumentMeta = {
          file_path: path,
          file_name: path.split(/[/\\]/).pop() ?? "sample.webp",
          source_format: isPng ? "Png" : "WebP",
          canvas_width: 8,
          canvas_height: 8,
          loop_count: isPng ? 0 : 2,
          is_materialized: false,
          can_undo: false,
          can_redo: false,
          riff_metadata: {
            file_size: 1024,
            riff_size: isPng ? 0 : 1016,
            canvas_width: 8,
            canvas_height: 8,
            is_animated: !isPng,
            has_vp8x: !isPng,
            vp8x_flags: {
              icc: false,
              alpha: true,
              exif: false,
              xmp: false,
              animation: !isPng,
            },
            bg_color: isPng ? null : 0x00000000,
            loop_count: isPng ? 0 : 2,
            has_iccp: false,
            has_exif: false,
            has_xmp: false,
            chunks: isPng
              ? []
              : [
                  { fourcc: "VP8X", offset: 12, size: 10 },
                  { fourcc: "ANIM", offset: 30, size: 6 },
                ],
            anmf_frames: [],
          },
          frames: this.frames,
        };
        return doc;
      }

      case "get_frame": {
        const frameId = Number(args.frameId);
        const rawPatch = Boolean(args.rawPatch);
        const f = this.frames.find((x) => x.id === frameId);
        if (!f) throw new Error(`Missing frame ${frameId}`);
        const w = rawPatch ? f.patch_width : f.width;
        const h = rawPatch ? f.patch_height : f.height;
        const buf = new Uint8Array(w * h * 4);
        buf[0] = 200;
        buf[1] = 100;
        buf[2] = 50;
        buf[3] = 128;
        return buf.buffer;
      }

      case "get_thumbnail": {
        return new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]).buffer;
      }

      case "export_frame": {
        this.exported.push({
          frameId: Number(args.frameId),
          path: String(args.path),
        });
        return undefined;
      }

      case "replace_frame": {
        const frameId = Number(args.frameId);
        this.isMaterialized = true;
        this.pushUndo();
        this.frames = this.frames.map((f) =>
          f.id === frameId ? { ...f, payload_bytes: 256 } : f
        );
        return this.snapshot();
      }

      case "update_frame_pixels": {
        this.isMaterialized = true;
        this.pushUndo();
        return this.snapshot();
      }

      case "insert_frames": {
        const index = Number(args.index);
        const paths = (args.imgPaths as string[]) ?? [];
        const durationMs = Number(args.durationMs ?? 100);
        this.isMaterialized = true;
        this.pushUndo();
        const added: FrameMeta[] = paths.map((_, idx) => ({
          id: this.nextId++,
          index: index + idx,
          duration_ms: durationMs,
          width: 8,
          height: 8,
          patch_x: 0,
          patch_y: 0,
          patch_width: 8,
          patch_height: 8,
          blend: null,
          dispose: null,
          compression: "Unknown",
          has_alpha_chunk: false,
          payload_bytes: 256,
        }));
        this.frames.splice(index, 0, ...added);
        return this.snapshot();
      }

      case "update_timeline": {
        const action = args.action as TimelineAction;
        this.isMaterialized = true;
        this.pushUndo();
        if (action.type === "Reorder") {
          const [moved] = this.frames.splice(action.from_index, 1);
          this.frames.splice(action.to_index, 0, moved);
        } else if (action.type === "Duplicate") {
          const pos = this.frames.findIndex((f) => f.id === action.frame_id);
          const src = this.frames[pos];
          this.frames.splice(pos + 1, 0, { ...src, id: this.nextId++ });
        } else if (action.type === "SetDuration") {
          this.frames = this.frames.map((f) =>
            f.id === action.frame_id
              ? { ...f, duration_ms: action.duration_ms }
              : f
          );
        } else if (action.type === "Delete") {
          this.frames = this.frames.filter((f) => f.id !== action.frame_id);
        }
        return this.snapshot();
      }

      case "undo": {
        const prev = this.undoStack.pop();
        if (!prev) throw new Error("Nothing to undo");
        this.redoStack.push(this.frames.map((f) => ({ ...f })));
        this.frames = prev;
        return this.snapshot();
      }

      case "redo": {
        const next = this.redoStack.pop();
        if (!next) throw new Error("Nothing to redo");
        this.undoStack.push(this.frames.map((f) => ({ ...f })));
        this.frames = next;
        return this.snapshot();
      }

      case "save_webp": {
        const path = String(args.path);
        const options = args.options as EncodeOptions;
        const onProgress = args.onProgress as {
          onmessage?: (p: {
            current_frame: number;
            total_frames: number;
            phase: string;
          }) => void;
        };
        this.isMaterialized = true;
        this.savedCalls.push({ path, options });
        const total = this.frames.length;
        for (let i = 1; i <= total; i++) {
          onProgress?.onmessage?.({
            current_frame: i,
            total_frames: total,
            phase: "encoding",
          });
        }
        onProgress?.onmessage?.({
          current_frame: total,
          total_frames: total,
          phase: "assembling",
        });
        const stats: SaveStats = {
          path,
          output_bytes: 768,
          original_bytes: 1024,
          frame_count: total,
          elapsed_ms: 28,
        };
        return stats;
      }

      case "save_png": {
        const path = String(args.path);
        const stats: SaveStats = {
          path,
          output_bytes: 512,
          original_bytes: 1024,
          frame_count: 1,
          elapsed_ms: 12,
        };
        return stats;
      }

      default:
        throw new Error(`Unhandled command in E2E simulator: ${cmd}`);
    }
  }
}

const sim = new BackendSimulator();

vi.mock("@tauri-apps/api/core", () => {
  class MockChannel {
    onmessage: ((msg: unknown) => void) | null = null;
  }
  return {
    Channel: MockChannel,
    invoke: vi.fn((cmd: string, args?: Record<string, unknown>) =>
      sim.handleInvoke(cmd, args)
    ),
  };
});

vi.mock("@tauri-apps/plugin-dialog", () => ({
  open: vi.fn(),
  save: vi.fn(),
}));

describe("E2E Full 6-Step Application Workflow", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    sim.reset();
    framePrefetcher.clear();
    useEditorStore.setState({
      document: null,
      selectedFrameIndex: 0,
      viewMode: 0,
      rawPatchMode: false,
      zoom: 1,
      panX: 0,
      panY: 0,
      fitNonce: 0,
      editRevision: 0,
      thumbRevision: 0,
      defaultFitMode: "PadCenter",
      hoveredPixel: null,
      isLoading: false,
      error: null,
      isPlaying: false,
      playbackSpeed: 1,
      loopPlayback: true,
      isExportOpen: false,
      activeTool: "pan",
      magicTolerance: 32,
      magicContiguous: true,
      eraserShape: "circle",
      eraserSize: 24,
      isDirty: false,
    });

    if (typeof URL.createObjectURL !== "function") {
      Object.defineProperty(URL, "createObjectURL", {
        writable: true,
        value: vi.fn(() => "blob:e2e-thumb"),
      });
    } else {
      vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:e2e-thumb");
    }
    if (typeof URL.revokeObjectURL !== "function") {
      Object.defineProperty(URL, "revokeObjectURL", {
        writable: true,
        value: vi.fn(),
      });
    }
  });

  it("completes Open -> Inspect -> Playback -> Edit/Undo/Redo -> Encode & Save", async () => {
    render(<App />);

    // Step 2: Open .webp via OS Open dialog
    vi.mocked(open).mockResolvedValueOnce("C:/assets/hero_anim.webp");
    fireEvent.click(screen.getByRole("button", { name: /Open WebP/i }));

    expect(await screen.findByText("hero_anim.webp")).toBeInTheDocument();
    expect(screen.getByText("Timeline (3 frames)")).toBeInTheDocument();
    expect(screen.getByText("Total: 450 ms")).toBeInTheDocument();
    expect(screen.getByText("Frame #1 (ANMF)")).toBeInTheDocument();

    // Step 3: View Mode switching, Raw Patch toggle, and Zoom 100%
    fireEvent.click(screen.getByRole("button", { name: "RGB" }));
    expect(useEditorStore.getState().viewMode).toBe(1);
    fireEvent.click(screen.getByRole("button", { name: "Heatmap" }));
    expect(useEditorStore.getState().viewMode).toBe(3);

    const rawPatchBtn = screen.getByRole("button", { name: /Raw Patch/i });
    fireEvent.click(rawPatchBtn);
    expect(useEditorStore.getState().rawPatchMode).toBe(true);
    fireEvent.click(rawPatchBtn);
    expect(useEditorStore.getState().rawPatchMode).toBe(false);

    fireEvent.click(screen.getByRole("button", { name: "100%" }));
    expect(useEditorStore.getState().zoom).toBe(1);

    // Step 4: Playback controls, keyboard stepping, speed selection
    fireEvent.keyDown(window, { key: "ArrowRight" });
    expect(useEditorStore.getState().selectedFrameIndex).toBe(1);
    expect(screen.getByText("Frame #2 (ANMF)")).toBeInTheDocument();

    fireEvent.keyDown(window, { code: "Space" });
    expect(useEditorStore.getState().isPlaying).toBe(true);
    fireEvent.keyDown(window, { code: "Space" });
    expect(useEditorStore.getState().isPlaying).toBe(false);

    fireEvent.change(screen.getByLabelText("Playback speed"), {
      target: { value: "2" },
    });
    expect(useEditorStore.getState().playbackSpeed).toBe(2);

    // Step 5: Edit timeline (duration, duplicate, delete, undo/redo, export PNG, replace, add frames)
    const durInput = screen.getByLabelText("Frame 2 duration");
    fireEvent.change(durInput, { target: { value: "260" } });
    fireEvent.blur(durInput);
    await waitFor(() => {
      expect(screen.getByText("Total: 560 ms")).toBeInTheDocument();
    });

    fireEvent.click(screen.getByRole("button", { name: "Duplicate" }));
    await waitFor(() => {
      expect(screen.getByText("Timeline (4 frames)")).toBeInTheDocument();
    });

    fireEvent.click(screen.getByRole("button", { name: "Delete" }));
    await waitFor(() => {
      expect(screen.getByText("Timeline (3 frames)")).toBeInTheDocument();
    });

    // Ctrl+Z Undo restores 4 frames; Ctrl+Y Redo returns to 3 frames
    fireEvent.keyDown(window, { key: "z", ctrlKey: true });
    await waitFor(() => {
      expect(screen.getByText("Timeline (4 frames)")).toBeInTheDocument();
    });

    fireEvent.keyDown(window, { key: "y", ctrlKey: true });
    await waitFor(() => {
      expect(screen.getByText("Timeline (3 frames)")).toBeInTheDocument();
    });

    // Export PNG
    vi.mocked(save).mockResolvedValueOnce("C:/assets/frame_2.png");
    fireEvent.click(screen.getByRole("button", { name: /Export PNG/i }));
    await waitFor(() => {
      expect(sim.exported).toHaveLength(1);
      expect(sim.exported[0].path).toBe("C:/assets/frame_2.png");
    });

    // Replace Frame with external image
    vi.mocked(open).mockResolvedValueOnce("C:/assets/edited_frame_2.png");
    fireEvent.click(screen.getByRole("button", { name: "Replace" }));
    await waitFor(() => {
      expect(useEditorStore.getState().document?.is_materialized).toBe(true);
    });

    // Add Frames
    vi.mocked(open).mockResolvedValueOnce(["C:/assets/extra_frame.png"]);
    fireEvent.click(screen.getByRole("button", { name: /Add Frames/i }));
    await waitFor(() => {
      expect(screen.getByText("Timeline (4 frames)")).toBeInTheDocument();
    });

    // Viewport background eraser shortcuts & tool UI
    fireEvent.keyDown(window, { key: "w" });
    expect(useEditorStore.getState().activeTool).toBe("magic-erase");
    fireEvent.keyDown(window, { key: "e" });
    expect(useEditorStore.getState().activeTool).toBe("brush-erase");
    fireEvent.keyDown(window, { key: "v" });
    expect(useEditorStore.getState().activeTool).toBe("pan");

    // Step 6: Open ExportModal via Ctrl+S, configure options, Save As, verify SaveStats
    fireEvent.keyDown(window, { key: "s", ctrlKey: true });
    expect(
      screen.getByRole("dialog", { name: "Export Animated WebP" })
    ).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Lossy" }));
    fireEvent.change(screen.getByLabelText(/Quality/i), {
      target: { value: "84" },
    });
    fireEvent.change(screen.getByLabelText(/Loop Count/i), {
      target: { value: "3" },
    });

    vi.mocked(save).mockResolvedValueOnce("C:/assets/hero_anim_edited.webp");
    fireEvent.click(screen.getByRole("button", { name: /Save As/i }));

    expect(
      await screen.findByText(/Saved 4 frames in 28 ms/)
    ).toBeInTheDocument();
    expect(screen.getByText("Output: 768 B")).toBeInTheDocument();
    expect(sim.savedCalls).toHaveLength(1);
    expect(sim.savedCalls[0]).toEqual({
      path: "C:/assets/hero_anim_edited.webp",
      options: expect.objectContaining({
        lossless: false,
        quality: 84,
        loop_count: 3,
      }),
    });
  });

  it("opens PNG, disables playback, allows background erase tools, and saves PNG & Save As WebP", async () => {
    render(<App />);

    vi.mocked(open).mockResolvedValueOnce("C:/assets/sprite.png");
    fireEvent.click(screen.getByRole("button", { name: /Open WebP/i }));

    expect(await screen.findByText("sprite.png")).toBeInTheDocument();
    expect(screen.getByText("PNG Image (Single Frame)")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Play" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Step forward" })).toBeDisabled();
    expect(screen.getByRole("button", { name: /Add Frames/i })).toBeDisabled();

    // Background eraser tools are active on PNG
    fireEvent.click(screen.getByRole("button", { name: "Magic Eraser" }));
    expect(useEditorStore.getState().activeTool).toBe("magic-erase");
    fireEvent.click(screen.getByRole("button", { name: "Brush Eraser" }));
    expect(useEditorStore.getState().activeTool).toBe("brush-erase");

    // Open Save dialog (Ctrl+S), save PNG directly, then Save As WebP
    fireEvent.keyDown(window, { key: "s", ctrlKey: true });
    expect(
      screen.getByRole("heading", { name: "Save PNG Image" })
    ).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: /^Save$/i }));
    expect(
      await screen.findByText(/Saved 1 frames in 12 ms/)
    ).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "WebP" }));
    vi.mocked(save).mockResolvedValueOnce("C:/assets/sprite.webp");
    fireEvent.click(screen.getByRole("button", { name: /Save As WebP/i }));
    expect(
      await screen.findByText(/Saved 1 frames in 28 ms/)
    ).toBeInTheDocument();
    expect(sim.savedCalls).toHaveLength(1);
    expect(sim.savedCalls[0].path).toBe("C:/assets/sprite.webp");
  });
});
