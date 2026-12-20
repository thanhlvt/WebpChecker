import { useEffect } from "react";
import { ExportModal } from "./components/ExportModal";
import { Inspector } from "./components/Inspector";
import { Timeline } from "./components/Timeline";
import { Toolbar } from "./components/Toolbar";
import { Viewport } from "./components/Viewport";
import { usePlaybackEngine } from "./engine/player";
import { useEditorStore, VIEW_MODE_LABELS } from "./store/useEditorStore";

function toHex2(n: number): string {
  return n.toString(16).padStart(2, "0").toUpperCase();
}

export function App() {
  usePlaybackEngine();

  const document = useEditorStore((s) => s.document);
  const selectedFrameIndex = useEditorStore((s) => s.selectedFrameIndex);
  const viewMode = useEditorStore((s) => s.viewMode);
  const hoveredPixel = useEditorStore((s) => s.hoveredPixel);
  const isDirty = useEditorStore((s) => s.isDirty);
  const error = useEditorStore((s) => s.error);
  const clearError = useEditorStore((s) => s.clearError);

  // Global playback & frame-stepping keyboard shortcuts
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === "INPUT" ||
          target.tagName === "TEXTAREA" ||
          target.tagName === "SELECT" ||
          target.isContentEditable)
      ) {
        return;
      }

      const state = useEditorStore.getState();
      if (!state.document) return;

      const mod = e.ctrlKey || e.metaKey;
      if (mod && e.key.toLowerCase() === "s") {
        e.preventDefault();
        state.setExportOpen(true);
        return;
      }
      if (mod && e.key.toLowerCase() === "z") {
        e.preventDefault();
        if (e.shiftKey) {
          if (state.document.can_redo) void state.redoAction();
        } else {
          if (state.document.can_undo) void state.undoAction();
        }
        return;
      }
      if (mod && e.key.toLowerCase() === "y") {
        e.preventDefault();
        if (state.document.can_redo) void state.redoAction();
        return;
      }
      if (e.key === "Delete" && state.document.source_format !== "Png" && state.document.frames.length > 1) {
        const active = state.document.frames[state.selectedFrameIndex];
        if (active) {
          e.preventDefault();
          void state.deleteFrameAction(active.id);
        }
        return;
      }

      if (e.code === "Space") {
        e.preventDefault();
        if (state.document.source_format !== "Png") {
          state.togglePlay();
        }
      } else if (e.key === "ArrowLeft") {
        e.preventDefault();
        if (state.document.source_format !== "Png") {
          state.stepFrame(-1);
        }
      } else if (e.key === "ArrowRight") {
        e.preventDefault();
        if (state.document.source_format !== "Png") {
          state.stepFrame(1);
        }
      } else if (!mod && e.key.toLowerCase() === "v") {
        state.setActiveTool("pan");
      } else if (!mod && e.key.toLowerCase() === "w") {
        state.setActiveTool("magic-erase");
      } else if (!mod && e.key.toLowerCase() === "e") {
        state.setActiveTool("brush-erase");
      } else if (!mod && e.key === "[") {
        if (state.activeTool === "brush-erase") {
          state.setEraserSize(Math.max(1, state.eraserSize - 4));
        } else if (state.activeTool === "magic-erase") {
          state.setMagicTolerance(Math.max(0, state.magicTolerance - 5));
        }
      } else if (!mod && e.key === "]") {
        if (state.activeTool === "brush-erase") {
          state.setEraserSize(Math.min(200, state.eraserSize + 4));
        } else if (state.activeTool === "magic-erase") {
          state.setMagicTolerance(Math.min(255, state.magicTolerance + 5));
        }
      }
    };

    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  return (
    <div className="flex h-screen w-screen flex-col bg-zinc-950 text-zinc-100">
      <Toolbar />

      {error && (
        <div className="flex items-center justify-between border-b border-red-800/60 bg-red-950/70 px-4 py-1.5 text-xs text-red-200">
          <span>{error}</span>
          <button
            type="button"
            onClick={clearError}
            className="rounded px-2 py-0.5 text-red-300 hover:bg-red-900/60"
          >
            Dismiss
          </button>
        </div>
      )}

      <div className="flex min-h-0 flex-1">
        <div className="flex min-w-0 flex-1 flex-col">
          <Viewport />
          <Timeline />
        </div>
        <Inspector />
      </div>

      <ExportModal />

      <footer className="flex h-7 shrink-0 items-center justify-between border-t border-zinc-800 bg-zinc-900/90 px-3 text-[11px] text-zinc-400">
        <div className="flex items-center gap-3 truncate">
          <span className="font-medium text-zinc-200">
            {document
              ? `${document.file_name}${isDirty ? " *" : ""}`
              : "No file loaded"}
          </span>
          {document && (
            <>
              <span className="text-zinc-600">•</span>
              <span className="font-mono">
                {document.source_format === "Png"
                  ? "PNG Image"
                  : `Frame ${selectedFrameIndex + 1} / ${document.frames.length}`}
              </span>
              <span className="text-zinc-600">•</span>
              <span>{VIEW_MODE_LABELS[viewMode]}</span>
            </>
          )}
        </div>

        <div className="flex items-center gap-2 font-mono">
          {hoveredPixel ? (
            <>
              <span
                className="inline-block h-3.5 w-3.5 rounded-sm border border-zinc-600"
                style={{
                  backgroundColor: `rgba(${hoveredPixel.r}, ${hoveredPixel.g}, ${hoveredPixel.b}, ${hoveredPixel.a / 255})`,
                }}
              />
              <span>
                ({hoveredPixel.x}, {hoveredPixel.y})
              </span>
              <span className="text-zinc-200">
                RGBA({hoveredPixel.r}, {hoveredPixel.g}, {hoveredPixel.b},{" "}
                {hoveredPixel.a})
              </span>
              <span className="text-zinc-500">
                #{toHex2(hoveredPixel.r)}
                {toHex2(hoveredPixel.g)}
                {toHex2(hoveredPixel.b)}
                {toHex2(hoveredPixel.a)}
              </span>
            </>
          ) : (
            <span className="text-zinc-500">Hover image to inspect RGBA</span>
          )}
        </div>
      </footer>
    </div>
  );
}

export default App;
