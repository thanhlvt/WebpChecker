import { useEffect, useRef, useState } from "react";
import { getCurrentWebview } from "@tauri-apps/api/webview";
import { Upload } from "lucide-react";
import { framePrefetcher } from "../engine/prefetcher";
import {
  computeFitZoom,
  readPixelAt,
  screenToImagePixel,
  zoomAtPoint,
} from "../gl/coords";
import { WebGL2Renderer } from "../gl/renderer";
import { useEditorStore } from "../store/useEditorStore";

export function Viewport() {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const rendererRef = useRef<WebGL2Renderer | null>(null);
  const pixelBufferRef = useRef<Uint8Array | null>(null);
  const imageSizeRef = useRef<{ width: number; height: number }>({
    width: 0,
    height: 0,
  });
  const dragRef = useRef<{
    active: boolean;
    startX: number;
    startY: number;
    origPanX: number;
    origPanY: number;
  }>({
    active: false,
    startX: 0,
    startY: 0,
    origPanX: 0,
    origPanY: 0,
  });

  const [glError, setGlError] = useState<string | null>(null);
  const [isDraggingFile, setIsDraggingFile] = useState(false);

  const document = useEditorStore((s) => s.document);
  const selectedFrameIndex = useEditorStore((s) => s.selectedFrameIndex);
  const viewMode = useEditorStore((s) => s.viewMode);
  const rawPatchMode = useEditorStore((s) => s.rawPatchMode);
  const zoom = useEditorStore((s) => s.zoom);
  const panX = useEditorStore((s) => s.panX);
  const panY = useEditorStore((s) => s.panY);
  const fitNonce = useEditorStore((s) => s.fitNonce);
  const editRevision = useEditorStore((s) => s.editRevision);

  const setTransform = useEditorStore((s) => s.setTransform);
  const setHoveredPixel = useEditorStore((s) => s.setHoveredPixel);
  const openFile = useEditorStore((s) => s.openFile);

  const currentFrame =
    document && document.frames[selectedFrameIndex]
      ? document.frames[selectedFrameIndex]
      : null;

  const targetWidth = currentFrame
    ? rawPatchMode
      ? currentFrame.patch_width
      : currentFrame.width
    : 0;
  const targetHeight = currentFrame
    ? rawPatchMode
      ? currentFrame.patch_height
      : currentFrame.height
    : 0;

  // Initialize WebGL2 renderer and ResizeObserver once
  useEffect(() => {
    const canvas = canvasRef.current;
    const container = containerRef.current;
    if (!canvas || !container) return;

    let renderer: WebGL2Renderer;
    try {
      renderer = new WebGL2Renderer(canvas);
      rendererRef.current = renderer;
      setGlError(null);
    } catch (err) {
      setGlError(err instanceof Error ? err.message : String(err));
      return;
    }

    const handleResize = () => {
      const rect = container.getBoundingClientRect();
      renderer.resize(rect.width, rect.height, window.devicePixelRatio || 1);
      const s = useEditorStore.getState();
      renderer.render(s.viewMode, s.zoom, s.panX, s.panY);
    };

    handleResize();
    let observer: ResizeObserver | null = null;
    if (typeof ResizeObserver !== "undefined") {
      observer = new ResizeObserver(handleResize);
      observer.observe(container);
    }

    return () => {
      observer?.disconnect();
      renderer.dispose();
      rendererRef.current = null;
    };
  }, []);

  // Listen to Tauri native file drag-and-drop
  useEffect(() => {
    if (
      typeof window === "undefined" ||
      !("__TAURI_INTERNALS__" in window)
    ) {
      return;
    }

    let unlisten: (() => void) | undefined;
    let cancelled = false;

    getCurrentWebview()
      .onDragDropEvent((event) => {
        if (event.payload.type === "enter" || event.payload.type === "over") {
          setIsDraggingFile(true);
        } else if (event.payload.type === "leave") {
          setIsDraggingFile(false);
        } else if (event.payload.type === "drop") {
          setIsDraggingFile(false);
          const webpPath = event.payload.paths.find((p) =>
            p.toLowerCase().endsWith(".webp")
          );
          if (webpPath) {
            void openFile(webpPath);
          }
        }
      })
      .then((fn) => {
        if (cancelled) {
          fn();
        } else {
          unlisten = fn;
        }
      })
      .catch(() => {
        // Ignore outside Tauri runtime
      });

    return () => {
      cancelled = true;
      unlisten?.();
    };
  }, [openFile]);

  // Fit viewport when fitNonce changes
  useEffect(() => {
    if (!containerRef.current || targetWidth <= 0 || targetHeight <= 0) {
      return;
    }
    const rect = containerRef.current.getBoundingClientRect();
    const fitZoom = computeFitZoom(
      rect.width,
      rect.height,
      targetWidth,
      targetHeight
    );
    setTransform(fitZoom, 0, 0);
  }, [fitNonce, targetWidth, targetHeight, setTransform]);

  // Fetch frame bytes via zero-JSON binary IPC and upload texture
  useEffect(() => {
    const renderer = rendererRef.current;
    if (!currentFrame || targetWidth <= 0 || targetHeight <= 0) {
      pixelBufferRef.current = null;
      imageSizeRef.current = { width: 0, height: 0 };
      renderer?.clearTexture();
      return;
    }

    let cancelled = false;
    const frameId = currentFrame.id;

    const applyBytes = (rgba: Uint8Array) => {
      const expected = targetWidth * targetHeight * 4;
      if (rgba.byteLength !== expected) {
        useEditorStore.setState({
          error: `Frame byte length mismatch: expected ${expected}, got ${rgba.byteLength}`,
        });
        return;
      }
      pixelBufferRef.current = rgba;
      imageSizeRef.current = { width: targetWidth, height: targetHeight };

      const r = rendererRef.current;
      if (r) {
        r.uploadFrame(rgba, targetWidth, targetHeight);
        const s = useEditorStore.getState();
        r.render(s.viewMode, s.zoom, s.panX, s.panY);
      }
    };

    const cached = framePrefetcher.getCached(frameId, rawPatchMode);
    if (cached) {
      applyBytes(cached);
      return;
    }

    framePrefetcher
      .fetchFrame(frameId, rawPatchMode)
      .then((rgba) => {
        if (cancelled) return;
        applyBytes(rgba);
      })
      .catch((err) => {
        if (cancelled) return;
        useEditorStore.setState({
          error: err instanceof Error ? err.message : String(err),
        });
      });

    return () => {
      cancelled = true;
    };
  }, [currentFrame?.id, rawPatchMode, targetWidth, targetHeight, editRevision]);

  // Instant re-render when shader mode or pan/zoom changes
  useEffect(() => {
    rendererRef.current?.render(viewMode, zoom, panX, panY);
  }, [viewMode, zoom, panX, panY]);

  // Attach non-passive wheel listener for smooth zoom at cursor
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;

    const onWheel = (e: WheelEvent) => {
      if (!useEditorStore.getState().document) return;
      e.preventDefault();
      const rect = canvas.getBoundingClientRect();
      const mx = e.clientX - rect.left;
      const my = e.clientY - rect.top;
      const s = useEditorStore.getState();
      const factor = e.deltaY < 0 ? 1.15 : 1 / 1.15;
      const next = zoomAtPoint(
        mx,
        my,
        rect.width,
        rect.height,
        s.zoom,
        s.panX,
        s.panY,
        s.zoom * factor
      );
      s.setTransform(next.zoom, next.panX, next.panY);
    };

    canvas.addEventListener("wheel", onWheel, { passive: false });
    return () => canvas.removeEventListener("wheel", onWheel);
  }, []);

  const handlePointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (!document) return;
    if (e.button !== 0 && e.button !== 1) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    dragRef.current = {
      active: true,
      startX: e.clientX,
      startY: e.clientY,
      origPanX: panX,
      origPanY: panY,
    };
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const canvas = canvasRef.current;
    if (!canvas) return;

    if (dragRef.current.active) {
      const dx = e.clientX - dragRef.current.startX;
      const dy = e.clientY - dragRef.current.startY;
      setTransform(
        zoom,
        dragRef.current.origPanX + dx,
        dragRef.current.origPanY + dy
      );
    }

    const pixels = pixelBufferRef.current;
    const { width: imgW, height: imgH } = imageSizeRef.current;
    if (!pixels || imgW <= 0 || imgH <= 0) {
      setHoveredPixel(null);
      return;
    }

    const rect = canvas.getBoundingClientRect();
    const mx = e.clientX - rect.left;
    const my = e.clientY - rect.top;
    const s = useEditorStore.getState();
    const pt = screenToImagePixel(mx, my, {
      viewportWidth: rect.width,
      viewportHeight: rect.height,
      imageWidth: imgW,
      imageHeight: imgH,
      zoom: s.zoom,
      panX: s.panX,
      panY: s.panY,
    });

    if (!pt) {
      setHoveredPixel(null);
      return;
    }

    setHoveredPixel(readPixelAt(pixels, imgW, imgH, pt.x, pt.y));
  };

  const handlePointerUp = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (dragRef.current.active) {
      dragRef.current.active = false;
      if (e.currentTarget.hasPointerCapture(e.pointerId)) {
        e.currentTarget.releasePointerCapture(e.pointerId);
      }
    }
  };

  const handlePointerLeave = () => {
    setHoveredPixel(null);
  };

  return (
    <div
      ref={containerRef}
      className="relative flex-1 overflow-hidden bg-zinc-950 select-none"
    >
      <canvas
        ref={canvasRef}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onPointerLeave={handlePointerLeave}
        className={`block h-full w-full ${
          document ? "cursor-crosshair" : "cursor-default"
        }`}
      />

      {!document && (
        <div className="pointer-events-none absolute inset-0 flex items-center justify-center p-6">
          <div className="rounded-xl border border-dashed border-zinc-800 bg-zinc-900/70 px-10 py-12 text-center shadow-xl">
            <Upload className="mx-auto mb-3 h-8 w-8 text-sky-400" />
            <p className="text-sm font-medium text-zinc-200">
              Drop an animated .webp file here or click Open WebP
            </p>
            <p className="mt-1 text-xs text-zinc-500">
              WebGL2 Straight-Alpha Inspector · Pan with drag · Zoom with wheel
            </p>
          </div>
        </div>
      )}

      {glError && (
        <div className="pointer-events-none absolute bottom-3 left-3 rounded border border-amber-700/50 bg-amber-950/80 px-3 py-1.5 text-xs text-amber-200">
          WebGL2 unavailable: {glError}
        </div>
      )}

      {isDraggingFile && (
        <div className="pointer-events-none absolute inset-0 flex items-center justify-center border-2 border-dashed border-sky-400 bg-sky-950/40 backdrop-blur-[1px]">
          <p className="rounded-lg bg-zinc-900/90 px-4 py-2 text-sm font-medium text-sky-300">
            Drop .webp file to inspect
          </p>
        </div>
      )}
    </div>
  );
}
