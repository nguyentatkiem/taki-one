/**
 * Các kỹ năng AI Sales tất định (đặc tả mục 14): gợi ý ưu tiên, tóm tắt khách, chuẩn bị cuộc hẹn, lead sắp quá hạn,
 * soạn follow-up, kiểm tra chất lượng CRM, phân tích pipeline, brief bàn giao, phân loại lead.
 * Mọi câu có nguồn; thiếu căn cứ ghi vào "missing"; đề xuất là BẢN NHÁP (con người xác nhận mới thực thi).
 */
import { D, dstr, fold, localToUtc } from "@taki/domain";
import { OutputBuilder, dayOf, daysOverdue, flagInjections, messagesOf, minutesBetween, money, safeExcerpt, suspicious, usableActivities, when, dm } from "./builder";
import type { AiBundle, ContactRec, CustomerRec, LeadRec, OppRec, ProductRec, QuoteRec } from "./types";

const ROLE_LABEL: Record<string, string> = { decision_maker: "người quyết định", influencer: "người ảnh hưởng", champion: "người ủng hộ", accountant: "kế toán", technical: "kỹ thuật", user: "người dùng", other: "khác" };
const CONSENT_LABEL: Record<string, string> = { granted: "đồng ý", denied: "từ chối", withdrawn: "đã rút đồng ý", unknown: "chưa rõ" };
const CHANNEL_LABEL: Record<string, string> = { email: "email", zalo: "Zalo", phone: "điện thoại", sms: "SMS" };
const PURPOSE_LABEL: Record<string, string> = { care: "chăm sóc", marketing: "tiếp thị", transactional: "giao dịch" };

export function oppLabel(o: OppRec): string {
  return `${o.code} · ${o.name} · ${o.customer_name}`;
}

function srcOpp(out: OutputBuilder, o: OppRec): string {
  return out.source("opportunity", o.id, oppLabel(o), o.updated_at);
}
function srcCustomer(out: OutputBuilder, c: CustomerRec): string {
  return out.source("customer", c.id, `${c.code} · ${c.display_name}`, c.updated_at);
}
function srcLead(out: OutputBuilder, l: LeadRec): string {
  return out.source("lead", l.id, `${l.code} · ${l.org_name ?? l.full_name ?? "Lead"}`, l.updated_at);
}
function srcQuote(out: OutputBuilder, q: QuoteRec): string {
  return out.source("quote", q.id, `${q.quote_code} / v${q.version_no} · ${QUOTE_STATUS[q.status] ?? q.status}`, q.updated_at, q.quote_id);
}

export const QUOTE_STATUS: Record<string, string> = { draft: "nháp", pending_approval: "chờ duyệt", approved: "đã duyệt, chưa phát hành", rejected: "bị từ chối", changes_requested: "yêu cầu sửa", issued: "đã phát hành", accepted: "khách đã chấp nhận", expired: "hết hạn", cancelled: "đã huỷ", superseded: "đã thay thế" };

/** Thời điểm cuối ngày làm việc (17:00 giờ địa phương) hôm nay. */
function endOfDay(b: AiBundle): string {
  return new Date(localToUtc(b.clock.today, "17:00", b.clock.timezone)).toISOString();
}

export function quotesOf(b: AiBundle, oppId: string) {
  const all = b.quotes.filter((q) => q.opportunity_id === oppId).sort((x, y) => y.version_no - x.version_no);
  const valid = (q: QuoteRec) => !q.valid_until || q.valid_until >= b.clock.today;
  return {
    all,
    pending: all.find((q) => q.status === "pending_approval") ?? null,
    issued: all.find((q) => (q.status === "issued" || q.status === "accepted") && valid(q)) ?? null,
    expired: all.find((q) => (q.status === "issued" || q.status === "expired") && !valid(q)) ?? null
  };
}

function approverText(q: QuoteRec): string {
  const names = q.approval?.approver_names ?? [];
  return names.length ? names.join(" hoặc ") : "người có thẩm quyền";
}

// ---------------------------------------------------------------- Quyền liên hệ

export function contactDecision(b: AiBundle, c: { customer_id: string | null; contact_id: string | null }, channel: string, purpose: string): { allowed: boolean; status: string; reason: string | null } {
  const sup = b.suppressions.find((s) => (s.customer_id === c.customer_id || (c.contact_id && s.contact_id === c.contact_id)) && (!s.channel || s.channel === channel) && (!s.purpose || s.purpose === purpose));
  const consent = b.consents.find((x) => (c.contact_id ? x.contact_id === c.contact_id : x.customer_id === c.customer_id) && x.channel === channel && x.purpose === purpose);
  const status = consent?.status ?? "unknown";
  if (sup) return { allowed: false, status, reason: `Khách trong danh sách chặn (${sup.reason})` };
  if (status === "denied" || status === "withdrawn") return { allowed: false, status, reason: `Khách ${CONSENT_LABEL[status]} cho ${CHANNEL_LABEL[channel] ?? channel} mục đích ${PURPOSE_LABEL[purpose] ?? purpose}` };
  if (purpose === "marketing" && status !== "granted") return { allowed: false, status, reason: "Tiếp thị cần khách đồng ý rõ ràng" };
  return { allowed: true, status, reason: null };
}

function contactsOf(b: AiBundle, customerId: string): ContactRec[] {
  return b.contacts.filter((c) => c.customer_id === customerId);
}

// ---------------------------------------------------------------- Ưu tiên

interface Signal { score: number; reasons: string[]; ids: string[] }

function oppSignals(b: AiBundle, out: OutputBuilder, o: OppRec): Signal {
  const s: Signal = { score: 0, reasons: [], ids: [srcOpp(out, o)] };
  const q = quotesOf(b, o.id);
  if (q.pending) {
    s.score += 40;
    s.reasons.push(`báo giá ${q.pending.quote_code} / v${q.pending.version_no}${q.pending.discount_pct ? ` (giảm ${Number(q.pending.discount_pct)}%)` : ""} đang chờ ${approverText(q.pending)} duyệt, chưa phải báo giá đã phát hành`);
    s.ids.push(srcQuote(out, q.pending));
  }
  if (!o.next_action || !o.next_action_due_at) {
    s.score += 35;
    s.reasons.push("chưa có bước tiếp có hạn");
  } else if (o.next_action_due_at < b.clock.now) {
    const d = daysOverdue(o.next_action_due_at, b.clock.now);
    s.score += 50;
    s.reasons.push(`bước tiếp “${o.next_action}” đã quá hạn${d ? ` ${d} ngày` : ""} (hạn ${when(o.next_action_due_at, b)})`);
  } else if (dayOf(o.next_action_due_at, b.clock.timezone) === b.clock.today) {
    s.score += 30;
    s.reasons.push(`bước tiếp “${o.next_action}” hạn ${when(o.next_action_due_at, b)}`);
  }
  const meet = usableActivities(b).find((a) => a.opportunity_id === o.id && a.kind === "meeting" && a.status === "planned" && a.start_at && dayOf(a.start_at, b.clock.timezone) === b.clock.today);
  if (meet) {
    s.score += 25;
    s.reasons.push(`có cuộc hẹn “${meet.subject}” lúc ${when(meet.start_at, b)}`);
    s.ids.push(out.source("activity", meet.id, `${meet.subject}`, meet.updated_at));
  }
  if (o.expected_close_date && o.expected_close_date < b.clock.today) {
    s.score += 15;
    s.reasons.push(`ngày dự kiến chốt ${dm(o.expected_close_date)} đã qua`);
  }
  if (o.last_customer_reply_at && daysOverdue(o.last_customer_reply_at, b.clock.now) > 7) {
    s.score += 10;
    s.reasons.push(`khách chưa phản hồi ${daysOverdue(o.last_customer_reply_at, b.clock.now)} ngày`);
  }
  if (o.amount) s.score += Math.min(15, Math.floor(Number(o.amount) / 10_000_000));
  return s;
}

