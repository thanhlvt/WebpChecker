import { useEffect } from "react";
import { useEditorStore } from "../store/useEditorStore";
import { framePrefetcher } from "./prefetcher";
import type { FrameMeta } from "../types/webp";

const DEFAULT_FALLBACK_DURATION_MS = 100;
const MAX_FRAME_DELTA_MS = 250;

export interface PlaybackTickInput {
  frames: Pick<FrameMeta, "duration_ms">[];
  currentIndex: number;
  elapsedMs: number;
  deltaMs: number;
  speed: number;
  loop: boolean;
}

export interface PlaybackTickResult {
  nextIndex: number;
  nextElapsedMs: number;
  shouldStop: boolean;
}

export function advancePlaybackTick(
  input: PlaybackTickInput
): PlaybackTickResult {
  const { frames, currentIndex, elapsedMs, deltaMs, speed, loop } = input;
  if (frames.length <= 1) {
    return { nextIndex: 0, nextElapsedMs: 0, shouldStop: true };
  }

  const clampedDelta = Math.max(0, Math.min(deltaMs, MAX_FRAME_DELTA_MS));
  let accum = elapsedMs + clampedDelta * Math.max(0.05, speed);
  let idx = Math.max(0, Math.min(currentIndex, frames.length - 1));
  let shouldStop = false;

  // Guard against infinite loop with upper bound of frames.length iterations per tick
  let steps = 0;
  while (steps < frames.length) {
    const rawDur = frames[idx]?.duration_ms ?? 0;
    const dur = rawDur > 0 ? rawDur : DEFAULT_FALLBACK_DURATION_MS;
    if (accum < dur) {
      break;
    }
    accum -= dur;
    if (idx + 1 < frames.length) {
      idx += 1;
    } else if (loop) {
      idx = 0;
    } else {
      accum = 0;
      shouldStop = true;
      break;
    }
    steps += 1;
  }

  return { nextIndex: idx, nextElapsedMs: accum, shouldStop };
}

export function usePlaybackEngine(): void {
  const isPlaying = useEditorStore((s) => s.isPlaying);
  const docFrames = useEditorStore((s) => s.document?.frames);

  useEffect(() => {
    if (!isPlaying || !docFrames || docFrames.length <= 1) {
      return;
    }

    let rafId = 0;
    let lastTime = performance.now();
    let elapsedMs = 0;

    const tick = (now: number) => {
      const state = useEditorStore.getState();
      if (!state.isPlaying || !state.document) {
        return;
      }

      const deltaMs = now - lastTime;
      lastTime = now;

      const result = advancePlaybackTick({
        frames: state.document.frames,
        currentIndex: state.selectedFrameIndex,
        elapsedMs,
        deltaMs,
        speed: state.playbackSpeed,
        loop: state.loopPlayback,
      });

      elapsedMs = result.nextElapsedMs;

      if (result.nextIndex !== state.selectedFrameIndex) {
        state.selectFrame(result.nextIndex);
        framePrefetcher.prefetchAhead(
          state.document.frames,
          result.nextIndex,
          state.rawPatchMode,
          state.loopPlayback,
          3
        );
      }

      if (result.shouldStop) {
        state.setPlaying(false);
        return;
      }

      rafId = requestAnimationFrame(tick);
    };

    const s = useEditorStore.getState();
    if (s.document) {
      framePrefetcher.prefetchAhead(
        s.document.frames,
        s.selectedFrameIndex,
        s.rawPatchMode,
        s.loopPlayback,
        3
      );
    }

    rafId = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(rafId);
  }, [isPlaying, docFrames]);
}
