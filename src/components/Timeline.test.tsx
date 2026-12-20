import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { Timeline } from "./Timeline";
import { useEditorStore } from "../store/useEditorStore";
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
  savePng: vi.fn(),
}));

const doc: DocumentMeta = {
  file_path: "C:/anim.webp",
  file_name: "anim.webp",
  canvas_width: 64,
  canvas_height: 64,
  loop_count: 0,
  is_materialized: false,
  can_undo: false,
  can_redo: false,
  riff_metadata: {
    file_size: 1024,
    riff_size: 1016,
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
      blend: "AlphaBlend",
      dispose: "None",
      compression: "Lossless",
      has_alpha_chunk: false,
      payload_bytes: 200,
    },
    {
      id: 2,
      index: 1,
      duration_ms: 200,
      width: 64,
      height: 64,
      patch_x: 0,
      patch_y: 0,
      patch_width: 64,
      patch_height: 64,
      blend: "AlphaBlend",
      dispose: "None",
      compression: "Lossless",
      has_alpha_chunk: false,
      payload_bytes: 250,
    },
  ],
};

describe("Timeline", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    useEditorStore.setState({
      document: null,
      selectedFrameIndex: 0,
      isPlaying: false,
    });
    if (typeof URL.createObjectURL !== "function") {
      Object.defineProperty(URL, "createObjectURL", {
        writable: true,
        value: vi.fn(() => "blob:mock-thumb"),
      });
    } else {
      vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:mock-thumb");
    }
    if (typeof URL.revokeObjectURL !== "function") {
      Object.defineProperty(URL, "revokeObjectURL", {
        writable: true,
        value: vi.fn(),
      });
    }
  });

  it("renders empty placeholder when no document is loaded", () => {
    render(<Timeline />);
    expect(
      screen.getByText(
        "Timeline filmstrip will appear here once a WebP or PNG is opened"
      )
    ).toBeInTheDocument();
  });

  it("loads thumbnails and supports click & scrubber selection", async () => {
    vi.mocked(ipc.getThumbnail).mockResolvedValue(
      new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10])
    );

    useEditorStore.setState({ document: doc, selectedFrameIndex: 0 });
    render(<Timeline />);

    expect(screen.getByText("Timeline (2 frames)")).toBeInTheDocument();
    expect(screen.getByText("Total: 300 ms")).toBeInTheDocument();

    await waitFor(() => {
      expect(ipc.getThumbnail).toHaveBeenCalledWith(1, 96);
      expect(ipc.getThumbnail).toHaveBeenCalledWith(2, 96);
    });

    fireEvent.click(screen.getByRole("button", { name: "Frame 2" }));
    expect(useEditorStore.getState().selectedFrameIndex).toBe(1);

    const scrubber = screen.getByLabelText("Timeline scrubber");
    fireEvent.change(scrubber, { target: { value: "0" } });
    expect(useEditorStore.getState().selectedFrameIndex).toBe(0);
  });

  it("edits frame duration inline and triggers Duplicate/Delete/Context menu", async () => {
    vi.mocked(ipc.getThumbnail).mockResolvedValue(
      new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10])
    );
    vi.mocked(ipc.updateTimeline).mockResolvedValue({
      frames: [
        { ...doc.frames[0], duration_ms: 240 },
        doc.frames[1],
      ],
      is_materialized: true,
      can_undo: true,
      can_redo: false,
    });

    useEditorStore.setState({ document: doc, selectedFrameIndex: 0 });
    render(<Timeline />);

    const durationInput = screen.getByLabelText("Frame 1 duration");
    fireEvent.change(durationInput, { target: { value: "240" } });
    fireEvent.blur(durationInput);

    await waitFor(() => {
      expect(ipc.updateTimeline).toHaveBeenCalledWith({
        type: "SetDuration",
        frame_id: 1,
        duration_ms: 240,
      });
    });

    fireEvent.click(screen.getByRole("button", { name: "Duplicate" }));
    await waitFor(() => {
      expect(ipc.updateTimeline).toHaveBeenCalledWith({
        type: "Duplicate",
        frame_id: 1,
      });
    });

    fireEvent.contextMenu(screen.getByRole("button", { name: "Frame 2" }));
    expect(screen.getByRole("menu")).toBeInTheDocument();
    expect(screen.getByRole("menuitem", { name: "Export PNG" })).toBeInTheDocument();
    expect(screen.getByRole("menuitem", { name: "Insert Before" })).toBeInTheDocument();
  });

  it("disables animation actions when viewing a PNG document", async () => {
    vi.mocked(ipc.getThumbnail).mockResolvedValue(
      new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10])
    );
    const pngDoc: DocumentMeta = {
      ...doc,
      file_path: "C:/single.png",
      file_name: "single.png",
      source_format: "Png",
      frames: [doc.frames[0]],
    };
    useEditorStore.setState({ document: pngDoc, selectedFrameIndex: 0 });
    render(<Timeline />);

    expect(screen.getByText("PNG Image (Single Frame)")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Duplicate" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Delete" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Export PNG" })).toBeEnabled();
    expect(screen.getByRole("button", { name: "Replace" })).toBeEnabled();
  });
});