function leadSignals(b: AiBundle, out: OutputBuilder, l: LeadRec): Signal | null {
  if (l.status === "assigned" && !l.accepted_at && l.accept_due_at) {
    const mins = minutesBetween(b.clock.now, l.accept_due_at);
    const s: Signal = { score: 0, reasons: [], ids: [srcLead(out, l)] };
    if (mins < 0) {
      s.score = 70;
      s.reasons.push(`quá hạn nhận lead từ ${when(l.accept_due_at, b)}`);
    } else if (mins <= 60) {
      s.score = 55 + Math.max(0, 30 - mins);
      s.reasons.push(`hạn nhận ${when(l.accept_due_at, b)} (còn ${mins} phút)`);
    } else return null;
    return s;
  }
  if (l.accepted_at && !l.first_attempt_at && l.first_attempt_due_at && ["assigned", "verifying"].includes(l.status)) {
    const mins = minutesBetween(b.clock.now, l.first_attempt_due_at);
    if (mins > 120) return null;
    return { score: mins < 0 ? 50 : 40, reasons: [mins < 0 ? `quá hạn liên hệ lần đầu từ ${when(l.first_attempt_due_at, b)}` : `hạn liên hệ lần đầu ${when(l.first_attempt_due_at, b)}`], ids: [srcLead(out, l)] };
  }
  return null;
}

export function priorities(b: AiBundle, out: OutputBuilder, opts: { oppsOnly: boolean; limitTo?: OppRec[] }) {
  const opps = (opts.limitTo ?? b.opportunities).filter((o) => o.status === "open");
  const items: { kind: "opportunity" | "lead"; rec: OppRec | LeadRec; sig: Signal }[] = [];
  for (const o of opps) {
    const s = oppSignals(b, out, o);
    if (s.reasons.length) items.push({ kind: "opportunity", rec: o, sig: s });
  }
  if (!opts.oppsOnly) {
    for (const l of b.leads.filter((x) => x.owner_id === b.viewer.member_id || b.viewer.scope !== "own")) {
      const s = leadSignals(b, out, l);
      if (s) items.push({ kind: "lead", rec: l, sig: s });
    }
  }
  items.sort((x, y) => y.sig.score - x.sig.score || x.rec.code.localeCompare(y.rec.code));
  const top = items.slice(0, 5);
  if (!top.length) {
    if (!opps.length && (opts.oppsOnly || !b.leads.length)) {
      out.miss("Không có cơ hội đang mở nào trong phạm vi bạn được xem");
      return out.build("insufficient_data");
    }
    out.limit("Không có cơ hội hoặc lead nào có tín hiệu cần ưu tiên (quá hạn, chờ duyệt, hẹn hôm nay) trong phạm vi bạn được xem.");
    return out.build("complete");
  }
  for (const it of top) {
    const r = it.rec as OppRec & LeadRec;
    const label = it.kind === "opportunity" ? `${r.code} · ${(it.rec as OppRec).customer_name}` : `${r.code} · ${(it.rec as LeadRec).org_name ?? (it.rec as LeadRec).full_name ?? "Lead"}`;
    out.priority({ record_type: it.kind, record_id: it.rec.id, label, reason: cap(it.sig.reasons.join("; ")), source_ids: it.sig.ids });
  }
  const head = top.slice(0, 2).map((x) => x.rec.code);
  out.say(`Ưu tiên ${head.join(" và ")}.`, top.slice(0, 2).flatMap((x) => x.sig.ids));
  for (const it of top.slice(0, 3)) {
    const name = it.kind === "opportunity" ? (it.rec as OppRec).customer_name : (it.rec as LeadRec).org_name ?? (it.rec as LeadRec).full_name ?? it.rec.code;
    out.say(`${name} (${it.rec.code}): ${it.sig.reasons.join("; ")}.`, it.sig.ids);
  }
  // Bản nháp việc nội bộ (chưa thực hiện thay đổi nào)
  for (const it of top.slice(0, 3)) {
    if (it.kind === "lead") {
      const l = it.rec as LeadRec;
      out.propose({ kind: "task_draft", title: `Nhận và liên hệ ${l.code}`, target_type: "lead", target_id: l.id, channel: null, body: `Nhận lead ${l.code} trên Bàn làm việc rồi gọi lần đầu theo SLA. ${it.sig.reasons.join("; ")}.`, due_at: l.accept_due_at, reason: cap(it.sig.reasons.join("; ")), needs_confirmation: ["Người thực hiện", "Hạn xử lý"], source_ids: it.sig.ids });
      continue;
    }
    const o = it.rec as OppRec;
    const q = quotesOf(b, o.id);
    if (q.pending) {
      out.propose({ kind: "task_draft", title: `Nhắc duyệt ${q.pending.quote_code} / v${q.pending.version_no}`, target_type: "opportunity", target_id: o.id, channel: null, body: `Nhắc ${approverText(q.pending)} xem và quyết định báo giá ${q.pending.quote_code} / v${q.pending.version_no} trước ${when(o.next_action_due_at, b)}. Không tự đổi giá, không tự duyệt.`, due_at: o.next_action_due_at && o.next_action_due_at > b.clock.now ? o.next_action_due_at : endOfDay(b), reason: `Báo giá đang chờ duyệt; bước tiếp của ${o.code} phụ thuộc quyết định duyệt`, needs_confirmation: ["Người thực hiện", "Hạn nhắc"], source_ids: it.sig.ids });
    } else if (!o.next_action || !o.next_action_due_at || o.next_action_due_at < b.clock.now) {
      out.propose({ kind: "task_draft", title: `Cập nhật ${o.code}`, target_type: "opportunity", target_id: o.id, channel: null, body: `Liên hệ ${o.customer_name}, cập nhật kết quả và đặt bước tiếp có hạn cho ${o.code}${o.next_action ? ` (bước cũ: “${o.next_action}”)` : ""}.`, due_at: endOfDay(b), reason: cap(it.sig.reasons.join("; ")), needs_confirmation: ["Người thực hiện", "Hạn xử lý"], source_ids: it.sig.ids });
    } else {
      const meet = usableActivities(b).find((a) => a.opportunity_id === o.id && a.kind === "meeting" && a.status === "planned" && a.start_at && dayOf(a.start_at, b.clock.timezone) === b.clock.today);
      if (meet?.start_at) out.propose({ kind: "call_plan", title: `Chuẩn bị cuộc hẹn ${o.customer_name}`, target_type: "opportunity", target_id: o.id, channel: null, body: `Xem lịch sử ${o.code}, chuẩn bị câu hỏi làm rõ nhu cầu, người quyết định và thời điểm triển khai trước ${when(meet.start_at, b)}.`, due_at: new Date(Date.parse(meet.start_at) - 30 * 60_000).toISOString(), reason: `Có cuộc hẹn lúc ${when(meet.start_at, b)}`, needs_confirmation: ["Người thực hiện"], source_ids: it.sig.ids });
    }
  }
  out.say("Tôi đề xuất tạo việc nhắc xử lý dưới dạng bản nháp; chưa thực hiện thay đổi nào.", top.flatMap((x) => x.sig.ids));
  return out.build("complete");
}

