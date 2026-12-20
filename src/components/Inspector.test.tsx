import { beforeEach, describe, expect, it } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import { Inspector } from "./Inspector";
import { useEditorStore } from "../store/useEditorStore";
import type { DocumentMeta } from "../types/webp";

const doc: DocumentMeta = {
  file_path: "C:/anim.webp",
  file_name: "anim.webp",
  canvas_width: 256,
  canvas_height: 128,
  loop_count: 3,
  is_materialized: false,
  can_undo: false,
  can_redo: false,
  riff_metadata: {
    file_size: 2048,
    riff_size: 2040,
    canvas_width: 256,
    canvas_height: 128,
    is_animated: true,
    has_vp8x: true,
    vp8x_flags: {
      icc: true,
      alpha: true,
      exif: false,
      xmp: false,
      animation: true,
    },
    bg_color: 0x11223344,
    loop_count: 3,
    has_iccp: true,
    has_exif: false,
    has_xmp: false,
    chunks: [
      { fourcc: "VP8X", offset: 12, size: 10 },
      { fourcc: "ANIM", offset: 30, size: 6 },
    ],
    anmf_frames: [],
  },
  frames: [
    {
      id: 1,
      index: 0,
      duration_ms: 90,
      width: 256,
      height: 128,
      patch_x: 0,
      patch_y: 0,
      patch_width: 256,
      patch_height: 128,
      blend: "AlphaBlend",
      dispose: "None",
      compression: "Lossless",
      has_alpha_chunk: false,
      payload_bytes: 1200,
    },
    {
      id: 2,
      index: 1,
      duration_ms: 140,
      width: 256,
      height: 128,
      patch_x: 10,
      patch_y: 20,
      patch_width: 80,
      patch_height: 40,
      blend: "NoBlend",
      dispose: "Background",
      compression: "LossyWithAlpha",
      has_alpha_chunk: true,
      payload_bytes: 600,
    },
  ],
};

describe("Inspector", () => {
  beforeEach(() => {
    useEditorStore.setState({
      document: null,
      selectedFrameIndex: 0,
    });
  });

  it("renders empty placeholder when no document is loaded", () => {
    render(<Inspector />);
    expect(screen.getByText("RIFF & Frame Inspector")).toBeInTheDocument();
  });

  it("displays RIFF metadata and navigates between ANMF frames", () => {
    useEditorStore.setState({ document: doc, selectedFrameIndex: 0 });
    render(<Inspector />);

    expect(screen.getAllByText("256 × 128").length).toBe(2);
    expect(screen.getByText("0x11223344")).toBeInTheDocument();
    expect(screen.getByText("Frame #1 (ANMF)")).toBeInTheDocument();
    expect(screen.getByText("90 ms")).toBeInTheDocument();

    fireEvent.click(screen.getByLabelText("Next frame"));
    expect(screen.getByText("Frame #2 (ANMF)")).toBeInTheDocument();
    expect(screen.getByText("140 ms")).toBeInTheDocument();
    expect(screen.getByText("(10, 20)")).toBeInTheDocument();
    expect(screen.getByText("80 × 40")).toBeInTheDocument();
    expect(screen.getByText("LossyWithAlpha")).toBeInTheDocument();
  });

  it("displays PNG image metadata when a PNG document is loaded", () => {
    const pngDoc: DocumentMeta = {
      ...doc,
      file_path: "C:/pic.png",
      file_name: "pic.png",
      source_format: "Png",
      frames: [doc.frames[0]],
    };
    useEditorStore.setState({ document: pngDoc, selectedFrameIndex: 0 });
    render(<Inspector />);

    expect(screen.getByText("PNG Image")).toBeInTheDocument();
    expect(screen.getByText("PNG (RGBA8)")).toBeInTheDocument();
    expect(screen.getByText("Image Frame #1")).toBeInTheDocument();
    expect(screen.queryByText("RIFF Container")).not.toBeInTheDocument();
  });
});
