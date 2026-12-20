import { useEffect, useRef, useState } from "react";
import { open, save } from "@tauri-apps/plugin-dialog";
import {
  DndContext,
  PointerSensor,
  closestCenter,
  useSensor,
  useSensors,
  type DragEndEvent,
} from "@dnd-kit/core";
import {
  SortableContext,
  horizontalListSortingStrategy,
  useSortable,
} from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import {
  Copy,
  Download,
  Film,
  ImagePlus,
  RefreshCw,
  Trash2,
} from "lucide-react";
import { getThumbnail } from "../bridge/ipc";
import { useEditorStore } from "../store/useEditorStore";
import type { FrameMeta } from "../types/webp";

interface ContextMenuState {
  frameId: number;
  frameIndex: number;
  x: number;
  y: number;
}

interface SortableFrameCardProps {
  frame: FrameMeta;
  index: number;
  active: boolean;
  isPng: boolean;
  thumbUrl?: string;
  setItemRef: (el: HTMLDivElement | null) => void;
  onSelect: () => void;
  onContextMenu: (e: React.MouseEvent) => void;
  onCommitDuration: (durationMs: number) => void;
}

function SortableFrameCard({
  frame,
  index,
  active,
  isPng,
  thumbUrl,
  setItemRef,
  onSelect,
  onContextMenu,
  onCommitDuration,
}: SortableFrameCardProps) {
  const {
    attributes,
    listeners,
    setNodeRef,
    transform,
    transition,
    isDragging,
  } = useSortable({ id: frame.id, disabled: isPng });

  const [draftDuration, setDraftDuration] = useState(String(frame.duration_ms));

  useEffect(() => {
    setDraftDuration(String(frame.duration_ms));
  }, [frame.duration_ms]);

  const commit = () => {
    const parsed = Number.parseInt(draftDuration, 10);
    if (!Number.isNaN(parsed) && parsed >= 0 && parsed !== frame.duration_ms) {
      onCommitDuration(parsed);
    } else {
      setDraftDuration(String(frame.duration_ms));
    }
  };

  const style: React.CSSProperties = {
    transform: CSS.Transform.toString(transform),
    transition,
    opacity: isDragging ? 0.6 : 1,
  };

  return (
    <div
      ref={(el) => {
        setNodeRef(el);
        setItemRef(el);
      }}
      style={style}
      {...attributes}
      {...listeners}
      onContextMenu={onContextMenu}
      className={`group flex w-24 shrink-0 flex-col overflow-hidden rounded-md border p-1 transition ${
        active
          ? "border-sky-400 bg-sky-500/15 ring-1 ring-sky-400/50"
          : "border-zinc-800 bg-zinc-950/70 hover:border-zinc-600"
      }`}
    >
      <button
        type="button"
        aria-label={`Frame ${index + 1}`}
        aria-current={active ? "true" : undefined}
        onClick={onSelect}
        className="relative flex h-14 w-full cursor-grab items-center justify-center overflow-hidden rounded-sm bg-zinc-900 active:cursor-grabbing"
        style={{
          backgroundImage:
            "linear-gradient(45deg, #27272a 25%, transparent 25%), linear-gradient(-45deg, #27272a 25%, transparent 25%), linear-gradient(45deg, transparent 75%, #27272a 75%), linear-gradient(-45deg, transparent 75%, #27272a 75%)",
          backgroundSize: "10px 10px",
          backgroundPosition: "0 0, 0 5px, 5px -5px, -5px 0",
        }}
      >
        {thumbUrl ? (
          <img
            src={thumbUrl}
            alt={`Frame ${index + 1} thumbnail`}
            className="max-h-full max-w-full object-contain"
            draggable={false}
          />
        ) : (
          <span className="font-mono text-[10px] text-zinc-500">
            #{index + 1}
          </span>
        )}
      </button>

      <div className="mt-1 flex w-full items-center justify-between gap-1 px-0.5 font-mono text-[10px]">
        <span className={active ? "text-sky-300" : "text-zinc-400"}>
          #{index + 1}
        </span>
        {isPng ? (
          <span className="text-zinc-500">PNG</span>
        ) : (
          <div
            className="flex items-center"
            onPointerDown={(e) => e.stopPropagation()}
          >
            <input
              type="number"
              min={0}
              step={10}
              aria-label={`Frame ${index + 1} duration`}
              value={draftDuration}
              onChange={(e) => setDraftDuration(e.target.value)}
              onBlur={commit}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  commit();
                  (e.currentTarget as HTMLInputElement).blur();
                }
              }}
              className="w-11 rounded border border-transparent bg-zinc-900 px-1 py-0.5 text-right text-[10px] text-zinc-300 outline-none focus:border-sky-500"
            />
            <span className="ml-0.5 text-zinc-500">ms</span>
          </div>
        )}
      </div>
    </div>
  );
}

