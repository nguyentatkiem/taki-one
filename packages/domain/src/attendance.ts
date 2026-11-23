/**
 * Ghép log chấm công và tính phút công (docs/01_product.md mục 7, playbook P02).
 * - Raw event bất biến; ở đây chỉ đọc. occurred_at là thời điểm UTC từ nguồn, received_at là lúc server nhận.
 * - IN/OUT rõ hướng ghép tuần tự; thiết bị không có hướng dùng policy luân phiên, độ tin cậy thấp, mơ hồ thì yêu cầu xác minh.
 * - Không first-in/last-out xuyên nghỉ (split shift). Hai IN liên tiếp, thiếu OUT, interval âm/dài bất thường → ngoại lệ.
 *   Không tự đặt OUT theo giờ kết thúc ca (T030).
 * - Ca qua đêm: business_date là ngày bắt đầu ca; phút được tách theo ngày địa phương, khung đêm, break (T028).
 * - Một phút không cộng chồng vào công thường, nghỉ hưởng lương và OT (T045). Chấm sớm/muộn không tự sinh OT (T046).
 * - Phút là dữ liệu gốc; làm tròn xuống phút một lần ở cấp ngày, không làm tròn từng event rồi cộng.
 */
import { hhmmToMinutes, localParts, localToUtc } from "./tz";
import { addDays } from "./temporal";

export type Direction = "in" | "out" | "unknown";

export interface RawEvent {
  id: string;
  occurred_at: string;
  direction: Direction;
  source?: string;
}

export interface ShiftBlock {
  start: string; // HH:MM địa phương
  end: string; // HH:MM; end <= start nghĩa là qua nửa đêm
}

export interface ShiftBreak {
  start: string;
  end: string;
  paid: boolean;
}

export interface ShiftTemplate {
  code: string;
  blocks: ShiftBlock[];
  breaks: ShiftBreak[];
  /** Cửa sổ nhận log trước giờ vào ca đầu và sau giờ ra ca cuối (phút). */
  window_before_min: number;
  window_after_min: number;
  /** Interval dài hơn ngưỡng là bất thường (phút). */
  max_interval_min: number;
  /** Ân hạn đi muộn/về sớm (phút) chỉ để gắn nhãn, không trừ tiền mặc định. */
  grace_min?: number;
}

export interface Span {
  start: number; // ms UTC
  end: number; // ms UTC, exclusive
}

export interface MaterializedShift {
  business_date: string;
  timezone: string;
  template_code: string;
  blocks: Span[];
  breaks: (Span & { paid: boolean })[];
  window: Span;
  /** Lịch làm có trả lương = blocks trừ break không trả. */
  paid_schedule: Span[];
  expected_minutes: number;
  cross_midnight: boolean;
}

// ---------- phép toán trên tập khoảng thời gian ----------

export function normalize(spans: Span[]): Span[] {
  const s = spans.filter((x) => x.end > x.start).sort((a, b) => a.start - b.start);
  const out: Span[] = [];
  for (const x of s) {
    const last = out[out.length - 1];
    if (last && x.start <= last.end) last.end = Math.max(last.end, x.end);
    else out.push({ start: x.start, end: x.end });
  }
  return out;
}

export function intersect(a: Span[], b: Span[]): Span[] {
  const A = normalize(a);
  const B = normalize(b);
  const out: Span[] = [];
  let i = 0;
  let j = 0;
  while (i < A.length && j < B.length) {
    const s = Math.max(A[i].start, B[j].start);
    const e = Math.min(A[i].end, B[j].end);
    if (s < e) out.push({ start: s, end: e });
    if (A[i].end < B[j].end) i++;
    else j++;
  }
  return out;
}

export function subtract(a: Span[], b: Span[]): Span[] {
  let cur = normalize(a);
  for (const cut of normalize(b)) {
    const next: Span[] = [];
    for (const x of cur) {
      if (cut.end <= x.start || cut.start >= x.end) next.push(x);
      else {
        if (cut.start > x.start) next.push({ start: x.start, end: cut.start });
        if (cut.end < x.end) next.push({ start: cut.end, end: x.end });
      }
    }
    cur = next;
  }
  return cur;
}

export function measureMs(spans: Span[]): number {
  return normalize(spans).reduce((a, s) => a + (s.end - s.start), 0);
}

