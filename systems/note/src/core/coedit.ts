// Cùng sửa một khối theo thời gian thực, từng ký tự (CRDT dạng RGA).
// Mỗi ký tự có ID duy nhất (đồng hồ Lamport + phiên); chèn "sau ký tự X", xóa = đánh dấu bia mộ.
// Mọi bản sao nhận cùng tập thao tác (theo bất kỳ thứ tự nào) đều hội tụ về cùng một chuỗi.
import type { ID } from './types';

export interface CharId { c: number; s: string } // counter Lamport, site (phiên)
export interface Elem { id: CharId; ch: string; del: boolean; after: CharId | null }
export type TextOp = { t: 'ins'; id: CharId; after: CharId | null; ch: string } | { t: 'del'; id: CharId };

const key = (id: CharId) => id.c + '@' + id.s;
/** So sánh ID: lớn hơn = mới hơn (counter, rồi site). */
export const cmpId = (a: CharId, b: CharId) => a.c !== b.c ? a.c - b.c : a.s < b.s ? -1 : a.s > b.s ? 1 : 0;

export class TextDoc {
  elems: Elem[] = [];
  private index = new Map<string, Elem>();
  private pending: TextOp[] = [];
  clock = 0;
  constructor(public site: string, base = '') {
    // Phần nền: ID xác định theo vị trí, mọi bản sao khởi tạo từ cùng chuỗi đều giống nhau
    [...base].forEach((ch, i) => { const e: Elem = { id: { c: i + 1, s: '' }, ch, del: false, after: i ? { c: i, s: '' } : null }; this.elems.push(e); this.index.set(key(e.id), e); });
    this.clock = this.elems.length;
  }
  text() { let s = ''; for (const e of this.elems) if (!e.del) s += e.ch; return s; }
  has(id: CharId) { return this.index.has(key(id)); }
  private pos(id: CharId | null) { if (!id) return -1; const e = this.index.get(key(id)); return e ? this.elems.indexOf(e) : -2; }
  /** ID ký tự hiển thị thứ n (0-based); null = đầu chuỗi. */
  visibleId(n: number): CharId | null {
    if (n < 0) return null;
    let k = -1;
    for (const e of this.elems) if (!e.del && ++k === n) return e.id;
    return null;
  }
  /** Vị trí hiển thị ngay sau ký tự id (dù ký tự đã bị xóa) — dùng giữ con trỏ. */
  offsetAfter(id: CharId | null) {
    if (!id) return 0;
    let n = 0;
    for (const e of this.elems) { if (!e.del) n++; if (key(e.id) === key(id)) return n; }
    return n;
  }

  /** Áp một thao tác (idempotent). Trả true nếu chuỗi đổi. Thao tác chưa đủ điều kiện được giữ chờ. */
  apply(op: TextOp): boolean {
    const changed = this.applyOne(op);
    if (changed !== null) {
      // Thử lại các thao tác chờ (đã đủ điều kiện nhân quả)
      let progress = true;
      while (progress && this.pending.length) {
        progress = false;
        for (const p of [...this.pending]) { const r = this.applyOne(p, true); if (r !== null) { this.pending.splice(this.pending.indexOf(p), 1); progress = true; } }
      }
      return changed;
    }
    this.pending.push(op);
    return false;
  }
  /** null = chưa áp được (thiếu ký tự neo). */
  private applyOne(op: TextOp, fromPending = false): boolean | null {
    void fromPending;
    this.clock = Math.max(this.clock, op.id.c);
    if (op.t === 'del') {
      const e = this.index.get(key(op.id));
      if (!e) return null;
      if (e.del) return false;
      e.del = true; return true;
    }
    if (this.index.has(key(op.id))) return false;
    let i = this.pos(op.after);
    if (i === -2) return null;
    // RGA: bên phải neo, bỏ qua các phần tử có ID lớn hơn (chèn đồng thời mới hơn đứng trước)
    i++;
    while (i < this.elems.length && cmpId(this.elems[i].id, op.id) > 0) i++;
    const e: Elem = { id: op.id, ch: op.ch, del: false, after: op.after };
    this.elems.splice(i, 0, e); this.index.set(key(e.id), e);
    return true;
  }

