/** watch 事件订阅与环形缓冲 */
import type { WatchEvent } from "@sbot/protocol";
import type { Core } from "./types.ts";

export function createWatch(core: Core) {
  return {
    subscribe(listener: (event: WatchEvent) => void): () => void {
      return core.bus.subscribe(listener);
    },

    currentSeq(): number {
      return core.bus.currentSeq();
    },

    eventsSince(since: number): WatchEvent[] | null {
      return core.bus.eventsSince(since);
    },
  };
}
