import { useEffect, useState } from "react";
import { save } from "@tauri-apps/plugin-dialog";
import { CheckCircle2, Save, X } from "lucide-react";
import { savePng, saveWebp } from "../bridge/ipc";
import { useEditorStore } from "../store/useEditorStore";
import type { EncodeProgress, SaveStats } from "../types/webp";

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export function ExportModal() {
  const document = useEditorStore((s) => s.document);
  const isExportOpen = useEditorStore((s) => s.isExportOpen);
  const setExportOpen = useEditorStore((s) => s.setExportOpen);
  const markSaved = useEditorStore((s) => s.markSaved);

  const [outputFormat, setOutputFormat] = useState<"png" | "webp">("webp");
  const [lossless, setLossless] = useState(true);
  const [quality, setQuality] = useState(90);
  const [method, setMethod] = useState(4);
  const [allowMixed, setAllowMixed] = useState(false);
  const [exact, setExact] = useState(true);
  const [loopCount, setLoopCount] = useState(0);

  const [isSaving, setIsSaving] = useState(false);
  const [progress, setProgress] = useState<EncodeProgress | null>(null);
  const [stats, setStats] = useState<SaveStats | null>(null);
  const [saveError, setSaveError] = useState<string | null>(null);

  useEffect(() => {
    if (isExportOpen && document) {
      setOutputFormat(document.source_format === "Png" ? "png" : "webp");
      setLoopCount(document.loop_count);
      setProgress(null);
      setStats(null);
      setSaveError(null);
    }
    // Reset modal feedback only when opening the dialog, not when saving updates file_path.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isExportOpen]);

  if (!isExportOpen || !document) {
    return null;
  }

  const isPngSource = document.source_format === "Png";
  const isSavingPng = outputFormat === "png";

  const saveToPath = async (targetPath: string) => {
    setSaveError(null);
    setStats(null);

    try {
      setIsSaving(true);
      if (isSavingPng) {
        setProgress({
          current_frame: 1,
          total_frames: 1,
          phase: "writing",
        });
        const result = await savePng(targetPath);
        markSaved(result.path);
        setStats(result);
        return;
      }

      setProgress({
        current_frame: 0,
        total_frames: document.frames.length,
        phase: "encoding",
      });

      const result = await saveWebp(
        targetPath,
        {
          lossless,
          quality,
          method,
          allow_mixed: allowMixed,
          loop_count: Math.max(0, Math.min(65535, Math.round(loopCount))),
          exact,
        },
        (p) => setProgress(p)
      );

      if (!isPngSource) {
        markSaved(result.path);
      }
      setStats(result);
    } catch (err) {
      setSaveError(err instanceof Error ? err.message : String(err));
    } finally {
      setIsSaving(false);
    }
  };

  const handleSaveDirect = async () => {
    if (!document.file_path) {
      await handleSaveAs();
      return;
    }
    await saveToPath(document.file_path);
  };

  const handleSaveAs = async () => {
    setSaveError(null);
    try {
      const baseName = document.file_name.replace(/\.(webp|png)$/i, "");
      const targetPath = isSavingPng
        ? await save({
            defaultPath: `${baseName}_edited.png`,
            filters: [{ name: "PNG Image", extensions: ["png"] }],
          })
        : await save({
            defaultPath: isPngSource
              ? `${baseName}.webp`
              : `${baseName}_edited.webp`,
            filters: [{ name: "WebP Image", extensions: ["webp"] }],
          });
      if (!targetPath) return;
      await saveToPath(targetPath);
    } catch (err) {
      setSaveError(err instanceof Error ? err.message : String(err));
    }
  };

  const progressPct =
    progress && progress.total_frames > 0
      ? Math.round((progress.current_frame / progress.total_frames) * 100)
      : 0;

  const sizeDiffPct =
    stats && stats.original_bytes && stats.original_bytes > 0
      ? (((stats.output_bytes - stats.original_bytes) / stats.original_bytes) * 100).toFixed(1)
      : null;

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Export Animated WebP"
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4 backdrop-blur-xs"
    >
      <div className="w-full max-w-md rounded-xl border border-zinc-800 bg-zinc-900 shadow-2xl">
        <div className="flex items-center justify-between border-b border-zinc-800 px-4 py-3">
          <h2 className="text-sm font-semibold text-zinc-100">
            {isSavingPng
              ? "Save PNG Image"
              : isPngSource
                ? "Save As WebP"
                : "Save Animated WebP"}
          </h2>
          <button
            type="button"
            aria-label="Close export modal"
            disabled={isSaving}
            onClick={() => setExportOpen(false)}
            className="rounded p-1 text-zinc-400 hover:bg-zinc-800 hover:text-zinc-200 disabled:opacity-40"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="space-y-4 p-4 text-xs">
          {isPngSource && (
            <div>
              <span className="mb-1.5 block text-zinc-400">Output Format</span>
              <div
                role="group"
                aria-label="Output format"
                className="grid grid-cols-2 gap-1.5 rounded-lg border border-zinc-800 bg-zinc-950 p-1"
              >
                <button
                  type="button"
                  aria-pressed={isSavingPng}
                  disabled={isSaving}
                  onClick={() => {
                    setOutputFormat("png");
                    setStats(null);
                    setSaveError(null);
                  }}
                  className={`rounded-md py-1.5 font-medium transition ${
                    isSavingPng
                      ? "bg-sky-600 text-white"
                      : "text-zinc-400 hover:text-zinc-200"
                  }`}
                >
                  PNG
                </button>
                <button
                  type="button"
                  aria-pressed={!isSavingPng}
                  disabled={isSaving}
                  onClick={() => {
                    setOutputFormat("webp");
                    setStats(null);
                    setSaveError(null);
                  }}
                  className={`rounded-md py-1.5 font-medium transition ${
                    !isSavingPng
                      ? "bg-sky-600 text-white"
                      : "text-zinc-400 hover:text-zinc-200"
                  }`}
                >
                  WebP
                </button>
              </div>
            </div>
          )}

          {isSavingPng ? (
            <div className="space-y-2 rounded-lg border border-zinc-800 bg-zinc-950 p-3 text-zinc-300">
              <div className="flex items-center justify-between">
                <span className="text-zinc-400">Dimensions</span>
                <span className="font-mono">
                  {document.canvas_width} × {document.canvas_height}
                </span>
              </div>
              <div className="flex items-center justify-between">
                <span className="text-zinc-400">Color Format</span>
                <span className="font-mono">RGBA8 (Straight Alpha)</span>
              </div>
              {document.file_path && (
                <div className="truncate text-[11px] text-zinc-500">
                  Target: {document.file_path}
                </div>
              )}
            </div>
          ) : (
            <>
              {/* Compression Mode */}
              <div>
                <span className="mb-1.5 block text-zinc-400">
                  Compression Mode
                </span>
                <div className="grid grid-cols-2 gap-1.5 rounded-lg border border-zinc-800 bg-zinc-950 p-1">
                  <button
                    type="button"
                    aria-pressed={lossless}
                    onClick={() => setLossless(true)}
                    className={`rounded-md py-1.5 font-medium transition ${
                      lossless
                        ? "bg-sky-600 text-white"
                        : "text-zinc-400 hover:text-zinc-200"
                    }`}
                  >
                    Lossless
                  </button>
                  <button
                    type="button"
                    aria-pressed={!lossless}
                    onClick={() => setLossless(false)}
                    className={`rounded-md py-1.5 font-medium transition ${
                      !lossless
                        ? "bg-sky-600 text-white"
                        : "text-zinc-400 hover:text-zinc-200"
                    }`}
                  >
                    Lossy
                  </button>
                </div>
              </div>

              {/* Quality */}
              <div>
                <div className="mb-1 flex items-center justify-between">
                  <label htmlFor="export-quality" className="text-zinc-400">
                    {lossless ? "Effort / Quality" : "Quality"}
                  </label>
                  <span className="font-mono text-zinc-200">{quality}</span>
                </div>
                <input
                  id="export-quality"
                  type="range"
                  min={0}
                  max={100}
                  value={quality}
                  onChange={(e) => setQuality(Number(e.target.value))}
                  className="w-full accent-sky-500"
                />
              </div>

              {/* Method */}
              <div>
                <div className="mb-1 flex items-center justify-between">
                  <label htmlFor="export-method" className="text-zinc-400">
                    Compression Method (0=Fast, 6=Best)
                  </label>
                  <span className="font-mono text-zinc-200">{method}</span>
                </div>
                <input
                  id="export-method"
                  type="range"
                  min={0}
                  max={6}
                  value={method}
                  onChange={(e) => setMethod(Number(e.target.value))}
                  className="w-full accent-sky-500"
                />
              </div>

              {/* Loop Count */}
              {!isPngSource && (
                <div className="flex items-center justify-between">
                  <label htmlFor="export-loop-count" className="text-zinc-400">
                    Loop Count (0 = Infinite)
                  </label>
                  <input
                    id="export-loop-count"
                    type="number"
                    min={0}
                    max={65535}
                    value={loopCount}
                    onChange={(e) => setLoopCount(Number(e.target.value))}
                    className="w-24 rounded border border-zinc-700 bg-zinc-950 px-2 py-1 text-right font-mono text-zinc-200 outline-none focus:border-sky-500"
                  />
                </div>
              )}

              {/* Flags */}
              <div className="space-y-2 border-t border-zinc-800 pt-3">
                {!isPngSource && (
                  <label className="flex cursor-pointer items-center justify-between">
                    <span className="text-zinc-300">
                      Allow Mixed (per-frame Lossy/Lossless)
                    </span>
                    <input
                      type="checkbox"
                      checked={allowMixed}
                      onChange={(e) => setAllowMixed(e.target.checked)}
                      className="accent-sky-500"
                    />
                  </label>
                )}

                <label className="flex cursor-pointer items-center justify-between">
                  <span className="text-zinc-300">
                    Preserve Exact RGB under Alpha=0
                  </span>
                  <input
                    type="checkbox"
                    checked={exact}
                    onChange={(e) => setExact(e.target.checked)}
                    className="accent-sky-500"
                  />
                </label>
              </div>
            </>
          )}

          {/* Progress bar */}
          {progress && (
            <div className="space-y-1.5 rounded-lg border border-zinc-800 bg-zinc-950 p-3">
              <div className="flex items-center justify-between text-[11px]">
                <span className="capitalize text-zinc-300">
                  {progress.phase}...
                </span>
                <span className="font-mono text-zinc-400">
                  {progress.current_frame} / {progress.total_frames} ({progressPct}%)
                </span>
              </div>
              <div className="h-2 overflow-hidden rounded-full bg-zinc-800">
                <div
                  className="h-full bg-sky-500 transition-all"
                  style={{ width: `${progressPct}%` }}
                />
              </div>
            </div>
          )}

          {/* Save Stats */}
          {stats && (
            <div className="space-y-1 rounded-lg border border-emerald-800/60 bg-emerald-950/40 p-3 text-emerald-200">
              <div className="flex items-center gap-1.5 font-medium">
                <CheckCircle2 className="h-4 w-4 text-emerald-400" />
                Saved {stats.frame_count} frames in {stats.elapsed_ms} ms
              </div>
              <div className="flex items-center justify-between font-mono text-[11px] text-emerald-300/90">
                <span>Output: {formatBytes(stats.output_bytes)}</span>
                {stats.original_bytes !== null && (
                  <span>
                    Original: {formatBytes(stats.original_bytes)}
                    {sizeDiffPct !== null ? ` (${Number(sizeDiffPct) > 0 ? "+" : ""}${sizeDiffPct}%)` : ""}
                  </span>
                )}
              </div>
            </div>
          )}

          {saveError && (
            <div className="rounded-lg border border-red-800/60 bg-red-950/60 p-2.5 text-red-200">
              {saveError}
            </div>
          )}
        </div>

        <div className="flex items-center justify-end gap-2 border-t border-zinc-800 px-4 py-3">
          <button
            type="button"
            disabled={isSaving}
            onClick={() => setExportOpen(false)}
            className="rounded-md border border-zinc-700 bg-zinc-950 px-3 py-1.5 text-xs text-zinc-300 hover:bg-zinc-800 disabled:opacity-40"
          >
            Close
          </button>
          {document.file_path && (!isPngSource || isSavingPng) && (
            <button
              type="button"
              disabled={isSaving}
              onClick={() => void handleSaveDirect()}
              title={`Overwrite ${document.file_path}`}
              className="inline-flex items-center gap-1.5 rounded-md border border-emerald-700/70 bg-emerald-950/60 px-3 py-1.5 text-xs font-medium text-emerald-200 transition hover:bg-emerald-900/60 disabled:opacity-50"
            >
              <Save className="h-3.5 w-3.5" />
              {isSaving ? "Saving..." : "Save"}
            </button>
          )}
          <button
            type="button"
            disabled={isSaving}
            onClick={() => void handleSaveAs()}
            className="inline-flex items-center gap-1.5 rounded-md bg-emerald-600 px-3.5 py-1.5 text-xs font-medium text-white transition hover:bg-emerald-500 disabled:opacity-50"
          >
            <Save className="h-3.5 w-3.5" />
            {isSaving
              ? "Encoding..."
              : isPngSource && !isSavingPng
                ? "Save As WebP..."
                : "Save As..."}
          </button>
        </div>
      </div>
    </div>
  );
}