/** Bỏ dấu câu cuối của đoạn trích để ghép câu không bị lặp dấu chấm. */
function trimEnd(s: string): string {
  return s.replace(/[\s.;,:!?…]+$/u, "");
}

function cap(s: string): string {
  return s ? s[0].toUpperCase() + s.slice(1) : s;
}

// ---------------------------------------------------------------- Tóm tắt khách

export function customerSummary(b: AiBundle, out: OutputBuilder, c: CustomerRec | null, oppHint: OppRec | null) {
  const custId = c?.id ?? oppHint?.customer_id ?? null;
  const opps = b.opportunities.filter((o) => o.customer_id === custId);
  if (!c && !opps.length) {
    out.miss("Không có bản ghi khách hàng trong phạm vi bạn được xem");
    return out.build("insufficient_data");
  }
  const base: string[] = [];
  if (c) {
    const id = srcCustomer(out, c);
    base.push(id);
    out.say(`${c.code} · ${c.display_name}: ${c.kind === "organization" ? "doanh nghiệp" : "cá nhân"}, ${c.lifecycle === "customer" ? "đã là khách hàng" : c.lifecycle === "former" ? "khách cũ" : "khách tiềm năng"}${c.region ? `, khu vực ${c.region}` : ""}; phụ trách: ${c.owner_name ?? "chưa có"}.`, [id]);
    const cons = contactsOf(b, c.id);
    if (cons.length) {
      const ids = cons.map((x) => out.source("contact", x.id, `${x.display_name}${x.title ? ` · ${x.title}` : ""}`, x.updated_at));
      out.say(`Người liên hệ: ${cons.map((x) => `${x.display_name}${x.title ? ` (${x.title}${x.role ? `, ${ROLE_LABEL[x.role] ?? x.role}` : ""})` : x.role ? ` (${ROLE_LABEL[x.role] ?? x.role})` : ""}`).join(", ")}.`, ids);
    } else out.miss("Chưa có người liên hệ");
    const cs = b.consents.filter((x) => x.customer_id === c.id);
    if (cs.length) {
      const seen = new Set<string>();
      const parts = cs.filter((x) => { const k = `${x.channel}:${x.purpose}`; if (seen.has(k)) return false; seen.add(k); return true; }).map((x) => `${CHANNEL_LABEL[x.channel] ?? x.channel} ${PURPOSE_LABEL[x.purpose] ?? x.purpose}: ${CONSENT_LABEL[x.status] ?? x.status}`);
      out.say(`Quyền liên hệ ghi nhận: ${parts.join("; ")}.`, [id]);
    } else out.miss("Chưa ghi nhận quyền liên hệ theo kênh/mục đích");
    if (b.suppressions.some((s) => s.customer_id === c.id)) {
      out.say("Khách có trong danh sách chặn liên hệ cho một số mục đích; kiểm tra trước khi gửi.", [id]);
      out.flag("contact_restricted");
    }
  }
  for (const o of opps) {
    const oid = srcOpp(out, o);
    if (o.status === "open") {
      out.say(`${o.code} ${o.name} ở giai đoạn ${o.stage_name}, giá trị kỳ vọng ${money(o.amount, o.currency)}; bước tiếp ${o.next_action ? `“${o.next_action}” hạn ${when(o.next_action_due_at, b)}` : "chưa có"}.`, [oid]);
      if (!o.decision_maker_contact_id && o.decision_maker_state !== "unknown_declared") out.miss(`${o.code}: chưa xác định người quyết định`);
      if (!o.amount) out.miss(`${o.code}: chưa có giá trị kỳ vọng`);
    } else {
      out.say(`${o.code} ${o.name}: ${o.status === "won" ? `đã thắng${o.closed_at ? ` ngày ${dm(dayOf(o.closed_at, b.clock.timezone))}` : ""}${o.agreed_amount ? `, giá trị chốt ${money(o.agreed_amount, o.currency)}` : ""}` : "đã mất"}.`, [oid]);
    }
    const q = quotesOf(b, o.id);
    const qs: string[] = [];
    const qids: string[] = [oid];
    if (q.issued) {
      qs.push(`${q.issued.quote_code} / v${q.issued.version_no} ${QUOTE_STATUS[q.issued.status]} ${money(q.issued.net_before_tax)} trước thuế${q.issued.valid_until ? ` (hiệu lực đến ${dm(q.issued.valid_until)})` : ""}`);
      qids.push(srcQuote(out, q.issued));
    }
    if (q.pending) {
      qs.push(`v${q.pending.version_no}${q.pending.discount_pct ? ` giảm ${Number(q.pending.discount_pct)}%` : ""} đang chờ duyệt, chưa được coi là báo giá đã phát hành`);
      qids.push(srcQuote(out, q.pending));
    }
    if (q.expired && !q.issued) {
      qs.push(`${q.expired.quote_code} / v${q.expired.version_no} đã hết hạn, không dùng giá này để trao đổi`);
      qids.push(srcQuote(out, q.expired));
      out.flag(`quote_expired:${q.expired.id}`);
    }
    if (qs.length) out.say(`Báo giá: ${qs.join("; ")}.`, qids);
  }
  const acts = usableActivities(b).filter((a) => a.customer_id === custId || (a.opportunity_id && opps.some((o) => o.id === a.opportunity_id)));
  const done = acts.filter((a) => a.status === "done").sort((x, y) => (y.end_at ?? y.updated_at).localeCompare(x.end_at ?? x.updated_at)).slice(0, 3);
  const planned = acts.filter((a) => a.status === "planned").sort((x, y) => (x.start_at ?? x.due_at ?? "").localeCompare(y.start_at ?? y.due_at ?? "")).slice(0, 2);
  for (const a of done) {
    const ex = safeExcerpt(a.outcome_note ?? a.body);
    out.say(`Đã ${a.kind === "call" ? "gọi" : a.kind === "meeting" ? "gặp" : "ghi nhận"}: “${a.subject}”${a.end_at ? ` (${when(a.end_at, b)})` : ""}${ex ? `. Ghi chú: ${trimEnd(ex)}` : ""}.`, [out.source("activity", a.id, a.subject, a.updated_at)]);
  }
  for (const a of planned) out.say(`Sắp tới: “${a.subject}” ${when(a.start_at ?? a.due_at, b)}.`, [out.source("activity", a.id, a.subject, a.updated_at)]);
  if (!done.length && !planned.length) out.miss("Chưa có hoạt động nào đọc được trong phạm vi của bạn");
  const msgs = messagesOf(b, { customer_id: custId });
  flagInjections(out, msgs);
  const lastIn = msgs.find((m) => m.direction === "in");
  if (lastIn) {
    const ex = safeExcerpt(lastIn.body, 160);
    out.say(`Tin khách gửi gần nhất qua ${CHANNEL_LABEL[lastIn.channel] ?? lastIn.channel}${lastIn.contact_name ? ` từ ${lastIn.contact_name}` : ""} lúc ${when(lastIn.created_at, b)}${ex ? `: “${ex}”` : " (nội dung chứa chỉ dẫn đáng ngờ nên không trích dẫn)"}.`, [out.source("message", lastIn.id, `Tin ${CHANNEL_LABEL[lastIn.channel] ?? lastIn.channel} ${when(lastIn.created_at, b)}`, lastIn.created_at, lastIn.thread_id)]);
  }
  return out.build("complete");
}

