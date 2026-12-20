export type BlendMode = "AlphaBlend" | "NoBlend";

export type DisposeMode = "None" | "Background";

export type CompressionKind =
  | "Lossy"
  | "Lossless"
  | "LossyWithAlpha"
  | "Unknown";

export type FitMode = "PadCenter" | "Contain" | "Cover" | "Stretch";

export type SourceFormat = "WebP" | "Png";

export interface Vp8xFlags {
  icc: boolean;
  alpha: boolean;
  exif: boolean;
  xmp: boolean;
  animation: boolean;
}

export interface AnmfChunkMeta {
  index: number;
  x: number;
  y: number;
  width: number;
  height: number;
  duration_ms: number;
  blend: BlendMode;
  dispose: DisposeMode;
  compression: CompressionKind;
  has_alpha_chunk: boolean;
  payload_bytes: number;
}

export interface ChunkSummary {
  fourcc: string;
  offset: number;
  size: number;
}

export interface RiffMetadata {
  file_size: number;
  riff_size: number;
  canvas_width: number;
  canvas_height: number;
  is_animated: boolean;
  has_vp8x: boolean;
  vp8x_flags: Vp8xFlags;
  bg_color: number | null;
  loop_count: number;
  has_iccp: boolean;
  has_exif: boolean;
  has_xmp: boolean;
  chunks: ChunkSummary[];
  anmf_frames: AnmfChunkMeta[];
}

export interface FrameMeta {
  id: number;
  index: number;
  duration_ms: number;
  width: number;
  height: number;
  patch_x: number;
  patch_y: number;
  patch_width: number;
  patch_height: number;
  blend: BlendMode | null;
  dispose: DisposeMode | null;
  compression: CompressionKind;
  has_alpha_chunk: boolean;
  payload_bytes: number;
}

export interface DocumentMeta {
  file_path: string | null;
  file_name: string;
  source_format?: SourceFormat;
  canvas_width: number;
  canvas_height: number;
  loop_count: number;
  is_materialized: boolean;
  can_undo: boolean;
  can_redo: boolean;
  riff_metadata: RiffMetadata;
  frames: FrameMeta[];
}

export interface TimelineSnapshot {
  frames: FrameMeta[];
  is_materialized: boolean;
  can_undo: boolean;
  can_redo: boolean;
}

export type TimelineAction =
  | { type: "Reorder"; from_index: number; to_index: number }
  | { type: "Delete"; frame_id: number }
  | { type: "SetDuration"; frame_id: number; duration_ms: number }
  | { type: "Duplicate"; frame_id: number };

export interface EncodeOptions {
  lossless: boolean;
  quality: number;
  method: number;
  allow_mixed: boolean;
  loop_count: number;
  exact: boolean;
}

export interface EncodeProgress {
  current_frame: number;
  total_frames: number;
  phase: string;
}

export interface SaveStats {
  path: string;
  output_bytes: number;
  original_bytes: number | null;
  frame_count: number;
  elapsed_ms: number;
}
