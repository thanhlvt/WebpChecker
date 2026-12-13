import { describe, expect, it, vi } from "vitest";
import { FramePrefetcher } from "./prefetcher";

describe("FramePrefetcher", () => {
  it("deduplicates concurrent fetches and serves subsequent hits from cache", async () => {
    const fetcher = vi.fn(
      async (id: number) => new Uint8Array([id, id, id, 255])
    );
    const prefetcher = new FramePrefetcher(8, fetcher);

    const [a, b] = await Promise.all([
      prefetcher.fetchFrame(10, false),
      prefetcher.fetchFrame(10, false),
    ]);
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(a).toEqual(b);

    const c = await prefetcher.fetchFrame(10, false);
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(c).toEqual(a);
  });

  it("prefetches ahead with lookahead and wraps when loop=true", async () => {
    const fetcher = vi.fn(async (id: number) => new Uint8Array([id]));
    const prefetcher = new FramePrefetcher(8, fetcher);
    const frames = [{ id: 1 }, { id: 2 }, { id: 3 }, { id: 4 }];

    prefetcher.prefetchAhead(frames, 2, false, true, 3);
    await new Promise((r) => setTimeout(r, 0));

    expect(fetcher).toHaveBeenCalledWith(4, false);
    expect(fetcher).toHaveBeenCalledWith(1, false);
    expect(fetcher).toHaveBeenCalledWith(2, false);
  });

  it("evicts least recently used entries past capacity", async () => {
    const fetcher = vi.fn(async (id: number) => new Uint8Array([id]));
    const prefetcher = new FramePrefetcher(4, fetcher);

    for (const id of [1, 2, 3, 4, 5]) {
      await prefetcher.fetchFrame(id, false);
    }

    expect(prefetcher.size()).toBe(4);
    expect(prefetcher.getCached(1, false)).toBeNull();
    expect(prefetcher.getCached(5, false)).not.toBeNull();
  });
});
