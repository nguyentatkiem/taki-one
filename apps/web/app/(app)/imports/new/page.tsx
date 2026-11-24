"use client";
/**
 * M05 Nạp tài liệu và chọn nguồn: tệp (PDF/DOCX/TXT/Markdown/ảnh) hoặc URL trong danh sách được phép; chủ sở hữu, mức bảo mật, đích xử lý.
 * "Kiểm tra trước khi nạp": kiểm phía trình duyệt (đuôi, kích thước, SHA-256) rồi xác nhận; máy chủ quét lại theo byte (MIME/mã độc)
 * và chặn URL nội bộ/chuyển hướng trước truy cập. Tải lên KHÔNG có nghĩa đã phát hành: chỉ tạo bản nháp chờ kiểm tra.
 */
import * as React from "react";
import Link from "next/link";
import { CheckCircle2, Circle, FileText, FileUp, Link2, ShieldCheck } from "lucide-react";
import { Button, Card, Field, Input, Modal, Notice, Select, StatusBadge, useToast } from "@taki/design-system";
import { CLASSIFICATION } from "@taki/contracts";
import { ApiState, PageHeader } from "@/components/page";
import { DemoDataBadge, MemberPicker, NotConnected, type MemberLite } from "@/components/common";
import { fileToBase64, ImportStateChip, shortHash, StepTrack, textToBase64, type ImportItem, KhoTabs } from "@/components/g1-shared";
import { api, useAction, useApi, type ApiError } from "@/lib/api";
import { fileSize } from "@/lib/format";
import { useOnline } from "@/lib/realtime";
import { useSession } from "@/lib/session";

interface Options { can_create: boolean; reason: string | null; spaces: { id: string; code: string; name: string; default_classification: string }[]; url_allowlist: string[]; max_file_mb: number; accepted: { ext: string; mime: string }[]; default_checker: { id: string; display_name: string } | null; ocr_connected: boolean; ocr_note: string }
interface Picked { name: string; size: number; mime: string; base64: string; sha256: string; sample?: string }

const SAMPLES: { key: string; label: string; file: string; mime: string; text: string }[] = [
  { key: "ok", label: "Hướng dẫn mẫu hợp lệ (Markdown)", file: "huong-dan-mau.md", mime: "text/markdown", text: "# Hướng dẫn tiếp nhận yêu cầu bảo lưu (mẫu minh hoạ)\n\n## §1 Tiếp nhận\nCSKH ghi nhận yêu cầu bảo lưu và người phụ trách.\n\n## §2 Thời hạn\nChưa có thời hạn được duyệt; ghi \"Chưa xác nhận\" cho tới khi chủ sở hữu quyết định.\n" },
  { key: "ocr", label: "Bản scan có ô thiếu (OCR mô phỏng)", file: "bang-phi-scan.md", mime: "text/markdown", text: "# Bảng phí dịch vụ (bản scan minh hoạ)\n\n<!-- trang 2 -->\n## §1 Phí bảo lưu\nMức phí: [[THIẾU: Mức phí bảo lưu | trang 2 | 40,220,180,30]]\n" },
  { key: "eicar", label: "Tệp kiểm thử mã độc EICAR (mô phỏng)", file: "tep-nghi-van.txt", mime: "text/plain", text: "X5O!P%@AP[4\\PZX54(P^)7CC)7}$EICAR-STANDARD-ANTIVIRUS-TEST-FILE!$H+H*" }
];

async function sha256Hex(b64: string): Promise<string> {
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  const d = await crypto.subtle.digest("SHA-256", bytes);
  return `sha256:${[...new Uint8Array(d)].map((x) => x.toString(16).padStart(2, "0")).join("")}`;
}

