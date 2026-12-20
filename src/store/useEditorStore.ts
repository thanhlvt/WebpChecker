import { create } from "zustand";
import {
  exportFrame,
  insertFrames,
  openImage,
  redo,
  replaceFrame,
  undo,
  updateFramePixels,
  updateTimeline,
} from "../bridge/ipc";
import type { EraserShape, ViewportTool } from "../engine/eraseTools";
import { framePrefetcher } from "../engine/prefetcher";
import type { DocumentMeta, FitMode, TimelineSnapshot } from "../types/webp";

export type ViewMode = 0 | 1 | 2 | 3;

export const VIEW_MODE_LABELS: Record<ViewMode, string> = {
  0: "RGBA + Checker",
  1: "RGB Only",
  2: "Alpha Gray",
  3: "Alpha Heatmap",
};

export const PLAYBACK_SPEEDS = [0.25, 0.5, 1, 2] as const;

export const FIT_MODES: FitMode[] = ["PadCenter", "Contain", "Cover", "Stretch"];

export interface HoveredPixel {
  x: number;
  y: number;
  r: number;
  g: number;
  b: number;
  a: number;
}

export interface EditorState {
  document: DocumentMeta | null;
  selectedFrameIndex: number;
  viewMode: ViewMode;
  rawPatchMode: boolean;
  zoom: number;
  panX: number;
  panY: number;
  fitNonce: number;
  editRevision: number;
  thumbRevision: number;
  defaultFitMode: FitMode;
  hoveredPixel: HoveredPixel | null;
  isLoading: boolean;
  error: string | null;

  // Playback state (Step 4)
  isPlaying: boolean;
  playbackSpeed: number;
  loopPlayback: boolean;
  isExportOpen: boolean;

  // Viewport background eraser tools
  activeTool: ViewportTool;
  magicTolerance: number;
  magicContiguous: boolean;
  eraserShape: EraserShape;
  eraserSize: number;
  isDirty: boolean;

  openFile: (path: string) => Promise<void>;
  selectFrame: (index: number) => void;
  stepFrame: (delta: number) => void;
  togglePlay: () => void;
  setPlaying: (playing: boolean) => void;
  setPlaybackSpeed: (speed: number) => void;
  setLoopPlayback: (loop: boolean) => void;
  setViewMode: (mode: ViewMode) => void;
  setRawPatchMode: (enabled: boolean) => void;
  setDefaultFitMode: (mode: FitMode) => void;
  setTransform: (zoom: number, panX: number, panY: number) => void;
  requestFit: () => void;
  resetActualSize: () => void;
  setHoveredPixel: (pixel: HoveredPixel | null) => void;
  clearError: () => void;
  setExportOpen: (open: boolean) => void;
  setActiveTool: (tool: ViewportTool) => void;
  setMagicTolerance: (tolerance: number) => void;
  setMagicContiguous: (contiguous: boolean) => void;
  setEraserShape: (shape: EraserShape) => void;
  setEraserSize: (size: number) => void;
  markSaved: (savedPath: string) => void;

  // Editing actions (Step 5)
  commitFramePixelsAction: (frameId: number, rgba: Uint8Array) => Promise<void>;
  exportFrameAction: (frameId: number, path: string) => Promise<void>;
  replaceFrameAction: (
    frameId: number,
    imgPath: string,
    fitMode?: FitMode
  ) => Promise<void>;
  insertFramesAction: (
    index: number,
    imgPaths: string[],
    durationMs: number,
    fitMode?: FitMode
  ) => Promise<void>;
  reorderFramesAction: (fromIndex: number, toIndex: number) => Promise<void>;
  deleteFrameAction: (frameId: number) => Promise<void>;
  duplicateFrameAction: (frameId: number) => Promise<void>;
  setFrameDurationAction: (
    frameId: number,
    durationMs: number
  ) => Promise<void>;
  undoAction: () => Promise<void>;
  redoAction: () => Promise<void>;
}

function applySnapshotToState(
  state: EditorState,
  snap: TimelineSnapshot,
  opts: {
    nextSelectedIndex?: number;
    refreshThumbs?: boolean;
  } = {}
): Partial<EditorState> {
  if (!state.document) return {};
  const maxIndex = Math.max(0, snap.frames.length - 1);
  const nextIndex = Math.max(
    0,
    Math.min(opts.nextSelectedIndex ?? state.selectedFrameIndex, maxIndex)
  );
  return {
    document: {
      ...state.document,
      frames: snap.frames,
      is_materialized: snap.is_materialized,
      can_undo: snap.can_undo,
      can_redo: snap.can_redo,
    },
    selectedFrameIndex: nextIndex,
    rawPatchMode: snap.is_materialized ? false : state.rawPatchMode,
    isPlaying: false,
    editRevision: state.editRevision + 1,
    thumbRevision: opts.refreshThumbs
      ? state.thumbRevision + 1
      : state.thumbRevision,
    isDirty: true,
  };
}

