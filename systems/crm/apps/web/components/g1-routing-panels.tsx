"use client";
/**
 * G1 · M07: lịch làm việc và phương án dự phòng, chạy mô phỏng chia lead, tải nhân viên nhận lead, hàng chờ (chia lại / phân công có lý do).
 * Kiểu dữ liệu bám response của apps/api/src/routes/modules/g1-routing.ts. Quá hạn SLA chỉ cảnh báo, không tự chuyển chủ.
 */
import * as React from "react";
import Link from "next/link";
import { CalendarClock, Play, Shuffle, UserPlus } from "lucide-react";
import { Button, Card, DataTable, EmptyState, Field, Input, KeyValue, Modal, Notice, Select, StatusBadge, Textarea, useToast, type Column, type Tone } from "@taki/design-system";
import { SOURCE_LABELS } from "@taki/contracts";
import { MemberPicker, PersonLabel, SlaBadge, StatusPill, type MemberLite } from "@/components/common";
import { ApiState, MetaBar } from "@/components/page";
import { api, ApiError, qs, useAction, useApi } from "@/lib/api";
import { useRealtime } from "@/lib/realtime";
import { dmy, timeOf } from "@/lib/format";

export interface WorkCalendarV { team_id?: string; timezone: string; days: number[]; start: string; end: string; breaks?: { start: string; end: string }[]; holidays?: string[] }
export interface TeamV { id: string; code: string; name: string; kind: string; lead: MemberLite | null; calendar?: WorkCalendarV }
export interface RuleBodyV {
  name: string;
  priority: number;
  active: boolean;
  conditions: { kind?: "b2b" | "b2c" | null; product_ids?: string[]; regions?: string[]; sources?: string[] };
  target_team_id: string;
  strategy: "weighted_round_robin" | "least_loaded";
  weights: Record<string, number>;
  duty_member_id: string | null;
  accept_minutes: number;
  first_contact_minutes: number;
  keep_existing_relationship: boolean;
}

const DAY_NAMES = ["Chủ nhật", "Thứ Hai", "Thứ Ba", "Thứ Tư", "Thứ Năm", "Thứ Sáu", "Thứ Bảy"];

/** "Thứ Hai đến Thứ Bảy" khi liên tục, nếu không thì liệt kê. */
export function daysLabel(days: number[]): string {
  const s = [...days].sort((a, b) => ((a + 6) % 7) - ((b + 6) % 7));
  if (!s.length) return "Chưa cấu hình";
  const idx = s.map((d) => (d + 6) % 7);
  const contiguous = idx.every((v, i) => i === 0 || v === idx[i - 1] + 1);
  if (contiguous && s.length > 2) return `${DAY_NAMES[s[0]]} đến ${DAY_NAMES[s[s.length - 1]]}`;
  return s.map((d) => DAY_NAMES[d]).join(", ");
}

function tzLabel(tz: string): string {
  return tz === "Asia/Ho_Chi_Minh" ? "Giờ Việt Nam (Asia/Ho_Chi_Minh)" : tz;
}

// ---------------------------------------------------------------- Lịch và phương án dự phòng

