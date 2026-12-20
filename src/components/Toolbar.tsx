import { open } from "@tauri-apps/plugin-dialog";
import {
  FolderOpen,
  Maximize2,
  Scan,
  Layers,
  Eye,
  Flame,
  SquareCode,
  Play,
  Pause,
  SkipBack,
  SkipForward,
  Repeat,
  Undo2,
  Redo2,
  ImagePlus,
  Save,
} from "lucide-react";
import {
  FIT_MODES,
  PLAYBACK_SPEEDS,
  useEditorStore,
  type ViewMode,
} from "../store/useEditorStore";
import type { FitMode } from "../types/webp";

const VIEW_MODES: {
  mode: ViewMode;
  label: string;
  short: string;
  icon: typeof Eye;
}[] = [
  { mode: 0, label: "RGBA + Checkerboard", short: "RGBA", icon: Layers },
  { mode: 1, label: "RGB Only (Ignore Alpha)", short: "RGB", icon: Eye },
  { mode: 2, label: "Alpha Grayscale", short: "Alpha", icon: Scan },
  { mode: 3, label: "Alpha Fringe Heatmap", short: "Heatmap", icon: Flame },
];

export function Toolbar() {
  const document = useEditorStore((s) => s.document);
  const selectedFrameIndex = useEditorStore((s) => s.selectedFrameIndex);
  const viewMode = useEditorStore((s) => s.viewMode);
  const rawPatchMode = useEditorStore((s) => s.rawPatchMode);
  const zoom = useEditorStore((s) => s.zoom);
  const isLoading = useEditorStore((s) => s.isLoading);
  const isPlaying = useEditorStore((s) => s.isPlaying);
  const playbackSpeed = useEditorStore((s) => s.playbackSpeed);
  const loopPlayback = useEditorStore((s) => s.loopPlayback);
  const defaultFitMode = useEditorStore((s) => s.defaultFitMode);
  const isDirty = useEditorStore((s) => s.isDirty);

  const openFile = useEditorStore((s) => s.openFile);
  const setViewMode = useEditorStore((s) => s.setViewMode);
  const setRawPatchMode = useEditorStore((s) => s.setRawPatchMode);
  const requestFit = useEditorStore((s) => s.requestFit);
  const resetActualSize = useEditorStore((s) => s.resetActualSize);
  const togglePlay = useEditorStore((s) => s.togglePlay);
  const stepFrame = useEditorStore((s) => s.stepFrame);
  const setPlaybackSpeed = useEditorStore((s) => s.setPlaybackSpeed);
  const setLoopPlayback = useEditorStore((s) => s.setLoopPlayback);
  const setDefaultFitMode = useEditorStore((s) => s.setDefaultFitMode);
  const insertFramesAction = useEditorStore((s) => s.insertFramesAction);
  const undoAction = useEditorStore((s) => s.undoAction);
  const redoAction = useEditorStore((s) => s.redoAction);
  const setExportOpen = useEditorStore((s) => s.setExportOpen);

  const handleOpenClick = async () => {
    try {
      const selected = await open({
        multiple: false,
        filters: [{ name: "WebP & PNG Images", extensions: ["webp", "png"] }],
      });
      if (typeof selected === "string" && selected.length > 0) {
        await openFile(selected);
      }
    } catch (err) {
      useEditorStore.setState({
        error: err instanceof Error ? err.message : String(err),
      });
    }
  };

  const handleImportFramesClick = async () => {
    if (!document) return;
    try {
      const selected = await open({
        multiple: true,
        filters: [
          {
            name: "Images",
            extensions: ["png", "jpg", "jpeg", "bmp", "webp"],
          },
        ],
      });
      if (!selected) return;
      const paths = Array.isArray(selected) ? selected : [selected];
      if (paths.length > 0) {
        const insertAt = Math.min(
          selectedFrameIndex + 1,
          document.frames.length
        );
        const duration =
          document.frames[selectedFrameIndex]?.duration_ms || 100;
        await insertFramesAction(insertAt, paths, duration, defaultFitMode);
      }
    } catch (err) {
      useEditorStore.setState({
        error: err instanceof Error ? err.message : String(err),
      });
    }
  };

  const isPng = document?.source_format === "Png";

  const canInspectRawPatch =
    Boolean(document) &&
    !isPng &&
    !document?.is_materialized &&
    Boolean(document?.riff_metadata.is_animated);

  const hasMultipleFrames = Boolean(
    document && !isPng && document.frames.length > 1
  );

  return (
    <header className="flex h-12 shrink-0 items-center justify-between gap-2 overflow-x-auto border-b border-zinc-800 bg-zinc-900/90 px-3">
      <div className="flex items-center gap-2">
        <button
          type="button"
          onClick={handleOpenClick}
          disabled={isLoading}
          className="inline-flex shrink-0 items-center gap-1.5 rounded-md bg-sky-600 px-3 py-1.5 text-xs font-medium text-white transition hover:bg-sky-500 disabled:opacity-50"
        >
          <FolderOpen className="h-3.5 w-3.5" />
          Open WebP / PNG
        </button>

        <button
          type="button"
          disabled={!document}
          onClick={() => setExportOpen(true)}
          title={
            isPng
              ? "Save PNG / Save As WebP (Ctrl+S)"
              : "Save Animated WebP (Ctrl+S)"
          }
          className="inline-flex shrink-0 items-center gap-1.5 rounded-md bg-emerald-600 px-3 py-1.5 text-xs font-medium text-white transition hover:bg-emerald-500 disabled:opacity-40"
        >
          <Save className="h-3.5 w-3.5" />
          {isPng ? "Save PNG" : "Save WebP"}
          {isDirty && (
            <span
              title="Unsaved changes"
              aria-hidden="true"
              className="h-1.5 w-1.5 rounded-full bg-amber-300"
            />
          )}
        </button>

        <div className="inline-flex items-center gap-1 rounded-md border border-zinc-800 bg-zinc-950 p-0.5">
          <button
            type="button"
            aria-label="Undo"
            title="Undo (Ctrl+Z)"
            disabled={!document?.can_undo}
            onClick={() => void undoAction()}
            className="rounded p-1 text-zinc-300 transition hover:bg-zinc-800 disabled:opacity-35"
          >
            <Undo2 className="h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            aria-label="Redo"
            title="Redo (Ctrl+Y)"
            disabled={!document?.can_redo}
            onClick={() => void redoAction()}
            className="rounded p-1 text-zinc-300 transition hover:bg-zinc-800 disabled:opacity-35"
          >
            <Redo2 className="h-3.5 w-3.5" />
          </button>
        </div>

        <button
          type="button"
          disabled={!document || isPng}
          onClick={handleImportFramesClick}
          title={
            isPng
              ? "Adding frames is only available for WebP animations"
              : "Import images after current frame"
          }
          className="inline-flex shrink-0 items-center gap-1 rounded-md border border-zinc-800 bg-zinc-950 px-2.5 py-1 text-xs font-medium text-zinc-300 transition hover:bg-zinc-800 disabled:opacity-40"
        >
          <ImagePlus className="h-3.5 w-3.5 text-emerald-400" />
          Add Frames
        </button>

        <select
          aria-label="Import fit mode"
          title="Fit mode when importing mismatched image sizes"
          value={defaultFitMode}
          disabled={!document}
          onChange={(e) => setDefaultFitMode(e.target.value as FitMode)}
          className="rounded border border-zinc-800 bg-zinc-950 px-1.5 py-1 text-[11px] text-zinc-300 outline-none disabled:opacity-40"
        >
          {FIT_MODES.map((m) => (
            <option key={m} value={m}>
              Fit: {m}
            </option>
          ))}
        </select>

        <div className="mx-0.5 h-5 w-px bg-zinc-800" />

        {/* Playback Controls */}
        <div className="inline-flex items-center gap-1 rounded-md border border-zinc-800 bg-zinc-950 p-0.5">
          <button
            type="button"
            aria-label="Step backward"
            title="Previous Frame (Left Arrow)"
            disabled={!hasMultipleFrames}
            onClick={() => stepFrame(-1)}
            className="rounded p-1 text-zinc-300 transition hover:bg-zinc-800 disabled:opacity-35"
          >
            <SkipBack className="h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            aria-label={isPlaying ? "Pause" : "Play"}
            title={isPlaying ? "Pause (Space)" : "Play (Space)"}
            disabled={!hasMultipleFrames}
            onClick={togglePlay}
            className={`inline-flex items-center gap-1 rounded px-2 py-1 text-xs font-medium transition disabled:opacity-35 ${
              isPlaying
                ? "bg-amber-500/20 text-amber-300"
                : "bg-zinc-800 text-zinc-100 hover:bg-zinc-700"
            }`}
          >
            {isPlaying ? (
              <Pause className="h-3.5 w-3.5" />
            ) : (
              <Play className="h-3.5 w-3.5" />
            )}
          </button>
          <button
            type="button"
            aria-label="Step forward"
            title="Next Frame (Right Arrow)"
            disabled={!hasMultipleFrames}
            onClick={() => stepFrame(1)}
            className="rounded p-1 text-zinc-300 transition hover:bg-zinc-800 disabled:opacity-35"
          >
            <SkipForward className="h-3.5 w-3.5" />
          </button>

          <select
            aria-label="Playback speed"
            value={playbackSpeed}
            disabled={!hasMultipleFrames}
            onChange={(e) => setPlaybackSpeed(Number(e.target.value))}
            className="rounded bg-zinc-900 px-1.5 py-0.5 font-mono text-[11px] text-zinc-300 outline-none disabled:opacity-35"
          >
            {PLAYBACK_SPEEDS.map((spd) => (
              <option key={spd} value={spd}>
                {spd}x
              </option>
            ))}
          </select>

          <button
            type="button"
            aria-label="Toggle loop"
            aria-pressed={loopPlayback}
            title="Loop Playback"
            disabled={!hasMultipleFrames}
            onClick={() => setLoopPlayback(!loopPlayback)}
            className={`rounded p-1 transition disabled:opacity-35 ${
              loopPlayback
                ? "bg-sky-500/20 text-sky-300"
                : "text-zinc-500 hover:text-zinc-300"
            }`}
          >
            <Repeat className="h-3.5 w-3.5" />
          </button>
        </div>

        <div className="mx-0.5 h-5 w-px bg-zinc-800" />

        {/* View Modes */}
        <div
          className="inline-flex items-center rounded-md border border-zinc-800 bg-zinc-950 p-0.5"
          role="group"
          aria-label="Channel view modes"
        >
          {VIEW_MODES.map(({ mode, label, short, icon: Icon }) => {
            const active = viewMode === mode;
            return (
              <button
                key={mode}
                type="button"
                title={label}
                aria-pressed={active}
                onClick={() => setViewMode(mode)}
                className={`inline-flex items-center gap-1 rounded px-2.5 py-1 text-xs font-medium transition ${
                  active
                    ? "bg-zinc-800 text-sky-300 shadow-sm"
                    : "text-zinc-400 hover:text-zinc-200"
                }`}
              >
                <Icon className="h-3.5 w-3.5" />
                {short}
              </button>
            );
          })}
        </div>

        <button
          type="button"
          title="Inspect raw ANMF sub-frame patch without compositing"
          disabled={!canInspectRawPatch}
          aria-pressed={rawPatchMode}
          onClick={() => setRawPatchMode(!rawPatchMode)}
          className={`inline-flex shrink-0 items-center gap-1.5 rounded-md border px-2.5 py-1 text-xs font-medium transition disabled:cursor-not-allowed disabled:opacity-40 ${
            rawPatchMode
              ? "border-amber-500/60 bg-amber-500/15 text-amber-300"
              : "border-zinc-800 bg-zinc-950 text-zinc-400 hover:text-zinc-200"
          }`}
        >
          <SquareCode className="h-3.5 w-3.5" />
          Raw Patch
        </button>
      </div>

      <div className="flex shrink-0 items-center gap-1.5">
        <span className="min-w-[44px] text-right font-mono text-xs text-zinc-300">
          {Math.round(zoom * 100)}%
        </span>
        <button
          type="button"
          disabled={!document}
          onClick={requestFit}
          title="Fit image to viewport"
          className="inline-flex items-center gap-1 rounded border border-zinc-800 bg-zinc-950 px-2 py-1 text-xs text-zinc-300 hover:bg-zinc-800 disabled:opacity-40"
        >
          <Maximize2 className="h-3 w-3" />
          Fit
        </button>
        <button
          type="button"
          disabled={!document}
          onClick={resetActualSize}
          title="Zoom to 100% actual pixels"
          className="rounded border border-zinc-800 bg-zinc-950 px-2 py-1 text-xs text-zinc-300 hover:bg-zinc-800 disabled:opacity-40"
        >
          100%
        </button>
      </div>
    </header>
  );
}