export function minutesOf(spans: Span[]): number {
  return Math.floor(measureMs(spans) / 60_000);
}

// ---------- ca làm ----------

/** Dựng ca theo ngày nghiệp vụ + timezone IANA. Block sau bắt đầu sớm hơn block trước theo giờ → sang ngày hôm sau. */
export function materializeShift(businessDate: string, tpl: ShiftTemplate, timezone: string): MaterializedShift {
  const blocks: Span[] = [];
  let dayOffset = 0;
  let prevStartMin = -1;
  let crossMidnight = false;
  for (const b of tpl.blocks) {
    const sm = hhmmToMinutes(b.start);
    const em = hhmmToMinutes(b.end);
    if (prevStartMin >= 0 && sm < prevStartMin) dayOffset++;
    prevStartMin = sm;
    const startDate = addDays(businessDate, dayOffset);
    const endDate = em <= sm ? addDays(startDate, 1) : startDate;
    if (em <= sm) crossMidnight = true;
    blocks.push({ start: localToUtc(startDate, b.start, timezone), end: localToUtc(endDate, b.end, timezone) });
  }
  const first = blocks[0];
  const last = blocks[blocks.length - 1];
  const breaks = tpl.breaks.map((br) => {
    // break thuộc ngày của block chứa nó: thử ngày nghiệp vụ rồi ngày kế tiếp
    for (const off of [0, 1]) {
      const d = addDays(businessDate, off);
      const sm = hhmmToMinutes(br.start);
      const em = hhmmToMinutes(br.end);
      const s = localToUtc(d, br.start, timezone);
      const e = localToUtc(em <= sm ? addDays(d, 1) : d, br.end, timezone);
      if (blocks.some((b) => s >= b.start && e <= b.end)) return { start: s, end: e, paid: br.paid };
    }
    throw new Error(`Break ${br.start}-${br.end} nằm ngoài block của ca ${tpl.code}`);
  });
  const unpaid = breaks.filter((b) => !b.paid);
  const paid_schedule = subtract(blocks, unpaid);
  return {
    business_date: businessDate,
    timezone,
    template_code: tpl.code,
    blocks,
    breaks,
    window: { start: first.start - tpl.window_before_min * 60_000, end: last.end + tpl.window_after_min * 60_000 },
    paid_schedule,
    expected_minutes: minutesOf(paid_schedule),
    cross_midnight: crossMidnight
  };
}

// ---------- ghép log ----------

export type ExceptionCategory =
  | "MISSING_IN"
  | "MISSING_OUT"
  | "DOUBLE_IN"
  | "AMBIGUOUS_DIRECTION"
  | "INTERVAL_INVALID"
  | "NO_LOG"
  | "SOURCE_INCOMPLETE"
  | "LEAVE_WORK_CONFLICT"
  | "LATE_IN"
  | "EARLY_OUT"
  | "OT_EXCEEDS_LIMIT"
  | "SHIFT_MISMATCH";

export interface ExceptionCandidate {
  category: ExceptionCategory;
  /** Ngoại lệ chặn khoá kỳ (blocker) hay chỉ là cảnh báo. */
  blocking: boolean;
  event_ids: string[];
  impact_minutes: number;
  detail: string;
}

export interface PairedInterval extends Span {
  in_event_id: string;
  out_event_id: string;
  confidence: "high" | "low";
}

export interface PairResult {
  intervals: PairedInterval[];
  exceptions: ExceptionCandidate[];
  considered_event_ids: string[];
}

/** Bỏ trùng theo id event (khoá logic đã dedupe ở tầng ingest; ở đây phòng thủ thêm). Không bỏ trùng theo timestamp (T026). */
export function dedupeById(events: RawEvent[]): RawEvent[] {
  const seen = new Set<string>();
  const out: RawEvent[] = [];
  for (const e of events) {
    if (seen.has(e.id)) continue;
    seen.add(e.id);
    out.push(e);
  }
  return out;
}