export function CalendarCard({ teams, teamId, onTeam, fallback, duty }: { teams: TeamV[]; teamId: string; onTeam: (id: string) => void; fallback: string; duty: MemberLite | null }) {
  const team = teams.find((t) => t.id === teamId) ?? teams[0];
  const cal = team?.calendar;
  return (
    <Card title="Lịch và phương án dự phòng" icon={<CalendarClock className="h-5 w-5" />}>
      <div className="space-y-4">
        <Field label="Lịch của đội" htmlFor="g1-cal-team">
          <Select id="g1-cal-team" value={team?.id ?? ""} onChange={(e) => onTeam(e.target.value)}>
            {teams.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
          </Select>
        </Field>
        {cal ? (
          <KeyValue
            items={[
              { label: "Giờ làm việc", value: `${cal.start} đến ${cal.end}` },
              { label: "Ngày", value: daysLabel(cal.days) },
              { label: "Nghỉ giữa ca", value: cal.breaks?.length ? cal.breaks.map((b) => `${b.start} đến ${b.end}`).join(", ") : "Không có" },
              { label: "Múi giờ", value: tzLabel(cal.timezone) },
              { label: "Ngày nghỉ", value: cal.holidays?.length ? cal.holidays.map((h) => dmy(h)).join(", ") : "Không có" }
            ]}
          />
        ) : (
          <p className="text-sm text-muted">Chưa có lịch cho đội này.</p>
        )}
        <p className="text-xs text-muted">Hạn nhận và liên hệ đầu chỉ đếm giờ làm việc; lead đến ngoài giờ bắt đầu tính từ khung làm việc kế tiếp. Lịch đội đồng bộ từ cấu hình doanh nghiệp.</p>
        <Notice tone="warning" title="Phương án dự phòng">
          {fallback}
          {duty ? <span className="mt-1 block">Người trực của quy tắc: <strong>{duty.display_name}</strong></span> : null}
        </Notice>
      </div>
    </Card>
  );
}

// ---------------------------------------------------------------- Mô phỏng

interface SimResult {
  owner: MemberLite | null;
  team: { id: string; name: string } | null;
  rule: { id: string; name: string | null } | null;
  reason: string;
  queued: boolean;
  queue_reason: string | null;
  duty_member: MemberLite | null;
  existing_owner: MemberLite | null;
  skipped: { member: MemberLite; why: string }[];
  accept_minutes: number;
  first_contact_minutes: number;
  accept_due_at: string | null;
  first_attempt_due_at: string | null;
  note: string;
}

export function SimulatePanel({ products, draft, draftValid }: { products: { id: string; name: string }[]; draft: RuleBodyV | null; draftValid: boolean }) {
  const [kind, setKind] = React.useState<"b2c" | "b2b">("b2c");
  const [product, setProduct] = React.useState("");
  const [region, setRegion] = React.useState("");
  const [source, setSource] = React.useState("form");
  const [useDraft, setUseDraft] = React.useState(false);
  const [res, setRes] = React.useState<SimResult | null>(null);
  const sim = useAction(async (key, body: Record<string, unknown>) => {
    void key;
    return api.post<SimResult>("/routing/simulate", body);
  });
  return (
    <Card title="Chạy mô phỏng" icon={<Play className="h-5 w-5" />} subtitle="Xem lead sẽ về ai và vì sao; không ghi phân công">
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <Field label="Loại lead" htmlFor="g1-sim-kind">
          <Select id="g1-sim-kind" value={kind} onChange={(e) => setKind(e.target.value as "b2c" | "b2b")}>
            <option value="b2c">Cá nhân (khoá học)</option>
            <option value="b2b">Doanh nghiệp</option>
          </Select>
        </Field>
        <Field label="Sản phẩm quan tâm" htmlFor="g1-sim-product">
          <Select id="g1-sim-product" value={product} onChange={(e) => setProduct(e.target.value)}>
            <option value="">Chưa xác định</option>
            {products.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
          </Select>
        </Field>
        <Field label="Địa bàn" htmlFor="g1-sim-region">
          <Input id="g1-sim-region" value={region} onChange={(e) => setRegion(e.target.value)} placeholder="Ví dụ: Hà Nội" />
        </Field>
        <Field label="Nguồn" htmlFor="g1-sim-source">
          <Select id="g1-sim-source" value={source} onChange={(e) => setSource(e.target.value)}>
            {Object.entries(SOURCE_LABELS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
          </Select>
        </Field>
      </div>
      {draft ? (
        <label className="mt-3 flex items-start gap-2 text-sm">
          <input type="checkbox" className="mt-0.5 h-4 w-4 accent-[var(--color-primary)]" checked={useDraft && draftValid} disabled={!draftValid} onChange={(e) => setUseDraft(e.target.checked)} />
          <span>
            <span className="font-medium text-navy">Dùng bản nháp quy tắc đang sửa</span>
            <span className="block text-xs text-muted">{draftValid ? "Bản nháp được xét trước các quy tắc đang hoạt động" : "Điền đủ thông tin quy tắc để mô phỏng bản nháp"}</span>
          </span>
        </label>
      ) : null}
      <div className="mt-3 flex justify-end">
        <Button variant="secondary" icon={<Play className="h-4 w-4" />} loading={sim.pending} onClick={async () => {
          const r = await sim.run({ kind, product_interest: product || null, region: region.trim() || null, source, ...(useDraft && draftValid && draft ? { rule: draft } : {}) });
          if (r) setRes(r.data);
        }}>Chạy mô phỏng</Button>
      </div>
      {res ? (
        <div className="mt-4 space-y-3 border-t border-border pt-4">
          {res.queued ? (
            <Notice tone="warning" title="Lead sẽ vào hàng chờ">
              {res.queue_reason ?? res.reason}
              {res.duty_member ? <span className="mt-1 block">Người trực: <strong>{res.duty_member.display_name}</strong></span> : null}
            </Notice>
          ) : (
            <div className="flex flex-wrap items-center gap-3">
              <PersonLabel member={res.owner} sub={res.team?.name ?? undefined} />
              <StatusBadge tone="success">Sẽ nhận lead</StatusBadge>
            </div>
          )}
          <KeyValue
            items={[
              { label: "Lý do", value: res.reason },
              { label: "Quy tắc khớp", value: res.rule?.name ?? "Không có" },
              ...(res.existing_owner ? [{ label: "Chủ quan hệ khách hàng", value: res.existing_owner.display_name }] : []),
              { label: "Hạn nhận", value: res.accept_due_at ? `${timeOf(res.accept_due_at)} ${dmy(res.accept_due_at)} (${res.accept_minutes} phút làm việc)` : "Không áp dụng" },
              { label: "Hạn liên hệ đầu", value: res.first_attempt_due_at ? `${timeOf(res.first_attempt_due_at)} ${dmy(res.first_attempt_due_at)} (${res.first_contact_minutes} phút làm việc)` : "Không áp dụng" }
            ]}
          />
          {res.skipped.length ? (
            <div>
              <p className="mb-1 text-sm font-semibold text-navy">Bị bỏ qua</p>
              <ul className="space-y-1 text-sm">
                {res.skipped.map((s, i) => <li key={`${s.member.id}-${i}`} className="flex flex-wrap gap-1.5"><span className="font-medium text-navy">{s.member.display_name}</span><span className="text-muted">{s.why}</span></li>)}
              </ul>
            </div>
          ) : null}
          <p className="text-xs text-muted">{res.note}</p>
        </div>
      ) : null}
    </Card>
  );
}

// ---------------------------------------------------------------- Tải nhân viên

interface LoadRow {
  member: MemberLite | null;
  team_id: string;
  team_name: string | null;
  open_leads: number;
  lead_capacity: number;
  free: number;
  availability: "ready" | "full" | "on_leave" | "left" | "locked" | "not_accepting";
  availability_label: string;
  on_leave: { starts_on: string; ends_on: string } | null;
  status: string;
  accepts_leads: boolean;
  assign_order: string;
  eligible: boolean;
  rules: { id: string; name: string; weight: number | null }[];
}
interface LoadResp { as_of_date: string; members: LoadRow[]; teams: { id: string; name: string; kind: string }[] }

const AVAIL_TONE: Record<LoadRow["availability"], Tone> = { ready: "success", full: "warning", on_leave: "neutral", left: "neutral", locked: "danger", not_accepting: "neutral" };

export function LoadCard() {
  const [team, setTeam] = React.useState("");
  const st = useApi<LoadResp>(`/routing/load${qs({ team: team || null })}`);
  useRealtime(["lead.assigned", "lead.updated"], () => st.reload());
  const cols: Column<LoadRow>[] = [
    { key: "member", header: "Nhân viên", cell: (r) => <PersonLabel member={r.member ? { ...r.member, on_leave: Boolean(r.on_leave) } : null} sub={r.team_name ?? undefined} size={28} /> },
    { key: "open", header: "Đang xử lý", align: "right", cell: (r) => r.open_leads },
    { key: "cap", header: "Hạn mức", align: "right", cell: (r) => r.lead_capacity },
    { key: "avail", header: "Khả dụng", cell: (r) => <span className="flex flex-col gap-0.5"><StatusPill status={r.availability} label={r.availability_label} tone={AVAIL_TONE[r.availability] === "danger" ? "danger" : AVAIL_TONE[r.availability] === "warning" ? "warning" : AVAIL_TONE[r.availability] === "success" ? "success" : "neutral"} />{r.on_leave ? <span className="text-xs text-muted">{dmy(r.on_leave.starts_on)} đến {dmy(r.on_leave.ends_on)}</span> : null}</span> },
    { key: "order", header: "Thứ phân công", cell: (r) => <span className={r.eligible ? "text-text" : "text-muted"}>{r.eligible ? "Có thể nhận" : r.assign_order}{r.rules.some((x) => x.weight !== null) ? <span className="block text-xs text-muted">Trọng số: {r.rules.filter((x) => x.weight !== null).map((x) => `${x.weight}`).join(", ")}</span> : null}</span> }
  ];
  return (
    <Card title="Tải nhân viên nhận lead" subtitle="Năng lực đã xác nhận, nghỉ phép đồng bộ từ nhân sự, hạn mức lead mở" actions={
      <label className="text-sm">
        <span className="sr-only">Lọc theo đội</span>
        <Select value={team} onChange={(e) => setTeam(e.target.value)} className="h-9 min-w-[200px]">
          <option value="">Tất cả đội được phép xem</option>
          {(st.data?.teams ?? []).map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
        </Select>
      </label>
    }>
      <ApiState state={st}>
        {(d) => (
          <div className="space-y-3">
            <MetaBar meta={st.meta} onRefresh={st.reload} label="Tải tính đến" />
            <DataTable
              caption="Tải nhân viên nhận lead"
              columns={cols}
              rows={d.members}
              rowKey={(r) => r.member?.id ?? `${r.team_id}-${r.open_leads}`}
              empty={<EmptyState title="Không có nhân viên trong phạm vi của bạn" />}
              mobileCard={(r) => (
                <div className="space-y-1.5 text-[15px]">
                  <PersonLabel member={r.member} sub={r.team_name ?? undefined} size={28} />
                  <p className="text-muted">Đang xử lý {r.open_leads} / hạn mức {r.lead_capacity}</p>
                  <StatusPill status={r.availability} label={r.availability_label} tone={AVAIL_TONE[r.availability] === "danger" ? "danger" : AVAIL_TONE[r.availability] === "warning" ? "warning" : AVAIL_TONE[r.availability] === "success" ? "success" : "neutral"} />
                  <p className="text-sm text-muted">{r.eligible ? "Có thể nhận" : r.assign_order}</p>
                </div>
              )}
            />
          </div>
        )}
      </ApiState>
    </Card>
  );
}

// ---------------------------------------------------------------- Hàng chờ

interface QueueItem {
  id: string;
  code: string;
  name: string | null;
  kind: string;
  status: string;
  status_label: string;
  queue_reason: string | null;
  duty_member: MemberLite | null;
  owner: MemberLite | null;
  team: { id: string; name: string } | null;
  product: { id: string; name: string } | null;
  received_at: string | null;
  sla: { state: string; kind: string | null; due_at: string | null };
  version: number;
  can_route: boolean;
}

export function QueueCard({ canAssign }: { canAssign: boolean }) {
  const toast = useToast();
  const st = useApi<{ unassigned: QueueItem[]; overdue: QueueItem[] }>("/routing/queue");
  useRealtime(["lead.assigned", "lead.updated"], () => st.reload());
  const [assignFor, setAssignFor] = React.useState<QueueItem | null>(null);
  const route = useAction(async (key, it: QueueItem) => api.post<{ owner_id: string | null; queued: boolean; queue_reason: string | null }>(`/leads/${encodeURIComponent(it.id)}/route`, { expected_version: it.version }, key));
  return (
    <Card title="Hàng chờ và quá hạn SLA" subtitle="Lead chưa có người phụ trách có lý do và người trực; quá hạn chỉ cảnh báo, không tự chuyển chủ">
      <ApiState state={st}>
        {(d) => (
          <div className="space-y-5">
            <MetaBar meta={st.meta} onRefresh={st.reload} label="Hàng chờ tính đến" />
            <section>
              <h3 className="mb-2 text-sm font-bold text-navy">Chưa phân công ({d.unassigned.length})</h3>
              {d.unassigned.length ? (
                <ul className="divide-y divide-border rounded-lg border border-border">
                  {d.unassigned.map((it) => (
                    <li key={it.id} className="flex flex-col gap-2 p-3 md:flex-row md:items-start md:justify-between">
                      <div className="min-w-0">
                        <Link href={`/leads/${it.id}`} className="font-semibold text-navy hover:text-primary"><span className="font-mono">{it.code}</span> · {it.name ?? "Chưa có tên"}</Link>
                        <p className="mt-0.5 text-sm text-muted">{[it.team?.name, it.product?.name, it.received_at ? `nhận ${timeOf(it.received_at)} ${dmy(it.received_at)}` : null].filter(Boolean).join(" · ")}</p>
                        <p className="mt-1 text-sm text-warning">{it.queue_reason ?? "Chưa có lý do"}</p>
                        <p className="mt-0.5 text-xs text-muted">Người trực: {it.duty_member?.display_name ?? "Chưa có"} · <StatusPill status={it.status} label={it.status_label} /></p>
                      </div>
                      <div className="flex shrink-0 flex-wrap gap-2">
                        <Button size="sm" icon={<Shuffle className="h-4 w-4" />} loading={route.pending} disabledReason={!canAssign ? "Cần quyền phân công lead" : !it.can_route ? (it.status === "needs_info" ? "Lead thiếu liên hệ hợp lệ, cần bổ sung trước" : "Không chia lại được lead này") : null} onClick={async () => {
                          const r = await route.run(it);
                          if (r) {
                            toast.push({ tone: r.data.owner_id ? "success" : "warning", title: r.data.owner_id ? `Đã chia ${it.code}` : `${it.code} vẫn ở hàng chờ`, detail: r.data.queue_reason ?? undefined });
                            st.reload();
                          }
                        }}>Chia lại</Button>
                        <Button size="sm" variant="primary" icon={<UserPlus className="h-4 w-4" />} disabledReason={!canAssign ? "Cần quyền phân công lead" : it.status === "needs_info" ? "Lead thiếu liên hệ hợp lệ, cần bổ sung trước" : null} onClick={() => setAssignFor(it)}>Phân công</Button>
                      </div>
                    </li>
                  ))}
                </ul>
              ) : (
                <EmptyState title="Không có lead chờ chia" description="Mọi lead trong phạm vi của bạn đã có người phụ trách." />
              )}
            </section>
            <section>
              <h3 className="mb-2 text-sm font-bold text-navy">Quá hạn SLA đang mở ({d.overdue.length})</h3>
              {d.overdue.length ? (
                <ul className="divide-y divide-border rounded-lg border border-border">
                  {d.overdue.map((it) => (
                    <li key={it.id} className="flex flex-col gap-1.5 p-3 md:flex-row md:items-center md:justify-between">
                      <div className="min-w-0">
                        <Link href={`/leads/${it.id}`} className="font-semibold text-navy hover:text-primary"><span className="font-mono">{it.code}</span> · {it.name ?? "Chưa có tên"}</Link>
                        <p className="text-sm text-muted">Phụ trách: {it.owner?.display_name ?? "Chưa có"} · {it.sla.kind === "accept" ? "Chưa nhận lead" : "Chưa liên hệ lần đầu"}</p>
                      </div>
                      <div className="flex flex-wrap items-center gap-2">
                        <SlaBadge state={it.sla.state} due={it.sla.due_at} />
                        <Button size="sm" disabledReason={!canAssign ? "Cần quyền phân công lead" : null} onClick={() => setAssignFor(it)}>Chuyển chủ</Button>
                      </div>
                    </li>
                  ))}
                </ul>
              ) : (
                <EmptyState title="Không có lead quá hạn" />
              )}
            </section>
          </div>
        )}
      </ApiState>
      {assignFor ? <AssignDialog item={assignFor} onClose={() => setAssignFor(null)} onDone={() => { setAssignFor(null); st.reload(); }} /> : null}
    </Card>
  );
}

function AssignDialog({ item, onClose, onDone }: { item: QueueItem; onClose: () => void; onDone: () => void }) {
  const toast = useToast();
  const [owner, setOwner] = React.useState<MemberLite[]>([]);
  const [reason, setReason] = React.useState("");
  const [err, setErr] = React.useState<ApiError | null>(null);
  const assign = useAction(async (key) => api.post(`/leads/${encodeURIComponent(item.id)}/assign`, { owner_id: owner[0]?.id, reason: reason.trim(), expected_version: item.version }, key), { silent: true });
  const blocked = !owner.length ? "Chọn người nhận" : reason.trim().length < 5 ? "Nhập lý do tối thiểu 5 ký tự" : null;
  return (
    <Modal open onClose={onClose} title={`${item.owner ? "Chuyển chủ" : "Phân công"} ${item.code}`} size="sm" footer={
      <>
        <Button onClick={onClose}>Huỷ</Button>
        <Button variant="primary" loading={assign.pending} disabledReason={blocked} onClick={async () => {
          setErr(null);
          const r = await assign.run();
          if (r) {
            toast.push({ tone: "success", title: `Đã giao ${item.code} cho ${owner[0].display_name}` });
            onDone();
          }
        }}>Xác nhận</Button>
      </>
    }>
      <div className="space-y-4">
        <Field label="Người nhận" htmlFor="g1-assign-owner" hint="Chỉ người đang nhận lead; máy chủ kiểm tra lại nghỉ phép, khoá tài khoản và hạn mức" error={assign.error?.fieldErrors?.owner_id ?? null}>
          <MemberPicker id="g1-assign-owner" label="Người nhận" value={owner} onChange={setOwner} team={item.team?.id} assignable exclude={item.owner ? [item.owner.id] : []} />
        </Field>
        <Field label="Lý do" htmlFor="g1-assign-reason" error={assign.error?.fieldErrors?.reason ?? null}>
          <Textarea id="g1-assign-reason" rows={3} value={reason} onChange={(e) => setReason(e.target.value)} />
        </Field>
        {err || assign.error ? <Notice tone="danger" title={(err ?? assign.error)!.message}>{(err ?? assign.error)!.code === "MEMBER_INACTIVE" ? "Người nhận đang nghỉ phép, đã nghỉ việc hoặc bị khoá; chọn người khác." : `Mã ${(err ?? assign.error)!.code}`}</Notice> : null}
      </div>
    </Modal>
  );
}