  insert(pos: number, str: string): TextOp[] {
    const ops: TextOp[] = [];
    let after = this.visibleId(pos - 1);
    for (const ch of str) {
      const op: TextOp = { t: 'ins', id: { c: ++this.clock, s: this.site }, after, ch };
      this.applyOne(op); ops.push(op); after = op.id;
    }
    return ops;
  }
  remove(pos: number, len: number): TextOp[] {
    const ids: CharId[] = [];
    for (let k = 0; k < len; k++) { const id = this.visibleId(pos + k); if (id) ids.push(id); }
    return ids.map((id) => { const op: TextOp = { t: 'del', id }; this.applyOne(op); return op; });
  }
  /** Đổi chuỗi hiển thị thành `next` bằng một phép xóa + chèn tối thiểu (tiền tố/hậu tố chung). */
  edit(next: string): TextOp[] {
    const cur = this.text();
    if (cur === next) return [];
    const a = [...cur], b = [...next];
    let p = 0; while (p < a.length && p < b.length && a[p] === b[p]) p++;
    let s = 0; while (s < a.length - p && s < b.length - p && a[a.length - 1 - s] === b[b.length - 1 - s]) s++;
    // vị trí theo đơn vị mã UTF-16 của elems (mỗi elem là một ký tự [...str])
    return [...this.remove(p, a.length - p - s), ...this.insert(p, b.slice(p, b.length - s).join(''))];
  }
  /** Trạng thái đầy đủ để người vào sau bắt kịp (theo thứ tự tài liệu, neo luôn đứng trước). */
  snapshot(): TextOp[] {
    const out: TextOp[] = [];
    // Neo gốc của mỗi ký tự luôn nằm bên trái nó → gửi theo thứ tự tài liệu là đủ điều kiện nhân quả
    for (const e of this.elems) {
      if (e.id.s !== '') out.push({ t: 'ins', id: e.id, after: e.after, ch: e.ch });
      if (e.del) out.push({ t: 'del', id: e.id });
    }
    return out;
  }
}

// ---------- Phiên cùng sửa trên kênh hiện diện ----------
export interface CoEditMsg {
  blockId: ID; epoch: string; from: string;
  kind: 'ops' | 'want' | 'state' | 'bye';
  ops?: TextOp[]; base?: string; at: number;
}

interface Session { doc: TextDoc; epoch: string; base: string; peers: Map<string, number>; listeners: Set<(text: string, remote: boolean) => void> }

/**
 * Quản lý các phiên cùng sửa theo khối. `send` đưa tin lên kênh (BroadcastChannel/SSE);
 * `receive` nhận tin từ kênh. Người ghi xuống kho = phiên có ID nhỏ nhất đang tham gia
 * (tránh nhiều thiết bị cùng ghi các bản trung gian khác nhau gây xung đột đồng bộ).
 */
export class CoEditHub {
  sessions = new Map<ID, Session>();
  now: () => number = () => Date.now();
  peerTtl = 15000;
  constructor(public site: string, private send: (m: CoEditMsg) => void) {}

  private newEpoch() { return `${this.now().toString(36).padStart(10, '0')}:${this.site}`; }
  /** Vào phiên (khi bắt đầu sửa khối). Hỏi bản hiện tại từ người khác. */
  join(blockId: ID, text: string): Session {
    let s = this.sessions.get(blockId);
    if (!s) {
      s = { doc: new TextDoc(this.site, text), epoch: this.newEpoch(), base: text, peers: new Map(), listeners: new Set() };
      this.sessions.set(blockId, s);
      this.send({ blockId, epoch: s.epoch, from: this.site, kind: 'want', at: this.now() });
    }
    return s;
  }
  leave(blockId: ID) {
    const s = this.sessions.get(blockId); if (!s) return;
    this.send({ blockId, epoch: s.epoch, from: this.site, kind: 'bye', at: this.now() });
    this.sessions.delete(blockId);
  }
  text(blockId: ID) { return this.sessions.get(blockId)?.doc.text(); }
  subscribe(blockId: ID, cb: (text: string, remote: boolean) => void) { const s = this.sessions.get(blockId); s?.listeners.add(cb); return () => s?.listeners.delete(cb); }
  active(blockId: ID) { const s = this.sessions.get(blockId); if (!s) return []; const t = this.now(); return [...s.peers].filter(([, at]) => t - at < this.peerTtl).map(([p]) => p); }
  /** Phiên này có phải người ghi xuống kho? */
  isWriter(blockId: ID) { return this.active(blockId).every((p) => p > this.site); }