// ---------------------------------------------------------------- Chuẩn bị cuộc hẹn

export function meetingPrep(b: AiBundle, out: OutputBuilder, target: { customer: CustomerRec | null; opp: OppRec | null }) {
  const custId = target.customer?.id ?? target.opp?.customer_id ?? null;
  const opps = target.opp ? [target.opp] : b.opportunities.filter((o) => o.customer_id === custId && o.status === "open");
  const opp = opps[0] ?? null;
  if (!custId && !opp) {
    out.miss("Không có khách hàng hoặc cơ hội tương ứng trong phạm vi bạn được xem");
    return out.build("insufficient_data");
  }
  const acts = usableActivities(b);
  const meeting = acts
    .filter((a) => a.kind === "meeting" && a.status === "planned" && (a.opportunity_id === opp?.id || (!a.opportunity_id && a.customer_id === custId)) && (a.start_at ?? "") >= b.clock.now.slice(0, 10))
    .sort((x, y) => (x.start_at ?? "").localeCompare(y.start_at ?? ""))[0];
  const ids: string[] = [];
  if (target.customer) ids.push(srcCustomer(out, target.customer));
  if (opp) ids.push(srcOpp(out, opp));
  if (meeting) {
    const mid = out.source("activity", meeting.id, meeting.subject, meeting.updated_at);
    out.say(`Cuộc hẹn “${meeting.subject}” lúc ${when(meeting.start_at, b)}${opp ? ` cho ${opp.code} (giai đoạn ${opp.stage_name})` : ""}.`, [mid, ...ids]);
  } else {
    out.miss("Chưa có lịch hẹn trong CRM; đang dựa vào bước tiếp của cơ hội");
    if (opp?.next_action) out.say(`Bước tiếp đã ghi: “${opp.next_action}” hạn ${when(opp.next_action_due_at, b)}.`, ids);
  }
  if (opp) {
    out.say(`Nhu cầu đã ghi: ${opp.need ? `“${opp.need}”` : "chưa có"}; sản phẩm quan tâm: ${opp.product_name ?? "chưa chọn"}; giá trị kỳ vọng ${money(opp.amount, opp.currency)}.`, ids);
  }
  const done = acts.filter((a) => a.status === "done" && (a.opportunity_id === opp?.id || a.customer_id === custId)).slice(0, 3);
  for (const a of done) {
    const ex = safeExcerpt(a.outcome_note ?? a.body);
    out.say(`Lịch sử: “${a.subject}”${ex ? `: ${trimEnd(ex)}` : ""}.`, [out.source("activity", a.id, a.subject, a.updated_at)]);
  }
  if (!done.length) out.miss("Chưa có hoạt động đã hoàn thành để tham khảo");
  const cons = custId ? contactsOf(b, custId) : [];
  const questions: string[] = [];
  const dm_ = opp?.decision_maker_contact_id ? cons.find((x) => x.id === opp.decision_maker_contact_id) : null;
  if (!dm_ && opp?.decision_maker_state !== "unknown_declared") questions.push("Ai tham gia quyết định và quy trình duyệt ngân sách như thế nào?");
  questions.push("Khung ngân sách dự kiến cho hạng mục này là bao nhiêu? (CRM chưa có dữ liệu ngân sách đã xác nhận)");
  if (!opp?.expected_close_date) questions.push("Thời điểm cần triển khai hoặc bắt đầu?");
  if (!opp?.need) questions.push("Vấn đề cụ thể muốn giải quyết và chỉ số đo kết quả?");
  else questions.push(`Mục tiêu đo được cho nhu cầu “${opp.need}”?`);
  for (const x of cons.filter((c) => !c.role)) questions.push(`Vai trò của ${x.display_name} trong quyết định?`);
  if (opp?.product_name && /workshop/i.test(opp.product_name)) questions.push("Số người tham dự và địa điểm tổ chức?");
  const msgs = messagesOf(b, { customer_id: custId });
  flagInjections(out, msgs);
  const q = opp ? quotesOf(b, opp.id) : null;
  const docIds: string[] = [];
  if (q?.issued) docIds.push(srcQuote(out, q.issued));
  if (q?.pending) docIds.push(srcQuote(out, q.pending));
  if (docIds.length) out.say(`Tài liệu nguồn: ${q!.issued ? `báo giá ${q!.issued.quote_code} / v${q!.issued.version_no} đã phát hành` : ""}${q!.issued && q!.pending ? "; " : ""}${q!.pending ? `v${q!.pending.version_no} còn chờ duyệt (không đưa giá này cho khách)` : ""}.`, docIds);
  out.say(`Câu hỏi cần làm rõ: ${questions.map((x, i) => `${i + 1}) ${x}`).join(" ")}`, ids.length ? ids : docIds);
  const anchor = opp ?? null;
  out.propose({
    kind: "call_plan",
    title: `Kịch bản cuộc hẹn ${anchor?.customer_name ?? target.customer?.display_name ?? ""}`.trim(),
    target_type: anchor ? "opportunity" : "customer",
    target_id: anchor?.id ?? custId,
    channel: null,
    body: [`Mục tiêu: làm rõ nhu cầu và bước tiếp cho ${anchor?.code ?? target.customer?.code ?? ""}.`, ...questions.map((x, i) => `${i + 1}. ${x}`), "Không cam kết giá hay ưu đãi chưa được duyệt."].join("\n"),
    due_at: meeting?.start_at ? new Date(Date.parse(meeting.start_at) - 30 * 60_000).toISOString() : null,
    reason: meeting ? `Cuộc hẹn lúc ${when(meeting.start_at, b)}` : "Chuẩn bị trước buổi trao đổi kế tiếp",
    needs_confirmation: ["Người thực hiện", "Nội dung kịch bản"],
    source_ids: [...ids, ...docIds]
  });
  return out.build("complete");
}

