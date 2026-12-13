import { getFrame } from "../bridge/ipc";
import type { FrameMeta } from "../types/webp";

export type FrameFetcher = (
  frameId: number,
  rawPatch: boolean
) => Promise<Uint8Array>;

export class FramePrefetcher {
  private cache = new Map<string, Uint8Array>();
  private inFlight = new Map<string, Promise<Uint8Array>>();
  private maxEntries: number;
  private fetcher: FrameFetcher;

  constructor(maxEntries = 32, fetcher: FrameFetcher = getFrame) {
    this.maxEntries = Math.max(4, maxEntries);
    this.fetcher = fetcher;
  }

  private key(frameId: number, rawPatch: boolean): string {
    return `${frameId}:${rawPatch ? 1 : 0}`;
  }

  public getCached(frameId: number, rawPatch: boolean): Uint8Array | null {
    const k = this.key(frameId, rawPatch);
    const val = this.cache.get(k);
    if (!val) return null;
    // Refresh LRU order
    this.cache.delete(k);
    this.cache.set(k, val);
    return val;
  }

  public async fetchFrame(
    frameId: number,
    rawPatch = false
  ): Promise<Uint8Array> {
    const cached = this.getCached(frameId, rawPatch);
    if (cached) {
      return cached;
    }

    const k = this.key(frameId, rawPatch);
    const existing = this.inFlight.get(k);
    if (existing) {
      return existing;
    }

    const promise = this.fetcher(frameId, rawPatch)
      .then((bytes) => {
        this.put(k, bytes);
        return bytes;
      })
      .finally(() => {
        this.inFlight.delete(k);
      });

    this.inFlight.set(k, promise);
    return promise;
  }

  public prefetchAhead(
    frames: Pick<FrameMeta, "id">[],
    currentIndex: number,
    rawPatch: boolean,
    loop: boolean,
    lookahead = 3
  ): void {
    const count = frames.length;
    if (count <= 1) return;

    const steps = Math.min(lookahead, count - 1);
    for (let offset = 1; offset <= steps; offset++) {
      let targetIdx = currentIndex + offset;
      if (targetIdx >= count) {
        if (!loop) break;
        targetIdx = targetIdx % count;
      }
      const frame = frames[targetIdx];
      if (!frame) continue;
      if (!this.getCached(frame.id, rawPatch)) {
        void this.fetchFrame(frame.id, rawPatch).catch(() => {
          // Ignore prefetch errors; active frame fetch handles surfacing errors.
        });
      }
    }
  }

  public setCached(
    frameId: number,
    rawPatch: boolean,
    bytes: Uint8Array
  ): void {
    this.put(this.key(frameId, rawPatch), bytes);
  }

  public invalidateFrame(frameId: number): void {
    this.cache.delete(this.key(frameId, false));
    this.cache.delete(this.key(frameId, true));
  }

  public clear(): void {
    this.cache.clear();
    this.inFlight.clear();
  }

  public size(): number {
    return this.cache.size;
  }

  private put(k: string, bytes: Uint8Array): void {
    if (this.cache.has(k)) {
      this.cache.delete(k);
    } else if (this.cache.size >= this.maxEntries) {
      const oldestKey = this.cache.keys().next().value;
      if (oldestKey !== undefined) {
        this.cache.delete(oldestKey);
      }
    }
    this.cache.set(k, bytes);
  }
}

export const framePrefetcher = new FramePrefetcher(32);