export const useEditorStore = create<EditorState>((set, get) => ({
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

  openFile: async (path: string) => {
    set({ isLoading: true, error: null, isPlaying: false });
    try {
      framePrefetcher.clear();
      const doc = await openImage(path);
      set((state) => ({
        document: doc,
        selectedFrameIndex: 0,
        rawPatchMode: false,
        hoveredPixel: null,
        isLoading: false,
        isPlaying: false,
        panX: 0,
        panY: 0,
        fitNonce: state.fitNonce + 1,
        editRevision: state.editRevision + 1,
        thumbRevision: state.thumbRevision + 1,
        isDirty: false,
      }));
    } catch (err) {
      set({
        isLoading: false,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  },

  selectFrame: (index: number) => {
    const doc = get().document;
    if (!doc || doc.frames.length === 0) return;
    const clamped = Math.max(0, Math.min(index, doc.frames.length - 1));
    set({ selectedFrameIndex: clamped });
  },

  stepFrame: (delta: number) => {
    const { document: doc, selectedFrameIndex, loopPlayback } = get();
    if (!doc || doc.source_format === "Png" || doc.frames.length <= 1) return;
    const count = doc.frames.length;
    let next = selectedFrameIndex + delta;
    if (loopPlayback) {
      next = ((next % count) + count) % count;
    } else {
      next = Math.max(0, Math.min(next, count - 1));
    }
    set({ selectedFrameIndex: next, isPlaying: false });
  },

  togglePlay: () => {
    const { document: doc, isPlaying, selectedFrameIndex, loopPlayback } =
      get();
    if (!doc || doc.source_format === "Png" || doc.frames.length <= 1) return;
    if (!isPlaying && !loopPlayback && selectedFrameIndex >= doc.frames.length - 1) {
      set({ selectedFrameIndex: 0, isPlaying: true });
      return;
    }
    set({ isPlaying: !isPlaying });
  },

  setPlaying: (isPlaying: boolean) => {
    const doc = get().document;
    if (isPlaying && (!doc || doc.source_format === "Png" || doc.frames.length <= 1)) {
      return;
    }
    set({ isPlaying });
  },

  setPlaybackSpeed: (playbackSpeed: number) => set({ playbackSpeed }),

  setLoopPlayback: (loopPlayback: boolean) => set({ loopPlayback }),

  setViewMode: (viewMode: ViewMode) => set({ viewMode }),

  setRawPatchMode: (rawPatchMode: boolean) =>
    set((state) => ({
      rawPatchMode,
      hoveredPixel: null,
      panX: 0,
      panY: 0,
      fitNonce: state.fitNonce + 1,
    })),

  setDefaultFitMode: (defaultFitMode: FitMode) => set({ defaultFitMode }),

  setTransform: (zoom: number, panX: number, panY: number) =>
    set({
      zoom: Math.max(0.05, Math.min(zoom, 64)),
      panX,
      panY,
    }),

  requestFit: () =>
    set((state) => ({
      panX: 0,
      panY: 0,
      fitNonce: state.fitNonce + 1,
    })),

  resetActualSize: () => set({ zoom: 1, panX: 0, panY: 0 }),

  setHoveredPixel: (hoveredPixel: HoveredPixel | null) =>
    set({ hoveredPixel }),

  clearError: () => set({ error: null }),

  setExportOpen: (isExportOpen: boolean) => set({ isExportOpen }),

  setActiveTool: (activeTool: ViewportTool) =>
    set((state) => {
      if (activeTool === "pan") {
        return { activeTool };
      }
      return {
        activeTool,
        isPlaying: false,
        rawPatchMode: false,
        ...(state.rawPatchMode
          ? { panX: 0, panY: 0, fitNonce: state.fitNonce + 1 }
          : {}),
      };
    }),

  setMagicTolerance: (magicTolerance: number) =>
    set({ magicTolerance: Math.max(0, Math.min(255, Math.round(magicTolerance))) }),

  setMagicContiguous: (magicContiguous: boolean) => set({ magicContiguous }),

  setEraserShape: (eraserShape: EraserShape) => set({ eraserShape }),

  setEraserSize: (eraserSize: number) =>
    set({ eraserSize: Math.max(1, Math.min(200, Math.round(eraserSize))) }),

  markSaved: (savedPath: string) =>
    set((state) => {
      if (!state.document) return { isDirty: false };
      const fileName = savedPath.split(/[/\\]/).pop() || state.document.file_name;
      return {
        isDirty: false,
        document: {
          ...state.document,
          file_path: savedPath,
          file_name: fileName,
        },
      };
    }),

  commitFramePixelsAction: async (frameId: number, rgba: Uint8Array) => {
    try {
      const copy = new Uint8Array(rgba.byteLength);
      copy.set(rgba);
      const snap = await updateFramePixels(frameId, copy);
      framePrefetcher.setCached(frameId, false, copy);
      set((state) => applySnapshotToState(state, snap, { refreshThumbs: true }));
    } catch (err) {
      set({ error: err instanceof Error ? err.message : String(err) });
    }
  },

  exportFrameAction: async (frameId: number, path: string) => {
    try {
      await exportFrame(frameId, path);
    } catch (err) {
      set({ error: err instanceof Error ? err.message : String(err) });
    }
  },

  replaceFrameAction: async (
    frameId: number,
    imgPath: string,
    fitMode?: FitMode
  ) => {
    const mode = fitMode ?? get().defaultFitMode;
    try {
      const snap = await replaceFrame(frameId, imgPath, mode);
      framePrefetcher.invalidateFrame(frameId);
      set((state) => applySnapshotToState(state, snap, { refreshThumbs: true }));
    } catch (err) {
      set({ error: err instanceof Error ? err.message : String(err) });
    }
  },

  insertFramesAction: async (
    index: number,
    imgPaths: string[],
    durationMs: number,
    fitMode?: FitMode
  ) => {
    const doc = get().document;
    if (!doc || doc.source_format === "Png" || imgPaths.length === 0) return;
    const mode = fitMode ?? get().defaultFitMode;
    try {
      const snap = await insertFrames(index, imgPaths, durationMs, mode);
      set((state) =>
        applySnapshotToState(state, snap, {
          nextSelectedIndex: index,
          refreshThumbs: true,
        })
      );
    } catch (err) {
      set({ error: err instanceof Error ? err.message : String(err) });
    }
  },

  reorderFramesAction: async (fromIndex: number, toIndex: number) => {
    if (fromIndex === toIndex) return;
    try {
      const snap = await updateTimeline({
        type: "Reorder",
        from_index: fromIndex,
        to_index: toIndex,
      });
      set((state) =>
        applySnapshotToState(state, snap, {
          nextSelectedIndex: toIndex,
          refreshThumbs: false,
        })
      );
    } catch (err) {
      set({ error: err instanceof Error ? err.message : String(err) });
    }
  },

  deleteFrameAction: async (frameId: number) => {
    const doc = get().document;
    if (!doc || doc.source_format === "Png") return;
    const deletedIndex = doc.frames.findIndex((f) => f.id === frameId);
    try {
      const snap = await updateTimeline({ type: "Delete", frame_id: frameId });
      framePrefetcher.invalidateFrame(frameId);
      set((state) =>
        applySnapshotToState(state, snap, {
          nextSelectedIndex:
            deletedIndex >= 0 ? Math.min(deletedIndex, snap.frames.length - 1) : 0,
          refreshThumbs: false,
        })
      );
    } catch (err) {
      set({ error: err instanceof Error ? err.message : String(err) });
    }
  },

  duplicateFrameAction: async (frameId: number) => {
    const doc = get().document;
    if (!doc || doc.source_format === "Png") return;
    const idx = doc.frames.findIndex((f) => f.id === frameId);
    try {
      const snap = await updateTimeline({
        type: "Duplicate",
        frame_id: frameId,
      });
      set((state) =>
        applySnapshotToState(state, snap, {
          nextSelectedIndex: idx >= 0 ? idx + 1 : 0,
          refreshThumbs: true,
        })
      );
    } catch (err) {
      set({ error: err instanceof Error ? err.message : String(err) });
    }
  },

  setFrameDurationAction: async (frameId: number, durationMs: number) => {
    const safeDuration = Math.max(0, Math.round(durationMs));
    try {
      const snap = await updateTimeline({
        type: "SetDuration",
        frame_id: frameId,
        duration_ms: safeDuration,
      });
      set((state) => applySnapshotToState(state, snap, { refreshThumbs: false }));
    } catch (err) {
      set({ error: err instanceof Error ? err.message : String(err) });
    }
  },

  undoAction: async () => {
    try {
      const snap = await undo();
      framePrefetcher.clear();
      set((state) => applySnapshotToState(state, snap, { refreshThumbs: true }));
    } catch (err) {
      set({ error: err instanceof Error ? err.message : String(err) });
    }
  },

  redoAction: async () => {
    try {
      const snap = await redo();
      framePrefetcher.clear();
      set((state) => applySnapshotToState(state, snap, { refreshThumbs: true }));
    } catch (err) {
      set({ error: err instanceof Error ? err.message : String(err) });
    }
  },
}));
