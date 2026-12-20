import { describe, expect, it, vi, beforeEach } from "vitest";
import {
  openWebp,
  openImage,
  getFrame,
  getThumbnail,
  exportFrame,
  replaceFrame,
  insertFrames,
  updateFramePixels,
  updateTimeline,
  undo,
  redo,
  saveWebp,
  savePng,
} from "./ipc";
import { invoke } from "@tauri-apps/api/core";

vi.mock("@tauri-apps/api/core", () => {
  class MockChannel {
    onmessage: ((msg: unknown) => void) | null = null;
  }
  return {
    invoke: vi.fn(),
    Channel: MockChannel,
  };
});

const mockedInvoke = vi.mocked(invoke);

describe("IPC Bridge", () => {
  beforeEach(() => {
    mockedInvoke.mockReset();
  });

  it("openWebp invokes open_webp and returns typed DocumentMeta", async () => {
    const mockDoc = {
      file_path: "C:/sample/anim.webp",
      file_name: "anim.webp",
      canvas_width: 64,
      canvas_height: 64,
      loop_count: 0,
      is_materialized: false,
      can_undo: false,
      can_redo: false,
      riff_metadata: {
        file_size: 2048,
        riff_size: 2040,
        canvas_width: 64,
        canvas_height: 64,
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
          width: 64,
          height: 64,
          patch_x: 0,
          patch_y: 0,
          patch_width: 64,
          patch_height: 64,
          blend: "AlphaBlend" as const,
          dispose: "None" as const,
          compression: "Lossless" as const,
          has_alpha_chunk: false,
          payload_bytes: 512,
        },
      ],
    };

    mockedInvoke.mockResolvedValueOnce(mockDoc);
    const result = await openWebp("C:/sample/anim.webp");

    expect(mockedInvoke).toHaveBeenCalledWith("open_webp", {
      path: "C:/sample/anim.webp",
    });
    expect(result.canvas_width).toBe(64);
    expect(result.frames).toHaveLength(1);
  });

  it("getFrame returns Uint8Array wrapping binary ArrayBuffer of expected RGBA size", async () => {
    const width = 4;
    const height = 4;
    const raw = new Uint8Array(width * height * 4);
    raw[0] = 200;
    raw[1] = 100;
    raw[2] = 50;
    raw[3] = 128;

    mockedInvoke.mockResolvedValueOnce(raw.buffer);

    const frame = await getFrame(1, false);
    expect(mockedInvoke).toHaveBeenCalledWith("get_frame", {
      frameId: 1,
      rawPatch: false,
    });
    expect(frame).toBeInstanceOf(Uint8Array);
    expect(frame.byteLength).toBe(width * height * 4);
    expect(Array.from(frame.slice(0, 4))).toEqual([200, 100, 50, 128]);
  });

  it("getThumbnail invokes get_thumbnail and returns PNG bytes", async () => {
    const pngSig = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);
    mockedInvoke.mockResolvedValueOnce(pngSig.buffer);

    const thumb = await getThumbnail(3, 96);
    expect(mockedInvoke).toHaveBeenCalledWith("get_thumbnail", {
      frameId: 3,
      maxPx: 96,
    });
    expect(Array.from(thumb)).toEqual([137, 80, 78, 71, 13, 10, 26, 10]);
  });

  it("invokes timeline edit and undo/redo commands with matching arguments", async () => {
    const snap = {
      frames: [],
      is_materialized: true,
      can_undo: true,
      can_redo: false,
    };
    mockedInvoke.mockResolvedValue(snap);

    await exportFrame(2, "C:/out.png");
    expect(mockedInvoke).toHaveBeenCalledWith("export_frame", {
      frameId: 2,
      path: "C:/out.png",
    });

    await replaceFrame(2, "C:/new.png", "Contain");
    expect(mockedInvoke).toHaveBeenCalledWith("replace_frame", {
      frameId: 2,
      imgPath: "C:/new.png",
      fitMode: "Contain",
    });

    await insertFrames(1, ["C:/a.png"], 120, "PadCenter");
    expect(mockedInvoke).toHaveBeenCalledWith("insert_frames", {
      index: 1,
      imgPaths: ["C:/a.png"],
      durationMs: 120,
      fitMode: "PadCenter",
    });

    await updateFramePixels(2, new Uint8Array([1, 2, 3, 4]));
    expect(mockedInvoke).toHaveBeenCalledWith(
      "update_frame_pixels",
      new Uint8Array([1, 2, 3, 4]),
      { headers: { "x-frame-id": "2" } }
    );

    await updateTimeline({ type: "Reorder", from_index: 0, to_index: 1 });
    expect(mockedInvoke).toHaveBeenCalledWith("update_timeline", {
      action: { type: "Reorder", from_index: 0, to_index: 1 },
    });

    await undo();
    expect(mockedInvoke).toHaveBeenCalledWith("undo");

    await redo();
    expect(mockedInvoke).toHaveBeenCalledWith("redo");
  });

  it("saveWebp invokes save_webp with options and a Channel", async () => {
    const stats = {
      path: "C:/out.webp",
      output_bytes: 1234,
      original_bytes: 2000,
      frame_count: 3,
      elapsed_ms: 42,
    };
    mockedInvoke.mockResolvedValueOnce(stats);

    const onProgress = vi.fn();
    const res = await saveWebp(
      "C:/out.webp",
      {
        lossless: false,
        quality: 85,
        method: 4,
        allow_mixed: true,
        loop_count: 2,
        exact: false,
      },
      onProgress
    );

    expect(mockedInvoke).toHaveBeenCalledWith(
      "save_webp",
      expect.objectContaining({
        path: "C:/out.webp",
        options: expect.objectContaining({ quality: 85, allow_mixed: true }),
      })
    );
    expect(res.output_bytes).toBe(1234);
  });

  it("openImage and savePng invoke open_image and save_png", async () => {
    mockedInvoke.mockResolvedValueOnce({
      file_path: "C:/pic.png",
      file_name: "pic.png",
      source_format: "Png",
      canvas_width: 32,
      canvas_height: 32,
      loop_count: 0,
      is_materialized: false,
      can_undo: false,
      can_redo: false,
      riff_metadata: {
        file_size: 1024,
        riff_size: 0,
        canvas_width: 32,
        canvas_height: 32,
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
      frames: [],
    });

    const doc = await openImage("C:/pic.png");
    expect(mockedInvoke).toHaveBeenCalledWith("open_image", {
      path: "C:/pic.png",
    });
    expect(doc.source_format).toBe("Png");

    mockedInvoke.mockResolvedValueOnce({
      path: "C:/pic_out.png",
      output_bytes: 900,
      original_bytes: 1024,
      frame_count: 1,
      elapsed_ms: 8,
    });
    const stats = await savePng("C:/pic_out.png");
    expect(mockedInvoke).toHaveBeenCalledWith("save_png", {
      path: "C:/pic_out.png",
    });
    expect(stats.output_bytes).toBe(900);
  });
});