export function Timeline() {
  const document = useEditorStore((s) => s.document);
  const selectedFrameIndex = useEditorStore((s) => s.selectedFrameIndex);
  const thumbRevision = useEditorStore((s) => s.thumbRevision);
  const defaultFitMode = useEditorStore((s) => s.defaultFitMode);

  const selectFrame = useEditorStore((s) => s.selectFrame);
  const setPlaying = useEditorStore((s) => s.setPlaying);
  const exportFrameAction = useEditorStore((s) => s.exportFrameAction);
  const replaceFrameAction = useEditorStore((s) => s.replaceFrameAction);
  const insertFramesAction = useEditorStore((s) => s.insertFramesAction);
  const reorderFramesAction = useEditorStore((s) => s.reorderFramesAction);
  const deleteFrameAction = useEditorStore((s) => s.deleteFrameAction);
  const duplicateFrameAction = useEditorStore((s) => s.duplicateFrameAction);
  const setFrameDurationAction = useEditorStore(
    (s) => s.setFrameDurationAction
  );

  const [thumbUrls, setThumbUrls] = useState<Record<number, string>>({});
  const [contextMenu, setContextMenu] = useState<ContextMenuState | null>(null);
  const urlsRef = useRef<Record<number, string>>({});
  const itemRefs = useRef<Record<number, HTMLDivElement | null>>({});

  const sensors = useSensors(
    useSensor(PointerSensor, {
      activationConstraint: { distance: 6 },
    })
  );

  // Close context menu on window click or escape
  useEffect(() => {
    if (!contextMenu) return;
    const close = () => setContextMenu(null);
    window.addEventListener("click", close);
    return () => window.removeEventListener("click", close);
  }, [contextMenu]);

  // Reload thumbnails when document or thumbRevision changes
  useEffect(() => {
    Object.values(urlsRef.current).forEach((url) => URL.revokeObjectURL(url));
    urlsRef.current = {};
    setThumbUrls({});

    if (!document || document.frames.length === 0) {
      return;
    }

    let cancelled = false;
    const frames = document.frames;

    const loadAll = async () => {
      for (const frame of frames) {
        if (cancelled) break;
        try {
          const pngBytes = await getThumbnail(frame.id, 96);
          if (cancelled) break;
          const copy = new Uint8Array(pngBytes.byteLength);
          copy.set(pngBytes);
          const blob = new Blob([copy.buffer], { type: "image/png" });
          const url = URL.createObjectURL(blob);
          urlsRef.current[frame.id] = url;
          setThumbUrls((prev) => ({ ...prev, [frame.id]: url }));
        } catch {
          // Ignore individual thumbnail failure
        }
      }
    };

    void loadAll();

    return () => {
      cancelled = true;
      Object.values(urlsRef.current).forEach((url) => URL.revokeObjectURL(url));
      urlsRef.current = {};
    };
  }, [document?.file_path, thumbRevision]);

  // Keep selected frame scrolled into view
  useEffect(() => {
    const frame = document?.frames[selectedFrameIndex];
    if (!frame) return;
    const el = itemRefs.current[frame.id];
    if (el && typeof el.scrollIntoView === "function") {
      el.scrollIntoView({
        behavior: "auto",
        block: "nearest",
        inline: "nearest",
      });
    }
  }, [document, selectedFrameIndex]);

  const handleExportPng = async (frameId: number, frameIdx: number) => {
    const path = await save({
      defaultPath: `frame_${frameIdx + 1}.png`,
      filters: [{ name: "PNG Image", extensions: ["png"] }],
    });
    if (path) {
      await exportFrameAction(frameId, path);
    }
  };

  const handleReplaceImage = async (frameId: number) => {
    const selected = await open({
      multiple: false,
      filters: [
        {
          name: "Images",
          extensions: ["png", "jpg", "jpeg", "bmp", "webp"],
        },
      ],
    });
    if (typeof selected === "string" && selected.length > 0) {
      await replaceFrameAction(frameId, selected, defaultFitMode);
    }
  };

  const handleInsertAt = async (insertIndex: number, baseDuration: number) => {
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
      await insertFramesAction(
        insertIndex,
        paths,
        baseDuration || 100,
        defaultFitMode
      );
    }
  };

  const handleDragEnd = (event: DragEndEvent) => {
    if (!document) return;
    const { active, over } = event;
    if (!over || active.id === over.id) return;
    const fromIndex = document.frames.findIndex((f) => f.id === active.id);
    const toIndex = document.frames.findIndex((f) => f.id === over.id);
    if (fromIndex !== -1 && toIndex !== -1) {
      void reorderFramesAction(fromIndex, toIndex);
    }
  };

  if (!document) {
    return (
      <section className="flex h-36 shrink-0 items-center justify-center border-t border-zinc-800 bg-zinc-900/60 text-xs text-zinc-500">
        <div className="flex items-center gap-2">
          <Film className="h-4 w-4 text-zinc-600" />
          <span>
            Timeline filmstrip will appear here once a WebP or PNG is opened
          </span>
        </div>
      </section>
    );
  }

  const isPng = document.source_format === "Png";
  const frames = document.frames;
  const activeFrame = frames[selectedFrameIndex];
  const totalDurationMs = frames.reduce((sum, f) => sum + f.duration_ms, 0);

  return (
    <section
      aria-label="Timeline filmstrip"
      className="relative flex h-44 shrink-0 flex-col border-t border-zinc-800 bg-zinc-900/80"
    >
      <div className="flex h-8 shrink-0 items-center justify-between gap-2 border-b border-zinc-800/80 px-3 text-[11px] text-zinc-400">
        <div className="flex items-center gap-3">
          <span className="font-medium text-zinc-300">
            {isPng ? "PNG Image (Single Frame)" : `Timeline (${frames.length} frames)`}
          </span>
          {!isPng && (
            <span className="font-mono text-zinc-500">
              Total: {totalDurationMs} ms
            </span>
          )}
          {document.is_materialized && (
            <span className="rounded bg-amber-500/15 px-1.5 py-0.5 text-[10px] font-medium text-amber-300">
              Edited
            </span>
          )}
        </div>

        {/* Quick Frame Actions for selected frame */}
        {activeFrame && (
          <div className="flex items-center gap-1">
            <button
              type="button"
              title="Export selected frame as Straight-Alpha PNG"
              onClick={() => void handleExportPng(activeFrame.id, selectedFrameIndex)}
              className="inline-flex items-center gap-1 rounded border border-zinc-800 bg-zinc-950 px-2 py-0.5 text-[11px] text-zinc-300 hover:bg-zinc-800"
            >
              <Download className="h-3 w-3" />
              Export PNG
            </button>
            <button
              type="button"
              title="Replace selected frame with an external image"
              onClick={() => void handleReplaceImage(activeFrame.id)}
              className="inline-flex items-center gap-1 rounded border border-zinc-800 bg-zinc-950 px-2 py-0.5 text-[11px] text-zinc-300 hover:bg-zinc-800"
            >
              <RefreshCw className="h-3 w-3" />
              Replace
            </button>
            <button
              type="button"
              title="Duplicate selected frame"
              disabled={isPng}
              onClick={() => void duplicateFrameAction(activeFrame.id)}
              className="inline-flex items-center gap-1 rounded border border-zinc-800 bg-zinc-950 px-2 py-0.5 text-[11px] text-zinc-300 hover:bg-zinc-800 disabled:opacity-35"
            >
              <Copy className="h-3 w-3" />
              Duplicate
            </button>
            <button
              type="button"
              title="Delete selected frame (Del)"
              disabled={isPng || frames.length <= 1}
              onClick={() => void deleteFrameAction(activeFrame.id)}
              className="inline-flex items-center gap-1 rounded border border-zinc-800 bg-zinc-950 px-2 py-0.5 text-[11px] text-red-300 hover:bg-red-950/60 disabled:opacity-35"
            >
              <Trash2 className="h-3 w-3" />
              Delete
            </button>

            {frames.length > 1 && (
              <div className="ml-2 flex items-center gap-1.5 border-l border-zinc-800 pl-2">
                <span className="font-mono text-zinc-500">Scrub</span>
                <input
                  type="range"
                  aria-label="Timeline scrubber"
                  min={0}
                  max={frames.length - 1}
                  value={selectedFrameIndex}
                  onChange={(e) => {
                    setPlaying(false);
                    selectFrame(Number(e.target.value));
                  }}
                  className="h-1.5 w-36 cursor-pointer accent-sky-500"
                />
              </div>
            )}
          </div>
        )}
      </div>

      <DndContext
        sensors={sensors}
        collisionDetection={closestCenter}
        onDragEnd={handleDragEnd}
      >
        <SortableContext
          items={frames.map((f) => f.id)}
          strategy={horizontalListSortingStrategy}
        >
          <div className="flex flex-1 items-center gap-2 overflow-x-auto px-3 py-2">
            {frames.map((frame, idx) => (
              <SortableFrameCard
                key={frame.id}
                frame={frame}
                index={idx}
                active={idx === selectedFrameIndex}
                isPng={isPng}
                thumbUrl={thumbUrls[frame.id]}
                setItemRef={(el) => {
                  itemRefs.current[frame.id] = el;
                }}
                onSelect={() => {
                  setPlaying(false);
                  selectFrame(idx);
                }}
                onContextMenu={(e) => {
                  e.preventDefault();
                  setPlaying(false);
                  selectFrame(idx);
                  setContextMenu({
                    frameId: frame.id,
                    frameIndex: idx,
                    x: e.clientX,
                    y: e.clientY,
                  });
                }}
                onCommitDuration={(ms) =>
                  void setFrameDurationAction(frame.id, ms)
                }
              />
            ))}
          </div>
        </SortableContext>
      </DndContext>

      {contextMenu && (
        <div
          role="menu"
          style={{
            position: "fixed",
            left: contextMenu.x,
            top: Math.max(8, contextMenu.y - 180),
            zIndex: 50,
          }}
          className="w-44 rounded-md border border-zinc-700 bg-zinc-900 py-1 text-xs text-zinc-200 shadow-2xl"
        >
          <button
            type="button"
            role="menuitem"
            onClick={() =>
              void handleExportPng(contextMenu.frameId, contextMenu.frameIndex)
            }
            className="flex w-full items-center gap-2 px-3 py-1.5 text-left hover:bg-zinc-800"
          >
            <Download className="h-3.5 w-3.5" />
            Export PNG
          </button>
          <button
            type="button"
            role="menuitem"
            onClick={() => void handleReplaceImage(contextMenu.frameId)}
            className="flex w-full items-center gap-2 px-3 py-1.5 text-left hover:bg-zinc-800"
          >
            <RefreshCw className="h-3.5 w-3.5" />
            Replace Image
          </button>
          <button
            type="button"
            role="menuitem"
            disabled={isPng}
            onClick={() =>
              void handleInsertAt(
                contextMenu.frameIndex,
                frames[contextMenu.frameIndex]?.duration_ms ?? 100
              )
            }
            className="flex w-full items-center gap-2 px-3 py-1.5 text-left hover:bg-zinc-800 disabled:opacity-40"
          >
            <ImagePlus className="h-3.5 w-3.5" />
            Insert Before
          </button>
          <button
            type="button"
            role="menuitem"
            disabled={isPng}
            onClick={() =>
              void handleInsertAt(
                contextMenu.frameIndex + 1,
                frames[contextMenu.frameIndex]?.duration_ms ?? 100
              )
            }
            className="flex w-full items-center gap-2 px-3 py-1.5 text-left hover:bg-zinc-800 disabled:opacity-40"
          >
            <ImagePlus className="h-3.5 w-3.5" />
            Insert After
          </button>
          <button
            type="button"
            role="menuitem"
            disabled={isPng}
            onClick={() => void duplicateFrameAction(contextMenu.frameId)}
            className="flex w-full items-center gap-2 px-3 py-1.5 text-left hover:bg-zinc-800 disabled:opacity-40"
          >
            <Copy className="h-3.5 w-3.5" />
            Duplicate
          </button>
          <div className="my-1 h-px bg-zinc-800" />
          <button
            type="button"
            role="menuitem"
            disabled={isPng || frames.length <= 1}
            onClick={() => void deleteFrameAction(contextMenu.frameId)}
            className="flex w-full items-center gap-2 px-3 py-1.5 text-left text-red-300 hover:bg-red-950/60 disabled:opacity-40"
          >
            <Trash2 className="h-3.5 w-3.5" />
            Delete
          </button>
        </div>
      )}
    </section>
  );
}