export function pairEvents(events: RawEvent[], shift: MaterializedShift, opts: { max_interval_min: number; source_complete?: boolean } = { max_interval_min: 16 * 60 }): PairResult {
  const inWindow = dedupeById(events)
    .map((e) => ({ ...e, t: Date.parse(e.occurred_at) }))
    .filter((e) => e.t >= shift.window.start && e.t <= shift.window.end)
    .sort((a, b) => a.t - b.t || a.id.localeCompare(b.id));
  const intervals: PairedInterval[] = [];
  const exceptions: ExceptionCandidate[] = [];
  const considered = inWindow.map((e) => e.id);

  if (!inWindow.length) {
    if (opts.source_complete === false) {
      exceptions.push({ category: "SOURCE_INCOMPLETE", blocking: true, event_ids: [], impact_minutes: shift.expected_minutes, detail: "Nguồn chấm công chưa đủ dữ liệu cho ca này; không kết luận vắng mặt" });
    } else {
      exceptions.push({ category: "NO_LOG", blocking: true, event_ids: [], impact_minutes: shift.expected_minutes, detail: "Không có log trong cửa sổ ca; cần giải trình hoặc đơn nghỉ" });
    }
    return { intervals, exceptions, considered_event_ids: considered };
  }

  const directional = inWindow.every((e) => e.direction !== "unknown");
  const seq = directional
    ? inWindow
    : inWindow.map((e, i) => ({ ...e, direction: (i % 2 === 0 ? "in" : "out") as Direction }));
  const lowConfidence = !directional;
  if (!directional && inWindow.length % 2 === 1) {
    exceptions.push({ category: "AMBIGUOUS_DIRECTION", blocking: true, event_ids: inWindow.map((e) => e.id), impact_minutes: 0, detail: "Thiết bị không có hướng và số log lẻ; cần xác minh trước khi tính công" });
  }

  let open: (typeof seq)[number] | null = null;
  let doubled: string[] = [];
  for (const e of seq) {
    if (e.direction === "in") {
      if (open) {
        doubled.push(open.id, e.id);
        // giữ IN đầu tiên làm mốc mở; không tự đóng bằng giờ kết thúc ca
        continue;
      }
      open = e;
    } else {
      if (!open) {
        exceptions.push({ category: "MISSING_IN", blocking: true, event_ids: [e.id], impact_minutes: 0, detail: "Có giờ ra nhưng thiếu giờ vào tương ứng" });
        continue;
      }
      const dur = e.t - open.t;
      if (dur <= 0 || dur > opts.max_interval_min * 60_000) {
        exceptions.push({ category: "INTERVAL_INVALID", blocking: true, event_ids: [open.id, e.id], impact_minutes: Math.max(0, Math.floor(dur / 60_000)), detail: "Khoảng làm âm hoặc dài vượt ngưỡng của profile" });
      } else {
        const low = lowConfidence || doubled.length > 0;
        intervals.push({ start: open.t, end: e.t, in_event_id: open.id, out_event_id: e.id, confidence: low ? "low" : "high" });
      }
      if (doubled.length) {
        exceptions.push({ category: "DOUBLE_IN", blocking: true, event_ids: [...new Set(doubled)], impact_minutes: 0, detail: "Hai lần vào liên tiếp; khoảng làm cần người xác nhận" });
        doubled = [];
      }
      open = null;
    }
  }
  if (open) {
    const ids = doubled.length ? [...new Set(doubled)] : [open.id];
    if (doubled.length) exceptions.push({ category: "DOUBLE_IN", blocking: true, event_ids: ids, impact_minutes: 0, detail: "Hai lần vào liên tiếp và thiếu giờ ra" });
    const tail = Math.max(0, minutesOf(intersect(shift.paid_schedule, [{ start: open.t, end: shift.blocks[shift.blocks.length - 1].end }])));
    exceptions.push({ category: "MISSING_OUT", blocking: true, event_ids: [open.id], impact_minutes: tail, detail: "Thiếu giờ ra; không tự đặt giờ ra theo giờ kết thúc ca" });
  }
  return { intervals, exceptions, considered_event_ids: considered };
}

// ---------- tổng phút theo ngày ----------

export interface LeaveSpan extends Span {
  paid: boolean;
  leave_type: string;
  request_id: string;
}

export interface OtSpan extends Span {
  request_id: string;
  /** Khoảng được duyệt (payable chỉ tính phần thực tế giao với khoảng duyệt). */
  approved: boolean;
}

export interface NightWindow {
  start: string; // "22:00"
  end: string; // "06:00"
}

