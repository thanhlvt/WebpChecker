import { ChevronLeft, ChevronRight, Info } from "lucide-react";
import { useEditorStore } from "../store/useEditorStore";

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function formatBgColor(bgColor: number | null): string {
  if (bgColor === null) return "N/A";
  const hex = (bgColor >>> 0).toString(16).padStart(8, "0").toUpperCase();
  return `0x${hex}`;
}

export function Inspector() {
  const document = useEditorStore((s) => s.document);
  const selectedFrameIndex = useEditorStore((s) => s.selectedFrameIndex);
  const selectFrame = useEditorStore((s) => s.selectFrame);

  if (!document) {
    return (
      <aside className="flex w-80 shrink-0 flex-col border-l border-zinc-800 bg-zinc-900/70 p-4 text-xs text-zinc-500">
        <div className="flex items-center gap-2 font-medium text-zinc-300">
          <Info className="h-4 w-4 text-sky-400" />
          RIFF &amp; Frame Inspector
        </div>
        <p className="mt-3 leading-relaxed">
          Open a WebP or PNG file to inspect image properties, RIFF chunks, VP8X
          feature flags, and per-frame attributes.
        </p>
      </aside>
    );
  }

  const { riff_metadata: riff, frames } = document;
  const frame = frames[selectedFrameIndex];

  if (document.source_format === "Png") {
    return (
      <aside className="flex w-80 shrink-0 flex-col overflow-y-auto border-l border-zinc-800 bg-zinc-900/70 text-xs">
        <div className="border-b border-zinc-800 p-3.5">
          <h2 className="mb-2.5 text-[11px] font-semibold tracking-wider text-zinc-400 uppercase">
            PNG Image
          </h2>
          <dl className="grid grid-cols-2 gap-y-1.5 text-zinc-300">
            <dt className="text-zinc-500">Canvas</dt>
            <dd className="text-right font-mono">
              {document.canvas_width} × {document.canvas_height}
            </dd>

            <dt className="text-zinc-500">File Size</dt>
            <dd className="text-right font-mono">
              {formatBytes(riff.file_size)}
            </dd>

            <dt className="text-zinc-500">Format</dt>
            <dd className="text-right">PNG (RGBA8)</dd>

            <dt className="text-zinc-500">Alpha Channel</dt>
            <dd className="text-right font-mono">
              {riff.vp8x_flags.alpha ? "Yes" : "No"}
            </dd>
          </dl>
        </div>

        {frame && (
          <div className="p-3.5">
            <h2 className="mb-2.5 text-[11px] font-semibold tracking-wider text-zinc-400 uppercase">
              Image Frame #1
            </h2>
            <dl className="grid grid-cols-2 gap-y-1.5 text-zinc-300">
              <dt className="text-zinc-500">Compression</dt>
              <dd className="text-right font-mono">{frame.compression}</dd>

              <dt className="text-zinc-500">Payload</dt>
              <dd className="text-right font-mono">
                {formatBytes(frame.payload_bytes)}
              </dd>
            </dl>
          </div>
        )}
      </aside>
    );
  }

  const vp8xBadges = [
    { label: "Animation", active: riff.vp8x_flags.animation },
    { label: "Alpha", active: riff.vp8x_flags.alpha },
    { label: "ICC", active: riff.vp8x_flags.icc },
    { label: "EXIF", active: riff.vp8x_flags.exif },
    { label: "XMP", active: riff.vp8x_flags.xmp },
  ];

  return (
    <aside className="flex w-80 shrink-0 flex-col overflow-y-auto border-l border-zinc-800 bg-zinc-900/70 text-xs">
      <div className="border-b border-zinc-800 p-3.5">
        <h2 className="mb-2.5 text-[11px] font-semibold tracking-wider text-zinc-400 uppercase">
          RIFF Container
        </h2>
        <dl className="grid grid-cols-2 gap-y-1.5 text-zinc-300">
          <dt className="text-zinc-500">Canvas</dt>
          <dd className="text-right font-mono">
            {document.canvas_width} × {document.canvas_height}
          </dd>

          <dt className="text-zinc-500">File Size</dt>
          <dd className="text-right font-mono">
            {formatBytes(riff.file_size)}
          </dd>

          <dt className="text-zinc-500">Type</dt>
          <dd className="text-right">
            {riff.is_animated ? "Animated WebP" : "Static WebP"}
          </dd>

          <dt className="text-zinc-500">Frames</dt>
          <dd className="text-right font-mono">{frames.length}</dd>

          <dt className="text-zinc-500">Loop Count</dt>
          <dd className="text-right font-mono">
            {document.loop_count === 0 ? "0 (Infinite)" : document.loop_count}
          </dd>

          <dt className="text-zinc-500">ANIM BgColor</dt>
          <dd className="text-right font-mono">
            {formatBgColor(riff.bg_color)}
          </dd>
        </dl>

        <div className="mt-3">
          <div className="mb-1.5 text-[11px] text-zinc-500">VP8X Flags</div>
          <div className="flex flex-wrap gap-1">
            {vp8xBadges.map((b) => (
              <span
                key={b.label}
                className={`rounded px-1.5 py-0.5 text-[10px] font-medium ${
                  b.active
                    ? "bg-sky-500/20 text-sky-300 ring-1 ring-sky-500/40"
                    : "bg-zinc-800/70 text-zinc-500"
                }`}
              >
                {b.label}
              </span>
            ))}
          </div>
        </div>
      </div>

      {frame && (
        <div className="border-b border-zinc-800 p-3.5">
          <div className="mb-2.5 flex items-center justify-between">
            <h2 className="text-[11px] font-semibold tracking-wider text-zinc-400 uppercase">
              Frame #{frame.index + 1} (ANMF)
            </h2>
            <div className="flex items-center gap-1">
              <button
                type="button"
                aria-label="Previous frame"
                disabled={selectedFrameIndex <= 0}
                onClick={() => selectFrame(selectedFrameIndex - 1)}
                className="rounded border border-zinc-700 bg-zinc-800 p-0.5 text-zinc-300 hover:bg-zinc-700 disabled:opacity-35"
              >
                <ChevronLeft className="h-3.5 w-3.5" />
              </button>
              <button
                type="button"
                aria-label="Next frame"
                disabled={selectedFrameIndex >= frames.length - 1}
                onClick={() => selectFrame(selectedFrameIndex + 1)}
                className="rounded border border-zinc-700 bg-zinc-800 p-0.5 text-zinc-300 hover:bg-zinc-700 disabled:opacity-35"
              >
                <ChevronRight className="h-3.5 w-3.5" />
              </button>
            </div>
          </div>

          <dl className="grid grid-cols-2 gap-y-1.5 text-zinc-300">
            <dt className="text-zinc-500">Duration</dt>
            <dd className="text-right font-mono">{frame.duration_ms} ms</dd>

            <dt className="text-zinc-500">Patch Offset</dt>
            <dd className="text-right font-mono">
              ({frame.patch_x}, {frame.patch_y})
            </dd>

            <dt className="text-zinc-500">Patch Size</dt>
            <dd className="text-right font-mono">
              {frame.patch_width} × {frame.patch_height}
            </dd>

            <dt className="text-zinc-500">Blend</dt>
            <dd className="text-right font-mono">
              {frame.blend ?? "N/A"}
            </dd>

            <dt className="text-zinc-500">Dispose</dt>
            <dd className="text-right font-mono">
              {frame.dispose ?? "N/A"}
            </dd>

            <dt className="text-zinc-500">Compression</dt>
            <dd className="text-right font-mono">{frame.compression}</dd>

            <dt className="text-zinc-500">ALPH Chunk</dt>
            <dd className="text-right font-mono">
              {frame.has_alpha_chunk ? "Yes" : "No"}
            </dd>

            <dt className="text-zinc-500">Payload</dt>
            <dd className="text-right font-mono">
              {formatBytes(frame.payload_bytes)}
            </dd>
          </dl>
        </div>
      )}

      <div className="p-3.5">
        <h2 className="mb-2 text-[11px] font-semibold tracking-wider text-zinc-400 uppercase">
          RIFF Chunks ({riff.chunks.length})
        </h2>
        <div className="max-h-48 space-y-1 overflow-y-auto pr-1 font-mono text-[11px]">
          {riff.chunks.map((chunk, i) => (
            <div
              key={`${chunk.fourcc}-${chunk.offset}-${i}`}
              className="flex items-center justify-between rounded bg-zinc-950/60 px-2 py-1 text-zinc-400"
            >
              <span className="text-zinc-200">{chunk.fourcc}</span>
              <span>{formatBytes(chunk.size)}</span>
            </div>
          ))}
        </div>
      </div>
    </aside>
  );
}