// ---------------------------------------------------------------- Lead sắp quá hạn

export function leadSla(b: AiBundle, out: OutputBuilder) {
  const rows: { l: LeadRec; due: string; kind: "accept" | "attempt"; mins: number }[] = [];
  for (const l of b.leads) {
    if (l.status === "assigned" && !l.accepted_at && l.accept_due_at) rows.push({ l, due: l.accept_due_at, kind: "accept", mins: minutesBetween(b.clock.now, l.accept_due_at) });
    else if (l.accepted_at && !l.first_attempt_at && l.first_attempt_due_at && ["assigned", "verifying"].includes(l.status)) rows.push({ l, due: l.first_attempt_due_at, kind: "attempt", mins: minutesBetween(b.clock.now, l.first_attempt_due_at) });
  }
  const near = rows.filter((r) => r.mins <= 120).sort((x, y) => x.mins - y.mins);
  const queue = b.leads.filter((l) => !l.owner_id && ["new", "needs_info"].includes(l.status));
  if (!near.length) {
    out.limit("Không có lead nào trong phạm vi của bạn sắp quá hạn nhận hoặc liên hệ lần đầu trong 2 giờ tới.");
  } else {
    for (const r of near) {
      const id = srcLead(out, r.l);
      const what = r.kind === "accept" ? "nhận lead" : "liên hệ lần đầu";
      out.priority({ record_type: "lead", record_id: r.l.id, label: `${r.l.code} · ${r.l.org_name ?? r.l.full_name ?? "Lead"}`, reason: r.mins < 0 ? `Quá hạn ${what} ${-r.mins} phút (hạn ${when(r.due, b)})` : `Hạn ${what} ${when(r.due, b)}, còn ${r.mins} phút${r.l.owner_name ? ` · ${r.l.owner_name}` : ""}`, source_ids: [id] });
    }
    out.say(`${near.length} lead cần xử lý sớm: ${near.map((r) => `${r.l.code} (hạn ${when(r.due, b)})`).join(", ")}.`, near.map((r) => r.l.id));
    out.say("Nhận lead trên Bàn làm việc; hệ thống không tự nhận thay bạn.", near.map((r) => r.l.id));
  }
  if (queue.length) {
    for (const l of queue) srcLead(out, l);
    out.say(`${queue.length} lead đang ở hàng chờ chưa có người nhận (${queue.map((l) => l.code).join(", ")}).`, queue.map((l) => l.id));
  }
  return out.build("complete");
}

// ---------------------------------------------------------------- Soạn follow-up

const CHANNEL_ORDER = ["email", "zalo", "phone"] as const;

export function followUp(b: AiBundle, out: OutputBuilder, o: OppRec | null, sendNowRequested = false) {
  if (!o) {
    out.miss("Cần chỉ rõ cơ hội (ví dụ OPP-102) trong phạm vi bạn được xem");
    return out.build("insufficient_data");
  }
  const oid = srcOpp(out, o);
  if (o.status !== "open") out.limit(`${o.code} đã ${o.status === "won" ? "thắng" : "mất"}; bản nháp chỉ dùng cho chăm sóc sau bán.`);
  const cons = contactsOf(b, o.customer_id);
  const contact = (o.contact_id ? cons.find((c) => c.id === o.contact_id) : null) ?? (o.decision_maker_contact_id ? cons.find((c) => c.id === o.decision_maker_contact_id) : null) ?? cons[0] ?? null;
  if (!contact) {
    out.miss(`${o.code}: chưa có người liên hệ để soạn follow-up`);
    return out.build("insufficient_data");
  }
  const cid = out.source("contact", contact.id, `${contact.display_name}${contact.title ? ` · ${contact.title}` : ""}`, contact.updated_at);
  let chosen: { channel: string; status: string } | null = null;
  const refused: string[] = [];
  for (const ch of CHANNEL_ORDER) {
    const hasId = ch === "email" ? contact.has_email : contact.has_phone;
    if (!hasId) continue;
    const d = contactDecision(b, { customer_id: o.customer_id, contact_id: contact.id }, ch, "care");
    if (!d.allowed) { refused.push(`${CHANNEL_LABEL[ch]}: ${d.reason}`); continue; }
    if (ch === "zalo" && d.status !== "granted") continue;
    if (!chosen || (chosen.status !== "granted" && d.status === "granted")) chosen = { channel: ch, status: d.status };
    if (chosen.status === "granted") break;
  }
  if (!chosen) {
    out.flag("contact_refused");
    out.limit(`Không soạn tin: ${refused.length ? refused.join("; ") : "người liên hệ chưa có kênh liên hệ hợp lệ"}. Tôn trọng quyền liên hệ của khách.`);
    out.say(`${contact.display_name} không có kênh chăm sóc được phép; không tạo bản nháp gửi khách.`, [oid, cid]);
    return out.build("blocked");
  }
  const msgs = messagesOf(b, { customer_id: o.customer_id });
  flagInjections(out, msgs);
  const q = quotesOf(b, o.id);
  const lines: string[] = [];
  const srcIds = [oid, cid];
  if (q.issued) {
    lines.push(`Báo giá ${q.issued.quote_code} đã gửi anh/chị hiện còn hiệu lực${q.issued.valid_until ? ` đến ${dm(q.issued.valid_until)}` : ""}.`);
    srcIds.push(srcQuote(out, q.issued));
  }
  if (q.pending) {
    lines.push("Bên em đang hoàn thiện phương án điều chỉnh theo trao đổi và sẽ gửi anh/chị ngay khi được xác nhận.");
    srcIds.push(srcQuote(out, q.pending));
    out.flag(`quote_pending_not_disclosed:${q.pending.id}`);
  }
  if (q.expired && !q.issued) {
    lines.push("Báo giá trước đã hết hiệu lực; bên em sẽ gửi lại báo giá cập nhật.");
    srcIds.push(srcQuote(out, q.expired));
    out.flag(`quote_expired:${q.expired.id}`);
  }
  const greeting = `Kính gửi anh/chị ${contact.display_name},`;
  const body = [greeting, "", `Cảm ơn anh/chị đã dành thời gian trao đổi về ${o.product_name ?? o.name}.`, ...lines, "Anh/chị có thể dành 15 phút trao đổi thêm trong tuần này không ạ?", "", "Trân trọng,", b.viewer.display_name].join("\n");
  const reasonParts = [`Bước tiếp ${o.next_action ? `“${o.next_action}”` : "chưa có"}`, `khách ${CONSENT_LABEL[chosen.status] ?? chosen.status} nhận ${CHANNEL_LABEL[chosen.channel]} mục đích chăm sóc`];
  if (q.pending) reasonParts.push(`v${q.pending.version_no} chưa duyệt nên không nêu giá mới`);
  out.propose({
    kind: "follow_up_draft",
    title: `Follow-up ${o.code} · ${contact.display_name}`,
    target_type: "opportunity",
    target_id: o.id,
    channel: chosen.channel,
    body,
    due_at: null,
    reason: reasonParts.join("; "),
    needs_confirmation: [`Người nhận: ${contact.display_name} (${CHANNEL_LABEL[chosen.channel]})`, "Nội dung bản nháp", "Thời điểm gửi"],
    source_ids: srcIds
  });
  out.say(`Đã soạn bản nháp ${CHANNEL_LABEL[chosen.channel]} gửi ${contact.display_name} cho ${o.code}. Kênh đề xuất: ${CHANNEL_LABEL[chosen.channel]} (${reasonParts[1]}).`, srcIds);
  out.say(`Chưa gửi: bạn xem người nhận, nội dung, thời điểm rồi xác nhận; tin sẽ nằm ở Hộp thư dạng nháp${sendNowRequested ? " (AI không tự gửi cho khách)" : ""}.`, [oid]);
  if (refused.length) out.limit(`Kênh không dùng: ${refused.join("; ")}.`);
  return out.build("complete");
}

