/**
 * Kênh thời gian thực trong tiến trình (Server-Sent Events). Mỗi thành viên có thể mở nhiều kết nối (nhiều tab/thiết bị).
 * Sự kiện chỉ mang id, loại và dữ liệu tối thiểu; client tải lại bản ghi qua API (quyền được kiểm tra lại khi tải).
 * Giới hạn: chạy nhiều tiến trình API cần thay bằng Postgres LISTEN/NOTIFY hoặc hàng đợi sự kiện (docs/KNOWN_LIMITATIONS.md).
 */
export interface RealtimeEvent {
  type: string;
  data: Record<string, unknown>;
  at: string;
}

type Listener = (e: RealtimeEvent) => void;

class Bus {
  private listeners = new Map<string, Set<Listener>>();
  private seq = 0;

  private key(tenantId: string, memberId: string) {
    return `${tenantId}:${memberId}`;
  }

  subscribe(tenantId: string, memberId: string, fn: Listener): () => void {
    const k = this.key(tenantId, memberId);
    let set = this.listeners.get(k);
    if (!set) this.listeners.set(k, (set = new Set()));
    set.add(fn);
    return () => {
      set!.delete(fn);
      if (!set!.size) this.listeners.delete(k);
    };
  }

  publish(tenantId: string, memberIds: string[], e: RealtimeEvent) {
    this.seq++;
    for (const id of new Set(memberIds)) {
      for (const fn of this.listeners.get(this.key(tenantId, id)) ?? []) {
        try {
          fn({ ...e, data: { ...e.data, _seq: this.seq } });
        } catch {
          // listener lỗi không làm hỏng các listener khác
        }
      }
    }
  }

  isOnline(tenantId: string, memberId: string): boolean {
    return (this.listeners.get(this.key(tenantId, memberId))?.size ?? 0) > 0;
  }

  onlineMembers(tenantId: string): string[] {
    const out: string[] = [];
    for (const k of this.listeners.keys()) if (k.startsWith(`${tenantId}:`)) out.push(k.slice(tenantId.length + 1));
    return out;
  }
}

export const realtime = new Bus();
