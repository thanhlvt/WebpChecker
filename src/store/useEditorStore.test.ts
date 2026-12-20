import { beforeEach, describe, expect, it, vi } from "vitest";
import { useEditorStore } from "./useEditorStore";
import * as ipc from "../bridge/ipc";
import type { DocumentMeta } from "../types/webp";

vi.mock("../bridge/ipc", () => ({
  openWebp: vi.fn(),
  openImage: vi.fn(),
  getFrame: vi.fn(),
  exportFrame: vi.fn(),
  replaceFrame: vi.fn(),
  insertFrames: vi.fn(),
  updateFramePixels: vi.fn(),
  updateTimeline: vi.fn(),
  undo: vi.fn(),
  redo: vi.fn(),
  savePng: vi.fn(),
}));

const sampleDoc: DocumentMeta = {
  file_path: "C:/test/anim.webp",
  file_name: "anim.webp",
  canvas_width: 128,
  canvas_height: 128,
  loop_count: 0,
  is_materialized: false,
  can_undo: false,
  can_redo: false,
  riff_metadata: {
    file_size: 4096,
    riff_size: 4088,
    canvas_width: 128,
    canvas_height: 128,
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
      duration_ms: 100,
      width: 128,
      height: 128,
      patch_x: 0,
      patch_y: 0,
      patch_width: 128,
      patch_height: 128,
      blend: "AlphaBlend",
      dispose: "None",
      compression: "Lossless",
      has_alpha_chunk: false,
      payload_bytes: 1024,
    },
    {
      id: 2,
      index: 1,
      duration_ms: 150,
      width: 128,
      height: 128,
      patch_x: 16,
      patch_y: 16,
      patch_width: 64,
      patch_height: 64,
      blend: "NoBlend",
      dispose: "Background",
      compression: "LossyWithAlpha",
      has_alpha_chunk: true,
      payload_bytes: 512,
    },
  ],
};

