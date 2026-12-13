import { describe, expect, it } from "vitest";
import { advancePlaybackTick } from "./player";

describe("advancePlaybackTick", () => {
  const frames = [
    { duration_ms: 100 },
    { duration_ms: 200 },
    { duration_ms: 50 },
  ];

  it("accumulates delta without advancing before duration_ms elapses", () => {
    const res = advancePlaybackTick({
      frames,
      currentIndex: 0,
      elapsedMs: 20,
      deltaMs: 50,
      speed: 1,
      loop: true,
    });
    expect(res).toEqual({
      nextIndex: 0,
      nextElapsedMs: 70,
      shouldStop: false,
    });
  });

  it("advances across frames according to speed multiplier", () => {
    // 60ms * 2x = 120ms => passes frame 0 (100ms), leaves 20ms on frame 1
    const res = advancePlaybackTick({
      frames,
      currentIndex: 0,
      elapsedMs: 0,
      deltaMs: 60,
      speed: 2,
      loop: true,
    });
    expect(res).toEqual({
      nextIndex: 1,
      nextElapsedMs: 20,
      shouldStop: false,
    });
  });

  it("wraps around when loop=true and stops on last frame when loop=false", () => {
    const wrapped = advancePlaybackTick({
      frames,
      currentIndex: 2,
      elapsedMs: 10,
      deltaMs: 50,
      speed: 1,
      loop: true,
    });
    expect(wrapped).toEqual({
      nextIndex: 0,
      nextElapsedMs: 10,
      shouldStop: false,
    });

    const stopped = advancePlaybackTick({
      frames,
      currentIndex: 2,
      elapsedMs: 10,
      deltaMs: 50,
      speed: 1,
      loop: false,
    });
    expect(stopped).toEqual({
      nextIndex: 2,
      nextElapsedMs: 0,
      shouldStop: true,
    });
  });

  it("falls back to 100ms when duration_ms is 0", () => {
    const res = advancePlaybackTick({
      frames: [{ duration_ms: 0 }, { duration_ms: 0 }],
      currentIndex: 0,
      elapsedMs: 50,
      deltaMs: 60,
      speed: 1,
      loop: true,
    });
    expect(res).toEqual({
      nextIndex: 1,
      nextElapsedMs: 10,
      shouldStop: false,
    });
  });
});
