import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { ExportModal } from "./ExportModal";
import { useEditorStore } from "../store/useEditorStore";
import * as ipc from "../bridge/ipc";
import { save } from "@tauri-apps/plugin-dialog";
import type { DocumentMeta } from "../types/webp";

vi.mock("@tauri-apps/plugin-dialog", () => ({
  open: vi.fn(),
  save: vi.fn(),
}));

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

const sampleDoc: DocumentMeta = {
  file_path: "C:/demo.webp",
  file_name: "demo.webp",
  canvas_width: 64,
  canvas_height: 64,
  loop_count: 2,
  is_materialized: true,
  can_undo: true,
  can_redo: false,
  riff_metadata: {
    file_size: 4096,
    riff_size: 4088,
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
    loop_count: 2,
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
      blend: null,
      dispose: null,
      compression: "Unknown",
      has_alpha_chunk: false,
      payload_bytes: 16384,
    },
  ],
};

describe("ExportModal", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    useEditorStore.setState({
      document: sampleDoc,
      isExportOpen: true,
    });
  });

  it("encodes WebP with selected options and displays SaveStats", async () => {
    vi.mocked(save).mockResolvedValueOnce("C:/demo_edited.webp");
    vi.mocked(ipc.saveWebp).mockImplementationOnce(
      async (path, _opts, onProgress) => {
        onProgress({ current_frame: 1, total_frames: 1, phase: "encoding" });
        return {
          path,
          output_bytes: 2048,
          original_bytes: 4096,
          frame_count: 1,
          elapsed_ms: 15,
        };
      }
    );

    render(<ExportModal />);

    fireEvent.click(screen.getByRole("button", { name: "Lossy" }));
    fireEvent.change(screen.getByLabelText(/Quality/i), {
      target: { value: "82" },
    });
    fireEvent.change(screen.getByLabelText(/Loop Count/i), {
      target: { value: "4" },
    });

    fireEvent.click(screen.getByRole("button", { name: /Save As/i }));

    await waitFor(() => {
      expect(ipc.saveWebp).toHaveBeenCalledWith(
        "C:/demo_edited.webp",
        expect.objectContaining({
          lossless: false,
          quality: 82,
          loop_count: 4,
        }),
        expect.any(Function)
      );
    });

    expect(await screen.findByText(/Saved 1 frames in 15 ms/)).toBeInTheDocument();
    expect(screen.getByText("Output: 2.0 KB")).toBeInTheDocument();
  });

  it("saves directly to the open WebP file path when clicking Save", async () => {
    useEditorStore.setState({
      document: sampleDoc,
      isExportOpen: true,
      isDirty: true,
    });

    vi.mocked(ipc.saveWebp).mockImplementationOnce(
      async (path, _opts, onProgress) => {
        onProgress({ current_frame: 1, total_frames: 1, phase: "writing" });
        return {
          path,
          output_bytes: 1536,
          original_bytes: 4096,
          frame_count: 1,
          elapsed_ms: 10,
        };
      }
    );

    render(<ExportModal />);
    fireEvent.click(screen.getByRole("button", { name: /^Save$/i }));

    await waitFor(() => {
      expect(ipc.saveWebp).toHaveBeenCalledWith(
        "C:/demo.webp",
        expect.objectContaining({ lossless: true, exact: true }),
        expect.any(Function)
      );
    });
    expect(save).not.toHaveBeenCalled();
    expect(useEditorStore.getState().isDirty).toBe(false);
  });

  it("supports saving PNG and exporting Save As WebP when editing a PNG document", async () => {
    const pngDoc: DocumentMeta = {
      ...sampleDoc,
      file_path: "C:/photo.png",
      file_name: "photo.png",
      source_format: "Png",
    };
    useEditorStore.setState({
      document: pngDoc,
      isExportOpen: true,
      isDirty: true,
    });

    vi.mocked(ipc.savePng).mockResolvedValueOnce({
      path: "C:/photo.png",
      output_bytes: 1024,
      original_bytes: 4096,
      frame_count: 1,
      elapsed_ms: 9,
    });

    render(<ExportModal />);
    expect(
      screen.getByRole("heading", { name: "Save PNG Image" })
    ).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: /^Save$/i }));
    await waitFor(() => {
      expect(ipc.savePng).toHaveBeenCalledWith("C:/photo.png");
    });
    expect(await screen.findByText(/Saved 1 frames in 9 ms/)).toBeInTheDocument();
    expect(useEditorStore.getState().isDirty).toBe(false);

    // Switch to WebP output format and Save As WebP...
    fireEvent.click(screen.getByRole("button", { name: "WebP" }));
    expect(
      screen.getByRole("heading", { name: "Save As WebP" })
    ).toBeInTheDocument();

    vi.mocked(save).mockResolvedValueOnce("C:/photo.webp");
    vi.mocked(ipc.saveWebp).mockResolvedValueOnce({
      path: "C:/photo.webp",
      output_bytes: 640,
      original_bytes: 4096,
      frame_count: 1,
      elapsed_ms: 14,
    });

    fireEvent.click(screen.getByRole("button", { name: /Save As WebP/i }));
    await waitFor(() => {
      expect(ipc.saveWebp).toHaveBeenCalledWith(
        "C:/photo.webp",
        expect.objectContaining({ lossless: true, exact: true }),
        expect.any(Function)
      );
    });
    // Exporting a WebP copy keeps the active PNG file_path intact
    expect(useEditorStore.getState().document?.file_path).toBe("C:/photo.png");
    expect(await screen.findByText(/Saved 1 frames in 14 ms/)).toBeInTheDocument();
  });
});