function CheckItem({ ok, title, hint }: { ok: boolean; title: string; hint: React.ReactNode }) {
  return (
    <li className="flex gap-3 border-b border-border py-4 last:border-0">
      {ok ? <CheckCircle2 className="mt-0.5 h-5 w-5 shrink-0 text-success" aria-hidden /> : <Circle className="mt-0.5 h-5 w-5 shrink-0 text-primary" aria-hidden />}
      <div>
        <p className="font-bold text-navy">{title}<span className="sr-only">{ok ? ": đạt" : ": chưa đạt"}</span></p>
        <p className="text-sm text-muted">{hint}</p>
      </div>
    </li>
  );
}

export default function ImportNewPage() {
  const toast = useToast();
  const online = useOnline();
  const { me } = useSession();
  const opts = useApi<Options>("/imports/options");
  const [name, setName] = React.useState("");
  const [kind, setKind] = React.useState<"upload" | "url">("upload");
  const [owner, setOwner] = React.useState<MemberLite | null>(null);
  const [classification, setClassification] = React.useState("internal");
  const [space, setSpace] = React.useState("");
  const [url, setUrl] = React.useState("");
  const [picked, setPicked] = React.useState<Picked | null>(null);
  const [fileErr, setFileErr] = React.useState<string | null>(null);
  const [drag, setDrag] = React.useState(false);
  const [confirm, setConfirm] = React.useState(false);
  const [result, setResult] = React.useState<{ ok: true; item: ImportItem } | { ok: false; err: ApiError } | null>(null);
  const fileRef = React.useRef<HTMLInputElement>(null);

  React.useEffect(() => {
    if (me && !owner) setOwner({ id: me.id, display_name: me.display_name, full_name: me.full_name, title: me.title ?? null });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [me]);
  React.useEffect(() => {
    if (opts.data && !space && opts.data.spaces[0]) { setSpace(opts.data.spaces[0].id); setClassification(opts.data.spaces[0].default_classification); }
  }, [opts.data, space]);

  const accept = (opts.data?.accepted ?? []).map((a) => `.${a.ext}`).join(",");
  const take = async (file: File) => {
    setFileErr(null);
    setResult(null);
    const ext = file.name.split(".").pop()?.toLowerCase() ?? "";
    const max = (opts.data?.max_file_mb ?? 20) * 1024 * 1024;
    if (!(opts.data?.accepted ?? []).some((a) => a.ext === ext || (ext === "jpeg" && a.ext === "jpg"))) setFileErr(`Đuôi .${ext || "?"} không nằm trong danh sách nhận; máy chủ vẫn sẽ cách ly nếu bạn cố nạp`);
    if (file.size > max) { setFileErr(`Tệp ${fileSize(file.size)} vượt giới hạn ${opts.data?.max_file_mb ?? 20} MB`); return; }
    const base64 = await fileToBase64(file);
    setPicked({ name: file.name, size: file.size, mime: file.type, base64, sha256: await sha256Hex(base64) });
    if (!name) setName(file.name.replace(/\.[a-z0-9]+$/i, ""));
  };
  const takeSample = async (key: string) => {
    const s = SAMPLES.find((x) => x.key === key);
    if (!s) return;
    setFileErr(null);
    setResult(null);
    const base64 = textToBase64(s.text);
    setPicked({ name: s.file, size: new TextEncoder().encode(s.text).length, mime: s.mime, base64, sha256: await sha256Hex(base64), sample: s.label });
    setName(s.label);
  };

  const submit = useAction(async (key: string) => {
    const base = { classification, owner_id: owner!.id, space_id: space, ...(name.trim().length >= 3 ? { name: name.trim() } : {}) };
    if (kind === "url") return api.post<{ import: ImportItem }>("/imports/url", { url: url.trim(), ...base }, key);
    // Trình duyệt không biết kiểu thì không khai báo; máy chủ nhận diện theo byte
    return api.post<{ import: ImportItem }>("/imports", { source_kind: "upload", file_name: picked!.name, ...(picked!.mime ? { declared_mime: picked!.mime } : {}), content_base64: picked!.base64, ...base }, key);
  }, { silent: true });

  const run = async () => {
    const r = await submit.run();
    setConfirm(false);
    if (r) {
      setResult({ ok: true, item: r.data.import });
      toast.push({ tone: "success", title: `Đã tiếp nhận ${r.data.import.code}`, detail: "Đang xử lý ở vùng nháp; chưa phát hành" });
    }
  };
  React.useEffect(() => {
    if (submit.error) setResult({ ok: false, err: submit.error });
  }, [submit.error]);

  const spaceRow = opts.data?.spaces.find((s) => s.id === space);
  const restricted = classification === "restricted" || classification === "secret";
  const sourceOk = Boolean(owner) && (kind === "upload" ? Boolean(picked) : url.trim().length > 8);
  const scopeOk = Boolean(space && classification);
  const precheckOk = kind === "upload" ? Boolean(picked) && !fileErr?.includes("vượt") : (() => { try { const u = new URL(url.trim()); return ["http:", "https:"].includes(u.protocol); } catch { return false; } })();
  const blocked = !opts.data?.can_create ? opts.data?.reason ?? "Không có quyền nạp" : !online ? "Đang ngoại tuyến: không gửi tệp khi mất mạng" : !owner ? "Chọn chủ sở hữu" : !space ? "Chọn không gian" : kind === "upload" && !picked ? "Chọn tệp hoặc tệp mẫu" : kind === "url" && !precheckOk ? "Nhập URL http/https hợp lệ" : null;

  return (
    <>
      <PageHeader code="M05" title="Nạp tài liệu và chọn nguồn" subtitle="Tệp · Theo quyền được cấp" badges={picked?.sample ? <DemoDataBadge /> : null} actions={
        <Button variant="primary" size="lg" className="w-full md:w-auto" icon={<ShieldCheck className="h-4 w-4" />} disabledReason={blocked} onClick={() => setConfirm(true)}>Kiểm tra trước khi nạp</Button>
      } />
      <KhoTabs />
      <ApiState state={opts}>
        {(o) => (
          <div className="grid grid-cols-1 gap-5 lg:grid-cols-[1fr_380px]">
            <Card title="Thông tin cần xác nhận">
              {!o.can_create ? <Notice tone="warning" title="Bạn chưa có quyền nạp nguồn" className="mb-4">{o.reason}</Notice> : null}
              <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
                <Field label="Tên đợt nạp" htmlFor="imp-name" hint="Mã IMP-xxx cấp khi tiếp nhận">
                  <Input id="imp-name" value={name} onChange={(e) => setName(e.target.value)} placeholder="Ví dụ: Hướng dẫn bảo lưu" />
                </Field>
                <Field label="Nguồn" htmlFor="imp-kind">
                  <Select id="imp-kind" value={kind} onChange={(e) => { setKind(e.target.value as "upload" | "url"); setResult(null); }}>
                    <option value="upload">Tệp PDF/DOCX/TXT/Markdown/ảnh có quyền sử dụng</option>
                    <option value="url">URL trong danh sách được phép</option>
                  </Select>
                </Field>
                <Field label="Chủ sở hữu" htmlFor="imp-owner" required>
                  <MemberPicker id="imp-owner" label="Chủ sở hữu" value={owner} onChange={setOwner} />
                </Field>
                <Field label="Mức bảo mật" htmlFor="imp-class" required>
                  <Select id="imp-class" value={classification} onChange={(e) => setClassification(e.target.value)}>
                    {Object.entries(CLASSIFICATION).map(([k, v]) => <option key={k} value={k}>{v.label} · chưa chia sẻ</option>)}
                  </Select>
                </Field>
                <Field label="Đích xử lý" htmlFor="imp-space" hint="Vùng nháp chờ kiểm tra, chưa phát hành">
                  <Select id="imp-space" value={space} onChange={(e) => setSpace(e.target.value)}>
                    {o.spaces.map((s) => <option key={s.id} value={s.id}>Vùng nháp · {s.name}</option>)}
                  </Select>
                </Field>
                <Field label="Quy tắc trùng" htmlFor="imp-dedupe">
                  <Input id="imp-dedupe" value="So hash và định danh nguồn" readOnly aria-readonly />
                </Field>
              </div>

              {kind === "upload" ? (
                <div className="mt-6">
                  <div
                    onDragOver={(e) => { e.preventDefault(); setDrag(true); }}
                    onDragLeave={() => setDrag(false)}
                    onDrop={(e) => { e.preventDefault(); setDrag(false); const f = e.dataTransfer.files?.[0]; if (f) void take(f); }}
                    className={`flex flex-col items-center justify-center gap-3 rounded-lg border-2 border-dashed px-4 py-10 text-center ${drag ? "border-primary bg-primary-soft" : "border-border bg-subtle"}`}
                  >
                    <FileText className="h-10 w-10 text-primary" aria-hidden />
                    <p className="text-[15px] text-muted">Kéo thả tệp hoặc chọn nguồn được phép</p>
                    <input ref={fileRef} type="file" accept={accept} className="sr-only" id="imp-file" onChange={(e) => { const f = e.target.files?.[0]; if (f) void take(f); e.target.value = ""; }} />
                    <Button icon={<FileUp className="h-4 w-4" />} onClick={() => fileRef.current?.click()}>Chọn tệp từ máy</Button>
                    <p className="text-xs text-muted">Nhận: {o.accepted.map((a) => a.ext.toUpperCase()).join(", ")} · tối đa {o.max_file_mb} MB</p>
                  </div>
                  <div className="mt-4 flex flex-wrap items-center gap-2">
                    <label htmlFor="imp-sample" className="text-sm font-semibold text-navy">Chọn tệp mẫu</label>
                    <Select id="imp-sample" className="w-auto" value="" onChange={(e) => void takeSample(e.target.value)}>
                      <option value="">Chọn một tệp mẫu (dữ liệu mô phỏng)</option>
                      {SAMPLES.map((s) => <option key={s.key} value={s.key}>{s.label}</option>)}
                    </Select>
                  </div>
                  {picked ? (
                    <div className="mt-4 rounded-lg border border-border px-4 py-3 text-sm">
                      <p className="font-semibold text-navy">{picked.name}</p>
                      <p className="text-muted">{fileSize(picked.size)} · khai báo {picked.mime || "không rõ (máy chủ nhận diện theo byte)"} · SHA-256 {shortHash(picked.sha256)}</p>
                    </div>
                  ) : null}
                  {fileErr ? <Notice tone="warning" className="mt-3">{fileErr}</Notice> : null}
                </div>
              ) : (
                <div className="mt-6 space-y-3">
                  <Field label="URL" htmlFor="imp-url" required hint="Chỉ http/https, cổng 80/443, host trong danh sách được phép; không localhost hay IP nội bộ">
                    <Input id="imp-url" value={url} onChange={(e) => setUrl(e.target.value)} placeholder="https://docs.taki.demo/huong-dan-tu-van" inputMode="url" />
                  </Field>
                  <div className="flex flex-wrap items-center gap-2 text-sm">
                    <span className="text-muted">Host được phép:</span>
                    {o.url_allowlist.length ? o.url_allowlist.map((h) => <StatusBadge key={h} tone="neutral">{h}</StatusBadge>) : <span className="text-warning">Chưa cấu hình host nào</span>}
                  </div>
                  <NotConnected what="Truy cập web" sandbox reason="Bản demo dùng trang web mô phỏng trong ứng dụng; không gọi mạng thật. Mọi bước chuyển hướng được kiểm lại IP." />
                </div>
              )}

              {result ? (
                <div className="mt-6">
                  {result.ok ? (
                    <Notice tone="success" title={`${result.item.code} đã tiếp nhận vào vùng nháp`}>
                      <div className="mt-2 space-y-2">
                        <div className="flex items-center gap-2"><ImportStateChip state={result.item.state} /><span className="text-sm">Chưa phát hành, chưa dùng trả lời AI</span></div>
                        <StepTrack steps={result.item.steps} compact />
                        <Link href={`/imports?open=${result.item.id}`} className="inline-block font-semibold text-primary hover:underline">Theo dõi xử lý ở M06</Link>
                      </div>
                    </Notice>
                  ) : (
                    <Notice tone="danger" title={result.err.code === "FILE_REJECTED" ? "Tệp bị cách ly" : result.err.code === "URL_BLOCKED" ? "URL bị chặn trước khi truy cập" : result.err.message}>
                      <p className="text-sm">{result.err.message}</p>
                      <p className="mt-1 text-xs">Mã {result.err.code}{result.err.requestId ? ` · Yêu cầu ${result.err.requestId}` : ""}</p>
                      {result.err.details?.import_id ? <Link href={`/imports?open=${String(result.err.details.import_id)}`} className="mt-1 inline-block font-semibold text-primary hover:underline">Xem đợt {String(result.err.details.import_code ?? "")} ở M06</Link> : null}
                    </Notice>
                  )}
                </div>
              ) : null}
            </Card>

            <Card title="Kiểm tra trước khi tiếp tục">
              <ul>
                <CheckItem ok={sourceOk} title="Nguồn và chủ sở hữu" hint={owner ? `Có người chịu trách nhiệm: ${owner.display_name}` : "Chọn người chịu trách nhiệm"} />
                <CheckItem ok={scopeOk} title="Phạm vi nội dung" hint={restricted ? "Không tự mở rộng quyền: mức Hạn chế/Mật chỉ người tạo, chủ sở hữu, người kiểm tra đọc được" : `Không tự mở rộng quyền: đọc theo không gian ${spaceRow?.name ?? ""}`} />
                <CheckItem ok={true} title="Phiên bản" hint="Mọi thay đổi có lịch sử: tạo tài liệu mới ở bản nháp v1; bản gốc và bản trích xuất lưu riêng" />
                <CheckItem ok={precheckOk && !fileErr} title="Quyết định" hint={kind === "upload" ? "Đúng quyền và đúng bản: máy chủ quét lại kiểu tệp theo byte, mã độc, kích thước; lỗi thì cách ly" : "Đúng quyền và đúng bản: kiểm allowlist, DNS và IP ở mỗi bước chuyển hướng trước khi tải"} />
              </ul>
              <p className="mt-3 text-xs text-muted">{o.ocr_note}</p>
            </Card>
          </div>
        )}
      </ApiState>

      <Modal open={confirm} onClose={() => setConfirm(false)} title="Xác nhận nạp vào vùng nháp" size="md" footer={
        <div className="flex justify-end gap-2">
          <Button onClick={() => setConfirm(false)}>Huỷ</Button>
          <Button variant="primary" loading={submit.pending} disabledReason={blocked} onClick={run} icon={kind === "url" ? <Link2 className="h-4 w-4" /> : <FileUp className="h-4 w-4" />}>Nạp vào vùng nháp</Button>
        </div>
      }>
        <dl className="divide-y divide-border rounded-lg border border-border text-sm">
          {[
            ["Nguồn", kind === "url" ? url.trim() : picked ? `${picked.name} (${fileSize(picked.size)})` : ""],
            ...(kind === "upload" && picked ? [["SHA-256", shortHash(picked.sha256)]] : []),
            ["Chủ sở hữu", owner?.display_name ?? ""],
            ["Mức bảo mật", CLASSIFICATION[classification]?.label ?? classification],
            ["Đích", `Vùng nháp · ${spaceRow?.name ?? ""}`],
            ["Sau khi nạp", "Bản nháp chờ kiểm tra; không phát hành, không lập chỉ mục"]
          ].map(([k, v]) => (
            <div key={k} className="grid grid-cols-[130px_1fr] gap-3 px-4 py-2.5">
              <dt className="text-muted">{k}</dt>
              <dd className="font-semibold text-navy [overflow-wrap:anywhere]">{v}</dd>
            </div>
          ))}
        </dl>
      </Modal>
    </>
  );
}