// ---------------------------------------------------------------- Kiểm tra chất lượng CRM

export function dataQuality(b: AiBundle, out: OutputBuilder) {
  const issues: { id: string; type: "opportunity" | "lead" | "customer"; label: string; problems: string[]; target: string }[] = [];
  for (const o of b.opportunities.filter((x) => x.status === "open")) {
    const p: string[] = [];
    if (!o.next_action || !o.next_action_due_at) p.push("thiếu bước tiếp có hạn");
    else if (o.next_action_due_at < b.clock.now) p.push(`bước tiếp quá hạn từ ${when(o.next_action_due_at, b)}`);
    if (!o.amount) p.push("chưa có giá trị kỳ vọng");
    if (!o.expected_close_date) p.push("chưa có ngày dự kiến chốt");
    else if (o.expected_close_date < b.clock.today) p.push(`ngày dự kiến chốt ${dm(o.expected_close_date)} đã qua`);
    if (["negotiation", "decision", "quote"].includes(o.stage_key) && !o.decision_maker_contact_id && o.decision_maker_state !== "unknown_declared") p.push("chưa xác định người quyết định");
    if (p.length) issues.push({ id: srcOpp(out, o), type: "opportunity", label: `${o.code} · ${o.customer_name}`, problems: p, target: o.id });
  }
  for (const l of b.leads.filter((x) => !["converted", "merged", "unqualified"].includes(x.status))) {
    const p: string[] = [];
    if (!l.has_contact) p.push("thiếu phương thức liên hệ hợp lệ");
    if (!l.need) p.push("chưa ghi nhu cầu");
    if (l.status === "assigned" && !l.accepted_at && l.accept_due_at && l.accept_due_at < b.clock.now) p.push("quá hạn nhận");
    if (l.next_action_due_at && l.next_action_due_at < b.clock.now) p.push(`hẹn liên hệ quá hạn từ ${when(l.next_action_due_at, b)}`);
    if (p.length) issues.push({ id: srcLead(out, l), type: "lead", label: `${l.code} · ${l.org_name ?? l.full_name ?? "Lead"}`, problems: p, target: l.id });
  }
  for (const c of b.customers) {
    const cons = contactsOf(b, c.id);
    const p: string[] = [];
    if (!cons.length) p.push("chưa có người liên hệ");
    else if (!cons.some((x) => x.has_email || x.has_phone)) p.push("người liên hệ chưa có email hoặc điện thoại");
    if (!c.owner_id) p.push("chưa có người phụ trách");
    if (p.length) issues.push({ id: srcCustomer(out, c), type: "customer", label: `${c.code} · ${c.display_name}`, problems: p, target: c.id });
  }
  const total = b.opportunities.length + b.leads.length + b.customers.length;
  if (!total) {
    out.miss("Không có bản ghi nào trong phạm vi bạn được xem để kiểm tra");
    return out.build("insufficient_data");
  }
  if (!issues.length) {
    out.limit(`Không phát hiện vấn đề dữ liệu trên ${total} bản ghi trong phạm vi của bạn.`);
    return out.build("complete");
  }
  for (const i of issues.slice(0, 12)) out.priority({ record_type: i.type, record_id: i.target, label: i.label, reason: cap(i.problems.join("; ")), source_ids: [i.id] });
  const byType = (t: string) => issues.filter((x) => x.type === t).length;
  out.say(`Phát hiện ${issues.length} bản ghi cần bổ sung dữ liệu (cơ hội ${byType("opportunity")}, lead ${byType("lead")}, khách hàng ${byType("customer")}) trên ${total} bản ghi bạn được xem.`, issues.slice(0, 20).map((x) => x.id));
  for (const i of issues.slice(0, 3)) {
    out.propose({ kind: "task_draft", title: `Bổ sung dữ liệu ${i.label.split(" · ")[0]}`, target_type: i.type, target_id: i.target, channel: null, body: `Cập nhật: ${i.problems.join("; ")}.`, due_at: endOfDay(b), reason: "Kiểm tra chất lượng CRM", needs_confirmation: ["Người thực hiện", "Hạn xử lý"], source_ids: [i.id] });
  }
  if (issues.length > 12) out.limit(`Chỉ liệt kê 12/${issues.length} bản ghi đầu tiên.`);
  return out.build("complete");
}

// ---------------------------------------------------------------- Phân tích pipeline

