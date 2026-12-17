import type { WatchEvent, WatchEventPayload } from "@sbot/protocol";

const MAX_BUFFER = 2000;

export class EventBus {
  private seq = 0;
  private buffer: WatchEvent[] = [];
  private listeners = new Set<(event: WatchEvent) => void>();

  emit(payload: WatchEventPayload): WatchEvent {
    const event = { ...payload, seq: ++this.seq } as WatchEvent;
    this.buffer.push(event);
    if (this.buffer.length > MAX_BUFFER) {
      this.buffer.splice(0, this.buffer.length - MAX_BUFFER);
    }
    for (const listener of [...this.listeners]) {
      try {
        listener(event);
      } catch (error) {
        console.error(JSON.stringify({ ts: new Date().toISOString(), level: "error", event: "watch.listener_error", error: String(error) }));
      }
    }
    return event;
  }

  subscribe(listener: (event: WatchEvent) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  currentSeq(): number {
    return this.seq;
  }

  /** 返回 seq > since 的缓存事件；无法从缓冲补齐时返回 null（需要客户端全量重取）。 */
  eventsSince(since: number): WatchEvent[] | null {
    if (!Number.isFinite(since) || since <= 0) return null;
    if (since > this.seq) return null;
    if (since === this.seq) return [];
    const oldest = this.buffer[0]?.seq;
    if (oldest === undefined) return null;
    if (oldest > since + 1) return null;
    return this.buffer.filter((event) => event.seq > since);
  }
}
