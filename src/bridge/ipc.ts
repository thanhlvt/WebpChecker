import { Channel, invoke } from "@tauri-apps/api/core";
import type {
  DocumentMeta,
  EncodeOptions,
  EncodeProgress,
  FitMode,
  SaveStats,
  TimelineAction,
  TimelineSnapshot,
} from "../types/webp";

export async function openWebp(path: string): Promise<DocumentMeta> {
  return invoke<DocumentMeta>("open_webp", { path });
}

export async function openImage(path: string): Promise<DocumentMeta> {
  return invoke<DocumentMeta>("open_image", { path });
}

export async function getFrame(
  frameId: number,
  rawPatch = false
): Promise<Uint8Array> {
  const buffer = await invoke<ArrayBuffer>("get_frame", {
    frameId,
    rawPatch,
  });
  return new Uint8Array(buffer);
}

export async function getThumbnail(
  frameId: number,
  maxPx = 96
): Promise<Uint8Array> {
  const buffer = await invoke<ArrayBuffer>("get_thumbnail", {
    frameId,
    maxPx,
  });
  return new Uint8Array(buffer);
}

export async function exportFrame(
  frameId: number,
  path: string
): Promise<void> {
  return invoke<void>("export_frame", { frameId, path });
}

export async function replaceFrame(
  frameId: number,
  imgPath: string,
  fitMode: FitMode
): Promise<TimelineSnapshot> {
  return invoke<TimelineSnapshot>("replace_frame", {
    frameId,
    imgPath,
    fitMode,
  });
}

export async function insertFrames(
  index: number,
  imgPaths: string[],
  durationMs: number,
  fitMode: FitMode
): Promise<TimelineSnapshot> {
  return invoke<TimelineSnapshot>("insert_frames", {
    index,
    imgPaths,
    durationMs,
    fitMode,
  });
}

export async function updateFramePixels(
  frameId: number,
  rgba: Uint8Array
): Promise<TimelineSnapshot> {
  return invoke<TimelineSnapshot>("update_frame_pixels", rgba, {
    headers: { "x-frame-id": String(frameId) },
  });
}

export async function updateTimeline(
  action: TimelineAction
): Promise<TimelineSnapshot> {
  return invoke<TimelineSnapshot>("update_timeline", { action });
}

export async function undo(): Promise<TimelineSnapshot> {
  return invoke<TimelineSnapshot>("undo");
}

export async function redo(): Promise<TimelineSnapshot> {
  return invoke<TimelineSnapshot>("redo");
}

export async function saveWebp(
  path: string,
  options: EncodeOptions,
  onProgress: (progress: EncodeProgress) => void
): Promise<SaveStats> {
  const channel = new Channel<EncodeProgress>();
  channel.onmessage = onProgress;
  return invoke<SaveStats>("save_webp", {
    path,
    options,
    onProgress: channel,
  });
}

export async function savePng(path: string): Promise<SaveStats> {
  return invoke<SaveStats>("save_png", { path });
}