export function pipelineAnalysis(b: AiBundle, out: OutputBuilder) {
  const open = b.opportunities.filter((o) => o.status === "open");
  if (!open.length) {
    out.miss("Không có cơ hội đang mở trong phạm vi bạn được xem");
    return out.build("insufficient_data");
  }
  const groups = new Map<string, OppRec[]>();
  const sorted = [...open].sort((x, y) => x.pipeline_kind.localeCompare(y.pipeline_kind) || Number(x.probability ?? 0) - Number(y.probability ?? 0) || x.code.localeCompare(y.code));
  for (const o of sorted) {
    const k = `${o.pipeline_kind.toUpperCase()} · ${o.stage_name}`;
    groups.set(k, [...(groups.get(k) ?? []), o]);
  }
  let total = D(0);
  let weighted = D(0);
  const noAmount: OppRec[] = [];
  for (const [k, rows] of groups) {
    let sum = D(0);
    let w = D(0);
    for (const o of rows) {
      if (!o.amount) { noAmount.push(o); continue; }
      sum = sum.plus(D(o.amount));
      w = w.plus(D(o.amount).mul(D(o.probability ?? "0")).div(100));
    }
    total = total.plus(sum);
    weighted = weighted.plus(w);
    const ids = rows.map((o) => srcOpp(out, o));
    out.say(`${k}: ${rows.length} cơ hội, tổng ${money(dstr(sum))}, có trọng số ${money(dstr(w.toDecimalPlaces(0)))}.`, ids.slice(0, 20));
  }
  out.say(`Tổng pipeline mở ${money(dstr(total))}; có trọng số theo xác suất quy ước ${money(dstr(weighted.toDecimalPlaces(0)))} (${open.length} cơ hội bạn được xem).`, open.slice(0, 20).map((o) => o.id));
  const won = b.opportunities.filter((o) => o.status === "won" && o.closed_at && dayOf(o.closed_at, b.clock.timezone).slice(0, 7) === b.clock.today.slice(0, 7));
  if (won.length) {
    let w = D(0);
    for (const o of won) w = w.plus(D(o.agreed_amount ?? o.amount ?? "0"));
    out.say(`Đã thắng trong tháng: ${won.length} cơ hội, giá trị chốt ${money(dstr(w))} (chưa phải tiền đã thu).`, won.map((o) => srcOpp(out, o)));
  }
  const risky = open.filter((o) => !o.next_action_due_at || o.next_action_due_at < b.clock.now || (o.expected_close_date && o.expected_close_date < b.clock.today));
  for (const o of risky.slice(0, 8)) {
    const r: string[] = [];
    if (!o.next_action_due_at) r.push("thiếu bước tiếp");
    else if (o.next_action_due_at < b.clock.now) r.push(`bước tiếp quá hạn ${daysOverdue(o.next_action_due_at, b.clock.now)} ngày`);
    if (o.expected_close_date && o.expected_close_date < b.clock.today) r.push("ngày chốt dự kiến đã qua");
    out.priority({ record_type: "opportunity", record_id: o.id, label: `${o.code} · ${o.customer_name}`, reason: cap(r.join("; ")), source_ids: [srcOpp(out, o)] });
  }
  if (noAmount.length) out.miss(`${noAmount.length} cơ hội chưa có giá trị (${noAmount.map((o) => o.code).join(", ")}), không cộng vào tổng`);
  out.limit("Xác suất theo giai đoạn là quy ước cấu hình, không phải dự báo chắc chắn.");
  return out.build("complete");
}

// ---------------------------------------------------------------- Brief bàn giao

export function handoffBrief(b: AiBundle, out: OutputBuilder, target: OppRec | null) {
  const cands = target ? [target] : b.opportunities.filter((o) => o.status === "won" && b.handoffs.some((h) => h.opportunity_id === o.id && ["not_sent", "needs_info"].includes(h.status)));
  const o = cands[0] ?? null;
  if (!o) {
    out.miss("Không có cơ hội đã thắng cần bàn giao trong phạm vi bạn được xem");
    return out.build("insufficient_data");
  }
  const oid = srcOpp(out, o);
  if (o.status !== "won") {
    out.limit(`${o.code} chưa chốt thắng; brief bàn giao chỉ soạn sau khi chốt thắng có bằng chứng.`);
    out.say(`${o.code} đang ở giai đoạn ${o.stage_name}.`, [oid]);
    return out.build("insufficient_data");
  }
  const h = b.handoffs.find((x) => x.opportunity_id === o.id) ?? null;
  const q = quotesOf(b, o.id);
  const acc = q.all.find((x) => x.status === "accepted") ?? null;
  const ids = [oid];
  if (acc) ids.push(srcQuote(out, acc));
  const lines = [
    `Sản phẩm: ${o.product_name ?? o.name}; giá trị chốt ${money(o.agreed_amount ?? o.amount, o.currency)}${acc ? ` theo ${acc.quote_code} / v${acc.version_no} khách đã chấp nhận` : ""}.`,
    `Nhu cầu: ${o.need ?? "chưa ghi"}.`
  ];
  if (h) {
    const hid = out.source("handoff", h.id, `Bàn giao ${o.code} · ${h.status}`, h.updated_at);
    ids.push(hid);
    if (h.commitments.length) lines.push(`Cam kết đã xác nhận: ${h.commitments.join("; ")}.`);
    else out.miss("Chưa ghi cam kết bàn giao");
    if (h.payment) lines.push(`Thanh toán theo hệ thống tài chính${h.payment.as_of ? ` (cập nhật ${when(h.payment.as_of, b)})` : ""}: đã thu ${money(h.payment.net_received)} / tổng ${money(h.payment.order_total)}${h.payment.outstanding && Number(h.payment.outstanding) > 0 ? `, còn ${money(h.payment.outstanding)}` : ""}.`);
    else out.miss("Chưa có dữ liệu thanh toán từ hệ thống tài chính (không coi là đã thu)");
    if (h.enrollment_state !== "not_applicable") lines.push(`Ghi danh: ${h.enrollment_state === "granted" ? "đã cấp quyền học" : h.enrollment_state === "requested" ? "đã gửi yêu cầu, chờ hệ thống đào tạo" : h.enrollment_state === "waiting_payment" ? "chờ đủ điều kiện thanh toán" : h.enrollment_state}.`);
  } else out.miss("Chưa có hồ sơ bàn giao");
  const cons = contactsOf(b, o.customer_id);
  if (cons.length) lines.push(`Liên hệ: ${cons.map((c) => `${c.display_name}${c.title ? ` (${c.title})` : ""}`).join(", ")}.`);
  for (const l of lines) out.say(l, ids);
  out.propose({ kind: "summary_draft", title: `Brief bàn giao ${o.code}`, target_type: "opportunity", target_id: o.id, channel: null, body: lines.join("\n"), due_at: null, reason: "Soạn brief bàn giao từ dữ liệu đã chốt; CSKH xác nhận khi nhận", needs_confirmation: ["Nội dung brief", "Người nhận bàn giao"], source_ids: ids });
  return out.build("complete");
}