  /** Nhịp tim: báo cho người cùng sửa biết mình vẫn đang ở trong phiên. */
  ping() { for (const [blockId, s] of this.sessions) this.send({ blockId, epoch: s.epoch, from: this.site, kind: 'ops', ops: [], at: this.now() }); }
  /** Người dùng sửa cục bộ: chuỗi mới của khối. */
  local(blockId: ID, next: string) {
    const s = this.sessions.get(blockId); if (!s) return;
    const ops = s.doc.edit(next);
    if (ops.length) this.send({ blockId, epoch: s.epoch, from: this.site, kind: 'ops', ops, at: this.now() });
  }

  receive(m: CoEditMsg) {
    if (m.from === this.site) return;
    const s = this.sessions.get(m.blockId);
    if (!s) return; // không sửa khối này: bỏ qua
    if (m.kind === 'bye') { s.peers.delete(m.from); return; }
    s.peers.set(m.from, this.now());
    const emit = () => { const t = s.doc.text(); s.listeners.forEach((l) => l(t, true)); };
    if (m.kind === 'want') {
      // Gửi trạng thái đầy đủ cho người mới (kèm nền để họ dựng lại đúng ID nền)
      this.send({ blockId: m.blockId, epoch: s.epoch, from: this.site, kind: 'state', ops: s.doc.snapshot(), base: s.base, at: this.now() });
      return;
    }
    if (m.epoch !== s.epoch) {
      // Hai phiên mở độc lập: phiên có epoch nhỏ hơn thắng; bên thua nhận trạng thái bên thắng rồi áp lại phần mình đã sửa
      if (m.epoch > s.epoch) { if (m.kind !== 'state') this.send({ blockId: m.blockId, epoch: s.epoch, from: this.site, kind: 'state', ops: s.doc.snapshot(), base: s.base, at: this.now() }); return; }
      if (m.kind !== 'state') { this.send({ blockId: m.blockId, epoch: s.epoch, from: this.site, kind: 'want', at: this.now() }); return; }
      const mine = s.doc.text(), myBase = s.base;
      const doc = new TextDoc(this.site, m.base ?? '');
      for (const op of m.ops ?? []) doc.apply(op);
      doc.clock = Math.max(doc.clock, s.doc.clock);
      s.doc = doc; s.epoch = m.epoch; s.base = m.base ?? '';
      if (mine !== myBase) {
        // Phần mình đã sửa so với nền cũ: áp lên bản thắng nếu nền trùng khớp vị trí
        const ops = rebaseEdit(doc, myBase, mine);
        if (ops.length) this.send({ blockId: m.blockId, epoch: s.epoch, from: this.site, kind: 'ops', ops, at: this.now() });
      }
      emit();
      return;
    }
    let changed = false;
    for (const op of m.ops ?? []) changed = s.doc.apply(op) || changed;
    if (changed) emit();
  }
}

/** Áp phép sửa (nền → của mình) lên tài liệu khác: tìm lại vị trí bằng ngữ cảnh trước/sau. */
function rebaseEdit(doc: TextDoc, base: string, mine: string): TextOp[] {
  const a = [...base], b = [...mine];
  let p = 0; while (p < a.length && p < b.length && a[p] === b[p]) p++;
  let s = 0; while (s < a.length - p && s < b.length - p && a[a.length - 1 - s] === b[b.length - 1 - s]) s++;
  const removed = a.slice(p, a.length - s).join(''), inserted = b.slice(p, b.length - s).join('');
  const cur = [...doc.text()];
  const before = a.slice(Math.max(0, p - 12), p).join('');
  const curS = cur.join('');
  let at = before ? curS.indexOf(before) : 0;
  if (at < 0) at = Math.min(p, cur.length); else at = [...curS.slice(0, at)].length + [...before].length;
  const ops: TextOp[] = [];
  if (removed && cur.slice(at, at + [...removed].length).join('') === removed) ops.push(...doc.remove(at, [...removed].length));
  if (inserted) ops.push(...doc.insert(at, inserted));
  return ops;
}