export interface DayTotals {
  business_date: string;
  scheduled_minutes: number;
  regular_minutes: number;
  paid_leave_minutes: number;
  unpaid_leave_minutes: number;
  night_minutes: number;
  outside_schedule_minutes: number;
  ot_actual_minutes: number;
  ot_payable_minutes: number;
  unresolved_minutes: number;
  late_minutes: number;
  early_out_minutes: number;
  /** Phút làm có trả lương tách theo ngày địa phương (ca qua đêm có 2 dòng). */
  segments: { local_date: string; minutes: number; night_minutes: number }[];
  exceptions: ExceptionCandidate[];
}

/** Khung đêm theo ngày địa phương, phủ các ngày chạm tới khoảng [from, to). */
export function nightSpans(from: number, to: number, timezone: string, w: NightWindow): Span[] {
  const out: Span[] = [];
  let d = addDays(localParts(from, timezone).date, -1);
  const last = localParts(to, timezone).date;
  while (d <= last) {
    const s = localToUtc(d, w.start, timezone);
    const e = localToUtc(hhmmToMinutes(w.end) <= hhmmToMinutes(w.start) ? addDays(d, 1) : d, w.end, timezone);
    out.push({ start: s, end: e });
    d = addDays(d, 1);
  }
  return out;
}

/** Tách tập khoảng theo nửa đêm địa phương. */
export function splitByLocalDate(spans: Span[], timezone: string): Map<string, Span[]> {
  const m = new Map<string, Span[]>();
  for (const s of normalize(spans)) {
    let cur = s.start;
    while (cur < s.end) {
      const date = localParts(cur, timezone).date;
      const nextMidnight = localToUtc(addDays(date, 1), "00:00", timezone);
      const end = Math.min(s.end, nextMidnight);
      if (!m.has(date)) m.set(date, []);
      m.get(date)!.push({ start: cur, end });
      cur = end;
    }
  }
  return m;
}

export function computeDay(input: {
  shift: MaterializedShift | null;
  business_date: string;
  timezone: string;
  intervals: PairedInterval[];
  pair_exceptions?: ExceptionCandidate[];
  leave?: LeaveSpan[];
  overtime?: OtSpan[];
  night_window?: NightWindow;
  grace_min?: number;
}): DayTotals {
  const { shift, timezone } = input;
  const nw = input.night_window ?? { start: "22:00", end: "06:00" };
  const exceptions: ExceptionCandidate[] = [...(input.pair_exceptions ?? [])];
  const worked: Span[] = normalize(input.intervals);
  const paidSchedule = shift ? shift.paid_schedule : [];
  const scheduled = shift ? shift.expected_minutes : 0;

  const workedScheduled = intersect(worked, paidSchedule);
  const outsideSchedule = subtract(worked, shift ? shift.blocks : []);

  // Nghỉ: chỉ tính phần giao với lịch làm có trả lương (T040, T041)
  const leaveSpans = input.leave ?? [];
  const paidLeaveRaw = intersect(leaveSpans.filter((l) => l.paid), paidSchedule);
  const unpaidLeaveRaw = intersect(leaveSpans.filter((l) => !l.paid), paidSchedule);
  // Nghỉ và công thực tế cùng phút → ngoại lệ, phút đó chỉ tính một lần (là công thực tế) (T045)
  const conflict = intersect(intersect(leaveSpans, paidSchedule), workedScheduled);
  if (measureMs(conflict) > 0) {
    exceptions.push({ category: "LEAVE_WORK_CONFLICT", blocking: true, event_ids: input.intervals.flatMap((i) => [i.in_event_id, i.out_event_id]), impact_minutes: minutesOf(conflict), detail: "Đơn nghỉ trùng với khoảng có log làm việc; cần xác nhận, không trả hai lần" });
  }
  const paidLeave = subtract(paidLeaveRaw, workedScheduled);
  const unpaidLeave = subtract(subtract(unpaidLeaveRaw, workedScheduled), paidLeave);

  // OT: thực tế = công ngoài lịch giao khoảng OT đề nghị; payable = phần giao khoảng đã duyệt (T046)
  const ot = input.overtime ?? [];
  const otActual = intersect(outsideSchedule, ot);
  const otPayable = intersect(outsideSchedule, ot.filter((o) => o.approved));

  const regular = minutesOf(workedScheduled);
  const pl = minutesOf(paidLeave);
  const ul = minutesOf(unpaidLeave);
  const pairBlockingImpact = (input.pair_exceptions ?? []).filter((e) => e.blocking).length;
  const covered = regular + pl + ul;
  const unresolved = shift ? Math.max(0, scheduled - covered) : 0;
  // Ngày có lịch, không log và đã có đơn nghỉ phủ hết → không còn ngoại lệ NO_LOG
  const finalExceptions = exceptions.filter((e) => !(e.category === "NO_LOG" && unresolved === 0));
  void pairBlockingImpact;

  // Muộn/sớm chỉ gắn nhãn
  let late = 0;
  let early = 0;
  if (shift && worked.length) {
    const grace = (input.grace_min ?? 0) * 60_000;
    const firstIn = worked[0].start;
    const lastOut = worked[worked.length - 1].end;
    if (firstIn > shift.blocks[0].start + grace) late = Math.floor((firstIn - shift.blocks[0].start) / 60_000);
    const shiftEnd = shift.blocks[shift.blocks.length - 1].end;
    if (lastOut < shiftEnd - grace) early = Math.floor((shiftEnd - lastOut) / 60_000);
  }

  const paidWorkForSegments = normalize([...workedScheduled, ...otPayable]);
  const byDate = splitByLocalDate(paidWorkForSegments, timezone);
  const segments = [...byDate.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([local_date, spans]) => {
    const night = spans.length ? intersect(spans, nightSpans(spans[0].start, spans[spans.length - 1].end, timezone, nw)) : [];
    return { local_date, minutes: minutesOf(spans), night_minutes: minutesOf(night) };
  });
  const nightAll = paidWorkForSegments.length ? intersect(paidWorkForSegments, nightSpans(paidWorkForSegments[0].start, paidWorkForSegments[paidWorkForSegments.length - 1].end, timezone, nw)) : [];

  return {
    business_date: input.business_date,
    scheduled_minutes: scheduled,
    regular_minutes: regular,
    paid_leave_minutes: pl,
    unpaid_leave_minutes: ul,
    night_minutes: minutesOf(nightAll),
    outside_schedule_minutes: minutesOf(outsideSchedule),
    ot_actual_minutes: minutesOf(otActual),
    ot_payable_minutes: minutesOf(otPayable),
    unresolved_minutes: unresolved,
    late_minutes: late,
    early_out_minutes: early,
    segments,
    exceptions: finalExceptions
  };
}