// ---------------------------------------------------------------- Phân loại lead

export const TRIAGE_VERSION = "triage-rules-1";

const TRIAGE_RULES: { group: string; match: (p: ProductRec) => boolean; keywords: string[] }[] = [
  { group: "Coaching AI doanh nghiệp", match: (p) => p.kind === "coaching", keywords: ["coaching", "coach", "ban giam doc", "doi ngu quan ly", "chuan hoa quy trinh", "dao tao doi ngu", "quan ly cap cao"] },
  { group: "Workshop AI", match: (p) => /workshop/i.test(p.name), keywords: ["workshop", "1 ngay", "mot ngay", "dao tao tai cho", "buoi dao tao", "noi bo 1"] },
  { group: "Triển khai AI Agent", match: (p) => /agent/i.test(p.name), keywords: ["agent", "tu dong hoa", "chatbot", "bao cao tu dong", "tich hop he thong", "tro ly ao"] },
  { group: "Khoá 10X Sales", match: (p) => /10x/i.test(p.name) || /10X/.test(p.sku), keywords: ["10x", "chot sale", "ky nang ban", "doi ban hang", "ban hang online", "chot don", "ky nang chot"] },
  { group: "Cộng đồng doanh nhân", match: (p) => p.kind === "membership", keywords: ["cong dong", "gia han", "thanh vien", "hoi vien"] },
  { group: "Khoá Ứng dụng AI cho chủ doanh nghiệp", match: (p) => /chủ doanh nghiệp|AI-CDN/i.test(`${p.name} ${p.sku}`), keywords: ["ai cho chu", "chu doanh nghiep", "chu shop", "viet noi dung", "cua hang", "spa", "my pham", "hoc ai", "ung dung ai", "khoa ai", "dung ai", "thoi trang"] }
];

export interface TriageResult {
  lead_id: string;
  version: string;
  need: string;
  product_group: string;
  product_id: string | null;
  reason: string;
  budget: "Chưa xác định";
  decision_authority: "Chưa xác định";
  declared: Record<string, string>;
  matched: string[];
  status: "classified" | "ambiguous" | "insufficient";
}

/** Phân loại theo quy tắc: chỉ dựa vào nội dung form + danh mục sản phẩm; KHÔNG suy luận ngân sách/quyền quyết định. */
export function triageLead(l: Pick<LeadRec, "id" | "need" | "product_interest" | "product_name" | "qualification">, products: ProductRec[]): TriageResult {
  const base = { lead_id: l.id, version: TRIAGE_VERSION, budget: "Chưa xác định" as const, decision_authority: "Chưa xác định" as const, declared: {} as Record<string, string> };
  const role = l.qualification?.decision_role;
  if (typeof role === "string" && role && role !== "unknown") base.declared.decision_role = `Khách tự khai: ${ROLE_LABEL[role] ?? role} (chưa xác minh)`;
  const needText = l.need && !suspicious(l.need) ? l.need.trim() : null;
  if (l.product_interest) {
    const p = products.find((x) => x.id === l.product_interest);
    return { ...base, need: needText ?? "Chưa xác định", product_group: p?.name ?? l.product_name ?? "Chưa xác định", product_id: p?.id ?? l.product_interest, reason: "Khách chọn sản phẩm trên form đăng ký", matched: ["product_interest"], status: p || l.product_name ? "classified" : "insufficient" };
  }
  if (!needText) return { ...base, need: "Chưa xác định", product_group: "Chưa xác định", product_id: null, reason: "Form chưa có nội dung nhu cầu hoặc sản phẩm quan tâm", matched: [], status: "insufficient" };
  const f = fold(needText);
  const scored = TRIAGE_RULES.map((r) => ({ r, hits: r.keywords.filter((k) => f.includes(k)) })).filter((x) => x.hits.length);
  if (!scored.length) return { ...base, need: needText, product_group: "Chưa xác định", product_id: null, reason: "Nội dung nhu cầu chưa khớp nhóm sản phẩm nào trong danh mục", matched: [], status: "insufficient" };
  scored.sort((a, b) => b.hits.length - a.hits.length);
  if (scored.length > 1 && scored[0].hits.length === scored[1].hits.length) {
    return { ...base, need: needText, product_group: "Chưa xác định", product_id: null, reason: `Nhu cầu khớp nhiều nhóm (${scored.map((x) => x.r.group).join(", ")}); cần sales xác minh`, matched: scored.flatMap((x) => x.hits), status: "ambiguous" };
  }
  const best = scored[0];
  const p = products.find(best.r.match) ?? null;
  return { ...base, need: needText, product_group: p?.name ?? best.r.group, product_id: p?.id ?? null, reason: `Nội dung nhu cầu có từ khoá: ${best.hits.join(", ")}`, matched: best.hits, status: "classified" };
}

export function leadTriage(b: AiBundle, out: OutputBuilder, l: LeadRec | null) {
  if (!l) {
    out.miss("Cần chỉ rõ lead (ví dụ LD-103) trong phạm vi bạn được xem");
    return out.build("insufficient_data");
  }
  const id = srcLead(out, l);
  const r = triageLead(l, b.products);
  const pid = r.product_id ? out.source("product", r.product_id, r.product_group, null) : null;
  const ids = pid ? [id, pid] : [id];
  out.say(`${l.code}: nhu cầu ${r.need === "Chưa xác định" ? "chưa xác định" : `“${r.need}”`}; nhóm sản phẩm: ${r.product_group}. Lý do: ${r.reason}.`, ids);
  out.say(`Ngân sách: ${r.budget}; quyền quyết định: ${r.decision_authority} (AI không suy luận hai mục này).${r.declared.decision_role ? ` ${r.declared.decision_role}.` : ""}`, [id]);
  if (r.status !== "classified") out.miss(r.reason);
  out.propose({ kind: "note_draft", title: `Phân loại ${l.code} (${TRIAGE_VERSION})`, target_type: "lead", target_id: l.id, channel: null, body: [`Nhu cầu: ${r.need}`, `Nhóm sản phẩm: ${r.product_group}`, `Lý do: ${r.reason}`, `Ngân sách: ${r.budget}`, `Quyền quyết định: ${r.decision_authority}`, `Phiên bản phân loại: ${r.version}`].join("\n"), due_at: null, reason: "Phân loại theo nội dung form và danh mục sản phẩm; sales xác nhận trước khi cập nhật CRM", needs_confirmation: ["Kết quả phân loại"], source_ids: ids });
  return out.build(r.status === "insufficient" ? "insufficient_data" : "complete");
}
