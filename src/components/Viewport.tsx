import { useEffect, useRef, useState } from "react";
import { getCurrentWebview } from "@tauri-apps/api/webview";
import { Circle, Eraser, Hand, Square, Upload, Wand2 } from "lucide-react";
import {
  eraseBrushStamp,
  eraseBrushStroke,
  getBrushBounds,
  magicEraseRegion,
} from "../engine/eraseTools";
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
  const brushStrokeRef = useRef<{
    active: boolean;
    frameId: number;
    buffer: Uint8Array | null;
    lastX: number;
    lastY: number;
    changed: boolean;
  }>({
    active: false,
    frameId: 0,
    buffer: null,
    lastX: 0,
    lastY: 0,
    changed: false,
  });

  const [glError, setGlError] = useState<string | null>(null);
  const [isDraggingFile, setIsDraggingFile] = useState(false);
  const [viewportRect, setViewportRect] = useState<{
    width: number;
    height: number;
  }>({ width: 0, height: 0 });

  const document = useEditorStore((s) => s.document);
  const selectedFrameIndex = useEditorStore((s) => s.selectedFrameIndex);
  const viewMode = useEditorStore((s) => s.viewMode);
  const rawPatchMode = useEditorStore((s) => s.rawPatchMode);
  const zoom = useEditorStore((s) => s.zoom);
  const panX = useEditorStore((s) => s.panX);
  const panY = useEditorStore((s) => s.panY);
  const fitNonce = useEditorStore((s) => s.fitNonce);
  const editRevision = useEditorStore((s) => s.editRevision);
  const hoveredPixel = useEditorStore((s) => s.hoveredPixel);

  const activeTool = useEditorStore((s) => s.activeTool);
  const magicTolerance = useEditorStore((s) => s.magicTolerance);
  const magicContiguous = useEditorStore((s) => s.magicContiguous);
  const eraserShape = useEditorStore((s) => s.eraserShape);
  const eraserSize = useEditorStore((s) => s.eraserSize);

  const setTransform = useEditorStore((s) => s.setTransform);
  const setHoveredPixel = useEditorStore((s) => s.setHoveredPixel);
  const openFile = useEditorStore((s) => s.openFile);
  const setActiveTool = useEditorStore((s) => s.setActiveTool);
  const setMagicTolerance = useEditorStore((s) => s.setMagicTolerance);
  const setMagicContiguous = useEditorStore((s) => s.setMagicContiguous);
  const setEraserShape = useEditorStore((s) => s.setEraserShape);
  const setEraserSize = useEditorStore((s) => s.setEraserSize);
  const commitFramePixelsAction = useEditorStore(
    (s) => s.commitFramePixelsAction
  );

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
      setViewportRect({ width: rect.width, height: rect.height });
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
          const supportedPath = event.payload.paths.find((p) => {
            const lower = p.toLowerCase();
            return lower.endsWith(".webp") || lower.endsWith(".png");
          });
          if (supportedPath) {
            void openFile(supportedPath);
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

  const getUnclampedImagePixel = (
    clientX: number,
    clientY: number
  ): { x: number; y: number } | null => {
    const canvas = canvasRef.current;
    const { width: imgW, height: imgH } = imageSizeRef.current;
    if (!canvas || imgW <= 0 || imgH <= 0) return null;
    const rect = canvas.getBoundingClientRect();
    const s = useEditorStore.getState();
    if (s.zoom <= 0) return null;
    const mx = clientX - rect.left;
    const my = clientY - rect.top;
    const left = rect.width * 0.5 + s.panX - (imgW * s.zoom) * 0.5;
    const top = rect.height * 0.5 + s.panY - (imgH * s.zoom) * 0.5;
    return {
      x: Math.floor((mx - left) / s.zoom),
      y: Math.floor((my - top) / s.zoom),
    };
  };

  const handlePointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (!document) return;
    if (e.button !== 0 && e.button !== 1) return;

    const s = useEditorStore.getState();
    const isPanGesture = e.button === 1 || s.activeTool === "pan" || e.altKey;

    if (isPanGesture) {
      e.currentTarget.setPointerCapture(e.pointerId);
      dragRef.current = {
        active: true,
        startX: e.clientX,
        startY: e.clientY,
        origPanX: s.panX,
        origPanY: s.panY,
      };
      return;
    }

    const canvas = canvasRef.current;
    const pixels = pixelBufferRef.current;
    const { width: imgW, height: imgH } = imageSizeRef.current;
    if (!canvas || !pixels || !currentFrame || imgW <= 0 || imgH <= 0) return;

    const rect = canvas.getBoundingClientRect();
    const mx = e.clientX - rect.left;
    const my = e.clientY - rect.top;

    if (s.activeTool === "magic-erase") {
      const pt = screenToImagePixel(mx, my, {
        viewportWidth: rect.width,
        viewportHeight: rect.height,
        imageWidth: imgW,
        imageHeight: imgH,
        zoom: s.zoom,
        panX: s.panX,
        panY: s.panY,
      });
      if (!pt) return;

      const working = new Uint8Array(pixels.byteLength);
      working.set(pixels);
      const res = magicEraseRegion(
        working,
        imgW,
        imgH,
        pt.x,
        pt.y,
        s.magicTolerance,
        s.magicContiguous
      );
      if (res.changed) {
        pixelBufferRef.current = working;
        rendererRef.current?.uploadFrame(working, imgW, imgH);
        rendererRef.current?.render(s.viewMode, s.zoom, s.panX, s.panY);
        setHoveredPixel(readPixelAt(working, imgW, imgH, pt.x, pt.y));
        void commitFramePixelsAction(currentFrame.id, working);
      }
      return;
    }

    if (s.activeTool === "brush-erase") {
      const pt = getUnclampedImagePixel(e.clientX, e.clientY);
      if (!pt) return;
      e.currentTarget.setPointerCapture(e.pointerId);

      const working = new Uint8Array(pixels.byteLength);
      working.set(pixels);
      const changed = eraseBrushStamp(
        working,
        imgW,
        imgH,
        pt.x,
        pt.y,
        s.eraserSize,
        s.eraserShape
      );

      brushStrokeRef.current = {
        active: true,
        frameId: currentFrame.id,
        buffer: working,
        lastX: pt.x,
        lastY: pt.y,
        changed,
      };

      if (changed) {
        pixelBufferRef.current = working;
        rendererRef.current?.uploadFrame(working, imgW, imgH);
        rendererRef.current?.render(s.viewMode, s.zoom, s.panX, s.panY);
      }
    }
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

    const { width: imgW, height: imgH } = imageSizeRef.current;

    if (brushStrokeRef.current.active && brushStrokeRef.current.buffer) {
      const pt = getUnclampedImagePixel(e.clientX, e.clientY);
      if (pt && imgW > 0 && imgH > 0) {
        const s = useEditorStore.getState();
        const buf = brushStrokeRef.current.buffer;
        const movedChanged = eraseBrushStroke(
          buf,
          imgW,
          imgH,
          brushStrokeRef.current.lastX,
          brushStrokeRef.current.lastY,
          pt.x,
          pt.y,
          s.eraserSize,
          s.eraserShape
        );
        brushStrokeRef.current.lastX = pt.x;
        brushStrokeRef.current.lastY = pt.y;
        if (movedChanged) {
          brushStrokeRef.current.changed = true;
          pixelBufferRef.current = buf;
          rendererRef.current?.uploadFrame(buf, imgW, imgH);
          rendererRef.current?.render(s.viewMode, s.zoom, s.panX, s.panY);
        }
      }
    }

    const pixels = pixelBufferRef.current;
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

  const finalizeBrushStroke = (e?: React.PointerEvent<HTMLCanvasElement>) => {
    if (dragRef.current.active) {
      dragRef.current.active = false;
      if (e && e.currentTarget.hasPointerCapture(e.pointerId)) {
        e.currentTarget.releasePointerCapture(e.pointerId);
      }
    }
    if (brushStrokeRef.current.active) {
      const { frameId, buffer, changed } = brushStrokeRef.current;
      brushStrokeRef.current = {
        active: false,
        frameId: 0,
        buffer: null,
        lastX: 0,
        lastY: 0,
        changed: false,
      };
      if (e && e.currentTarget.hasPointerCapture(e.pointerId)) {
        e.currentTarget.releasePointerCapture(e.pointerId);
      }
      if (changed && buffer) {
        pixelBufferRef.current = buffer;
        void commitFramePixelsAction(frameId, buffer);
      }
    }
  };

  const handlePointerUp = (e: React.PointerEvent<HTMLCanvasElement>) => {
    finalizeBrushStroke(e);
  };

  const handlePointerLeave = () => {
    setHoveredPixel(null);
  };

  const brushOverlayStyle = (() => {
    if (
      !document ||
      activeTool !== "brush-erase" ||
      !hoveredPixel ||
      targetWidth <= 0 ||
      targetHeight <= 0 ||
      viewportRect.width <= 0 ||
      viewportRect.height <= 0
    ) {
      return null;
    }
    const { minX, minY } = getBrushBounds(
      hoveredPixel.x,
      hoveredPixel.y,
      eraserSize
    );
    const imgLeft =
      viewportRect.width * 0.5 + panX - (targetWidth * zoom) * 0.5;
    const imgTop =
      viewportRect.height * 0.5 + panY - (targetHeight * zoom) * 0.5;
    return {
      left: imgLeft + minX * zoom,
      top: imgTop + minY * zoom,
      width: Math.max(2, eraserSize * zoom),
      height: Math.max(2, eraserSize * zoom),
    };
  })();

  const canvasCursorClass = !document
    ? "cursor-default"
    : activeTool === "brush-erase" && hoveredPixel
      ? "cursor-none"
      : activeTool === "pan"
        ? "cursor-grab active:cursor-grabbing"
        : "cursor-crosshair";

  return (
    <div className="relative flex flex-1 flex-col overflow-hidden bg-zinc-950 select-none">
      {document && (
        <div
          aria-label="Viewport edit tools"
          className="flex h-9 shrink-0 items-center justify-between gap-3 border-b border-zinc-800/80 bg-zinc-900/75 px-3 text-xs"
        >
          <div className="flex items-center gap-1.5">
            <div
              role="group"
              aria-label="Viewport tools"
              className="inline-flex items-center rounded-md border border-zinc-800 bg-zinc-950 p-0.5"
            >
              <button
                type="button"
                aria-label="Pan tool"
                aria-pressed={activeTool === "pan"}
                title="Pan / Inspect (V)"
                onClick={() => setActiveTool("pan")}
                className={`inline-flex items-center gap-1 rounded px-2 py-0.5 text-[11px] font-medium transition ${
                  activeTool === "pan"
                    ? "bg-zinc-800 text-sky-300"
                    : "text-zinc-400 hover:text-zinc-200"
                }`}
              >
                <Hand className="h-3 w-3" />
                Pan
              </button>
              <button
                type="button"
                aria-label="Magic Eraser"
                aria-pressed={activeTool === "magic-erase"}
                title="Magic Eraser: Click a region to erase similar colors (W)"
                onClick={() => setActiveTool("magic-erase")}
                className={`inline-flex items-center gap-1 rounded px-2 py-0.5 text-[11px] font-medium transition ${
                  activeTool === "magic-erase"
                    ? "bg-sky-600/30 text-sky-300"
                    : "text-zinc-400 hover:text-zinc-200"
                }`}
              >
                <Wand2 className="h-3 w-3" />
                Magic Erase
              </button>
              <button
                type="button"
                aria-label="Brush Eraser"
                aria-pressed={activeTool === "brush-erase"}
                title="Eraser Brush: Drag to erase background (E)"
                onClick={() => setActiveTool("brush-erase")}
                className={`inline-flex items-center gap-1 rounded px-2 py-0.5 text-[11px] font-medium transition ${
                  activeTool === "brush-erase"
                    ? "bg-sky-600/30 text-sky-300"
                    : "text-zinc-400 hover:text-zinc-200"
                }`}
              >
                <Eraser className="h-3 w-3" />
                Eraser
              </button>
            </div>

            {activeTool === "magic-erase" && (
              <div className="flex items-center gap-2 border-l border-zinc-800 pl-2.5 text-[11px] text-zinc-300">
                <label htmlFor="magic-tolerance" className="text-zinc-400">
                  Tolerance
                </label>
                <input
                  id="magic-tolerance"
                  aria-label="Color tolerance"
                  type="range"
                  min={0}
                  max={255}
                  value={magicTolerance}
                  onChange={(e) => setMagicTolerance(Number(e.target.value))}
                  className="h-1.5 w-28 cursor-pointer accent-sky-500"
                />
                <input
                  aria-label="Color tolerance value"
                  type="number"
                  min={0}
                  max={255}
                  value={magicTolerance}
                  onChange={(e) => setMagicTolerance(Number(e.target.value) || 0)}
                  className="w-12 rounded border border-zinc-700 bg-zinc-950 px-1.5 py-0.5 text-right font-mono text-[11px] text-zinc-200 outline-none focus:border-sky-500"
                />
                <label className="inline-flex cursor-pointer items-center gap-1 text-zinc-400">
                  <input
                    type="checkbox"
                    aria-label="Contiguous region"
                    checked={magicContiguous}
                    onChange={(e) => setMagicContiguous(e.target.checked)}
                    className="accent-sky-500"
                  />
                  Contiguous
                </label>
              </div>
            )}

            {activeTool === "brush-erase" && (
              <div className="flex items-center gap-2 border-l border-zinc-800 pl-2.5 text-[11px] text-zinc-300">
                <div
                  role="group"
                  aria-label="Eraser shape"
                  className="inline-flex items-center rounded border border-zinc-800 bg-zinc-950 p-0.5"
                >
                  <button
                    type="button"
                    aria-label="Circle eraser"
                    aria-pressed={eraserShape === "circle"}
                    onClick={() => setEraserShape("circle")}
                    className={`inline-flex items-center gap-1 rounded px-2 py-0.5 text-[11px] transition ${
                      eraserShape === "circle"
                        ? "bg-zinc-800 text-sky-300"
                        : "text-zinc-400 hover:text-zinc-200"
                    }`}
                  >
                    <Circle className="h-3 w-3" />
                    Circle
                  </button>
                  <button
                    type="button"
                    aria-label="Square eraser"
                    aria-pressed={eraserShape === "square"}
                    onClick={() => setEraserShape("square")}
                    className={`inline-flex items-center gap-1 rounded px-2 py-0.5 text-[11px] transition ${
                      eraserShape === "square"
                        ? "bg-zinc-800 text-sky-300"
                        : "text-zinc-400 hover:text-zinc-200"
                    }`}
                  >
                    <Square className="h-3 w-3" />
                    Square
                  </button>
                </div>

                <label htmlFor="eraser-size" className="text-zinc-400">
                  Size
                </label>
                <input
                  id="eraser-size"
                  aria-label="Eraser size"
                  type="range"
                  min={1}
                  max={200}
                  value={eraserSize}
                  onChange={(e) => setEraserSize(Number(e.target.value))}
                  className="h-1.5 w-28 cursor-pointer accent-sky-500"
                />
                <input
                  aria-label="Eraser size value"
                  type="number"
                  min={1}
                  max={200}
                  value={eraserSize}
                  onChange={(e) => setEraserSize(Number(e.target.value) || 1)}
                  className="w-12 rounded border border-zinc-700 bg-zinc-950 px-1.5 py-0.5 text-right font-mono text-[11px] text-zinc-200 outline-none focus:border-sky-500"
                />
                <span className="font-mono text-zinc-500">px</span>
              </div>
            )}
          </div>

          <span className="hidden text-[11px] text-zinc-500 md:inline">
            {activeTool === "magic-erase"
              ? "Click background region to erase • Middle-drag to pan"
              : activeTool === "brush-erase"
                ? "Drag to erase • [ / ] adjust size • Middle-drag to pan"
                : "Drag to pan • Scroll to zoom"}
          </span>
        </div>
      )}

      <div ref={containerRef} className="relative flex-1 overflow-hidden">
        <canvas
          ref={canvasRef}
          onPointerDown={handlePointerDown}
          onPointerMove={handlePointerMove}
          onPointerUp={handlePointerUp}
          onPointerCancel={finalizeBrushStroke}
          onPointerLeave={handlePointerLeave}
          className={`block h-full w-full ${canvasCursorClass}`}
        />

        {brushOverlayStyle && (
          <div
            data-testid="eraser-cursor-preview"
            className={`pointer-events-none absolute border border-white shadow-[0_0_0_1px_rgba(0,0,0,0.75)] ${
              eraserShape === "circle" ? "rounded-full" : "rounded-none"
            }`}
            style={brushOverlayStyle}
          />
        )}

        {!document && (
          <div className="pointer-events-none absolute inset-0 flex items-center justify-center p-6">
            <div className="rounded-xl border border-dashed border-zinc-800 bg-zinc-900/70 px-10 py-12 text-center shadow-xl">
              <Upload className="mx-auto mb-3 h-8 w-8 text-sky-400" />
              <p className="text-sm font-medium text-zinc-200">
                Drop a .webp or .png file here or click Open WebP / PNG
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
              Drop .webp or .png file to inspect
            </p>
          </div>
        )}
      </div>
    </div>
  );
}