/** Thời lượng nghỉ của một đơn: giao khoảng xin nghỉ với lịch làm có trả lương của chính người đó (T040, T041). */
export function leaveDurationMinutes(request: Span, shifts: MaterializedShift[]): number {
  return minutesOf(intersect([request], shifts.flatMap((s) => s.paid_schedule)));
}

/** Kiểm tra trùng ca cùng một người (T037): các khoảng block của hai ca giao nhau. */
export function shiftsOverlap(a: MaterializedShift, b: MaterializedShift): boolean {
  return measureMs(intersect(a.blocks, b.blocks)) > 0;
}

/** Khoảng nghỉ giữa hai ca liên tiếp (phút); âm nghĩa là chồng. */
export function restBetween(a: MaterializedShift, b: MaterializedShift): number {
  const first = a.blocks[0].start <= b.blocks[0].start ? a : b;
  const second = first === a ? b : a;
  return Math.floor((second.blocks[0].start - first.blocks[first.blocks.length - 1].end) / 60_000);
}

/**
 * Sai ca: có log trong ngày địa phương nhưng không có log nào trong cửa sổ ca được xếp (ví dụ làm ca khác lịch).
 * Không tự đổi lịch hay tự ghép sang ca khác; tạo ngoại lệ để quản lý xác nhận.
 */
export function detectShiftMismatch(events: RawEvent[], shift: MaterializedShift): ExceptionCandidate | null {
  const local = events.filter((e) => localParts(e.occurred_at, shift.timezone).date === shift.business_date);
  if (!local.length) return null;
  const inWin = local.filter((e) => {
    const t = Date.parse(e.occurred_at);
    return t >= shift.window.start && t <= shift.window.end;
  });
  if (inWin.length) return null;
  return { category: "SHIFT_MISMATCH", blocking: true, event_ids: local.map((e) => e.id), impact_minutes: shift.expected_minutes, detail: "Có log trong ngày nhưng ngoài cửa sổ ca được xếp; cần xác nhận làm ca khác hay sai lịch" };
}