describe("useEditorStore", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    useEditorStore.setState({
      document: null,
      selectedFrameIndex: 0,
      viewMode: 0,
      rawPatchMode: false,
      zoom: 1,
      panX: 0,
      panY: 0,
      fitNonce: 0,
      hoveredPixel: null,
      isLoading: false,
      error: null,
    });
  });

  it("opens a document and clamps frame selection", async () => {
    vi.mocked(ipc.openImage).mockResolvedValueOnce(sampleDoc);

    await useEditorStore.getState().openFile("C:/test/anim.webp");
    expect(useEditorStore.getState().document?.file_name).toBe("anim.webp");
    expect(useEditorStore.getState().selectedFrameIndex).toBe(0);

    useEditorStore.getState().selectFrame(99);
    expect(useEditorStore.getState().selectedFrameIndex).toBe(1);

    useEditorStore.getState().selectFrame(-3);
    expect(useEditorStore.getState().selectedFrameIndex).toBe(0);
  });

  it("switches view modes, raw patch mode, and zoom/pan clamping", () => {
    useEditorStore.getState().setViewMode(3);
    expect(useEditorStore.getState().viewMode).toBe(3);

    useEditorStore.getState().setRawPatchMode(true);
    expect(useEditorStore.getState().rawPatchMode).toBe(true);

    useEditorStore.getState().setTransform(200, 12, -8);
    expect(useEditorStore.getState().zoom).toBe(64);
    expect(useEditorStore.getState().panX).toBe(12);
    expect(useEditorStore.getState().panY).toBe(-8);

    useEditorStore.getState().resetActualSize();
    expect(useEditorStore.getState().zoom).toBe(1);
    expect(useEditorStore.getState().panX).toBe(0);
  });

  it("records errors when openWebp rejects", async () => {
    vi.mocked(ipc.openImage).mockRejectedValueOnce(new Error("Invalid RIFF"));
    await useEditorStore.getState().openFile("bad.webp");
    expect(useEditorStore.getState().error).toBe("Invalid RIFF");
    expect(useEditorStore.getState().isLoading).toBe(false);
  });

  it("applies timeline edits, undo/redo, and updates revisions", async () => {
    vi.mocked(ipc.openImage).mockResolvedValueOnce(sampleDoc);
    await useEditorStore.getState().openFile("C:/test/anim.webp");
    const rev0 = useEditorStore.getState().editRevision;

    vi.mocked(ipc.updateTimeline).mockResolvedValueOnce({
      frames: [
        { ...sampleDoc.frames[1], index: 0 },
        { ...sampleDoc.frames[0], index: 1 },
      ],
      is_materialized: true,
      can_undo: true,
      can_redo: false,
    });

    await useEditorStore.getState().reorderFramesAction(0, 1);
    expect(useEditorStore.getState().document?.is_materialized).toBe(true);
    expect(useEditorStore.getState().document?.can_undo).toBe(true);
    expect(useEditorStore.getState().selectedFrameIndex).toBe(1);
    expect(useEditorStore.getState().editRevision).toBe(rev0 + 1);

    vi.mocked(ipc.undo).mockResolvedValueOnce({
      frames: sampleDoc.frames,
      is_materialized: true,
      can_undo: false,
      can_redo: true,
    });
    await useEditorStore.getState().undoAction();
    expect(useEditorStore.getState().document?.can_undo).toBe(false);
    expect(useEditorStore.getState().document?.can_redo).toBe(true);

    vi.mocked(ipc.redo).mockResolvedValueOnce({
      frames: [
        { ...sampleDoc.frames[1], index: 0 },
        { ...sampleDoc.frames[0], index: 1 },
      ],
      is_materialized: true,
      can_undo: true,
      can_redo: false,
    });
    await useEditorStore.getState().redoAction();
    expect(useEditorStore.getState().document?.can_undo).toBe(true);
    expect(useEditorStore.getState().document?.can_redo).toBe(false);
  });

  it("manages background eraser tools, commits frame pixels, and tracks dirty/saved state", async () => {
    vi.mocked(ipc.openImage).mockResolvedValueOnce(sampleDoc);
    await useEditorStore.getState().openFile("C:/test/anim.webp");
    expect(useEditorStore.getState().isDirty).toBe(false);

    useEditorStore.getState().setRawPatchMode(true);
    useEditorStore.getState().setActiveTool("magic-erase");
    expect(useEditorStore.getState().activeTool).toBe("magic-erase");
    expect(useEditorStore.getState().rawPatchMode).toBe(false);

    useEditorStore.getState().setMagicTolerance(500);
    expect(useEditorStore.getState().magicTolerance).toBe(255);
    useEditorStore.getState().setEraserShape("square");
    useEditorStore.getState().setEraserSize(48);
    expect(useEditorStore.getState().eraserShape).toBe("square");
    expect(useEditorStore.getState().eraserSize).toBe(48);

    vi.mocked(ipc.updateFramePixels).mockResolvedValueOnce({
      frames: sampleDoc.frames,
      is_materialized: true,
      can_undo: true,
      can_redo: false,
    });
    const rgba = new Uint8Array(128 * 128 * 4);
    await useEditorStore.getState().commitFramePixelsAction(1, rgba);
    expect(ipc.updateFramePixels).toHaveBeenCalledWith(1, rgba);
    expect(useEditorStore.getState().isDirty).toBe(true);

    useEditorStore.getState().markSaved("C:/test/anim_saved.webp");
    expect(useEditorStore.getState().isDirty).toBe(false);
    expect(useEditorStore.getState().document?.file_path).toBe(
      "C:/test/anim_saved.webp"
    );
    expect(useEditorStore.getState().document?.file_name).toBe(
      "anim_saved.webp"
    );
  });

  it("blocks playback and multi-frame edits when a PNG document is opened while allowing pixel edits", async () => {
    const pngDoc: DocumentMeta = {
      ...sampleDoc,
      file_path: "C:/test/photo.png",
      file_name: "photo.png",
      source_format: "Png",
      frames: [{ ...sampleDoc.frames[0], duration_ms: 0 }],
    };
    vi.mocked(ipc.openImage).mockResolvedValueOnce(pngDoc);
    await useEditorStore.getState().openFile("C:/test/photo.png");

    useEditorStore.getState().togglePlay();
    useEditorStore.getState().setPlaying(true);
    useEditorStore.getState().stepFrame(1);
    expect(useEditorStore.getState().isPlaying).toBe(false);
    expect(useEditorStore.getState().selectedFrameIndex).toBe(0);

    await useEditorStore
      .getState()
      .insertFramesAction(0, ["C:/extra.png"], 100, "PadCenter");
    await useEditorStore.getState().duplicateFrameAction(1);
    await useEditorStore.getState().deleteFrameAction(1);
    expect(ipc.insertFrames).not.toHaveBeenCalled();
    expect(ipc.updateTimeline).not.toHaveBeenCalled();

    vi.mocked(ipc.updateFramePixels).mockResolvedValueOnce({
      frames: pngDoc.frames,
      is_materialized: true,
      can_undo: true,
      can_redo: false,
    });
    await useEditorStore
      .getState()
      .commitFramePixelsAction(1, new Uint8Array(128 * 128 * 4));
    expect(ipc.updateFramePixels).toHaveBeenCalledTimes(1);
    expect(useEditorStore.getState().isDirty).toBe(true);
  });
});
