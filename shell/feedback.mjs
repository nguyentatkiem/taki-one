/**
 * Vòng góp ý (feedback loop) cho mọi trang con của 9 hệ và các trang của vỏ.
 * Mỗi góp ý gắn đúng hệ + đường dẫn trang con; đi qua các trạng thái Mới → Đang xử lý → Đã xử lý → Đã kiểm (đóng vòng),
 * hoặc Không xử lý. Mọi lần đổi trạng thái ghi lịch sử (ai, lúc nào, ghi chú).
 */
import { join } from "node:path";
import { newId, readJsonFile, writeJsonFile } from "./store.mjs";

export const FB_KINDS = { bug: "Lỗi", idea: "Đề xuất", data: "Số liệu sai", ux: "Khó dùng", praise: "Khen" };
export const FB_STATUS = { new: "Mới", doing: "Đang xử lý", done: "Đã xử lý", verified: "Đã kiểm", wontfix: "Không xử lý" };
const NEXT = { new: ["doing", "wontfix"], doing: ["done", "wontfix"], done: ["verified", "doing"], verified: [], wontfix: ["new"] };

export function createFeedback({ dataDir }) {
  const FILE = join(dataDir, "feedback.json");
  const load = () => readJsonFile(FILE, []);
  const save = (v) => writeJsonFile(FILE, v);

  function add(user, b) {
    const kind = FB_KINDS[b.kind] ? b.kind : null;
    const rating = Number.isInteger(b.rating) && b.rating >= 1 && b.rating <= 5 ? b.rating : null;
    const text = String(b.text ?? "").trim().slice(0, 3000);
    const module = String(b.module ?? "shell").slice(0, 40);
    const path = String(b.path ?? "/").slice(0, 300);
    if (!kind) throw Object.assign(new Error("Chọn loại góp ý"), { status: 400 });
    if (!rating && text.length < 5) throw Object.assign(new Error("Chấm điểm hoặc ghi nội dung góp ý (ít nhất 5 ký tự)"), { status: 400 });
    const all = load();
    const it = { id: newId("fb"), module, path, pageTitle: String(b.pageTitle ?? "").slice(0, 160), kind, rating, text, by: user.name || user.email, byEmail: user.email, at: new Date().toISOString(), status: "new", history: [] };
    all.push(it);
    save(all);
    return it;
  }

  function move(user, id, status, note) {
    const all = load();
    const it = all.find((x) => x.id === id);
    if (!it) throw Object.assign(new Error("Không thấy góp ý"), { status: 404 });
    if (!NEXT[it.status]?.includes(status)) throw Object.assign(new Error(`Không chuyển được từ "${FB_STATUS[it.status]}" sang "${FB_STATUS[status] ?? status}"`), { status: 400 });
    if ((status === "done" || status === "wontfix") && !String(note ?? "").trim()) throw Object.assign(new Error("Ghi chú cách đã xử lý (hoặc lý do không xử lý)"), { status: 400 });
    it.history.push({ from: it.status, to: status, by: user.name || user.email, at: new Date().toISOString(), note: String(note ?? "").trim().slice(0, 1000) || null });
    it.status = status;
    save(all);
    return it;
  }

  function list() { return load().slice().reverse(); }

  /** Thống kê theo hệ và theo trang con: số góp ý, điểm trung bình, số mở, thời gian đóng vòng trung bình. */
  function stats() {
    const all = load();
    const open = (x) => ["new", "doing", "done"].includes(x.status);
    const closeDays = all.filter((x) => x.status === "verified").map((x) => (Date.parse(x.history.at(-1).at) - Date.parse(x.at)) / 864e5);
    const byPage = new Map();
    for (const x of all) {
      const k = `${x.module}|${x.path.split("?")[0]}`;
      const g = byPage.get(k) ?? { module: x.module, path: x.path.split("?")[0], title: x.pageTitle, n: 0, open: 0, ratings: [] };
      g.n++; if (open(x)) g.open++; if (x.rating) g.ratings.push(x.rating); if (x.pageTitle) g.title = x.pageTitle;
      byPage.set(k, g);
    }
    const ratings = all.filter((x) => x.rating).map((x) => x.rating);
    return {
      total: all.length,
      byStatus: Object.fromEntries(Object.keys(FB_STATUS).map((s) => [s, all.filter((x) => x.status === s).length])),
      avgRating: ratings.length ? Math.round((ratings.reduce((a, b) => a + b, 0) / ratings.length) * 10) / 10 : null,
      avgCloseDays: closeDays.length ? Math.round((closeDays.reduce((a, b) => a + b, 0) / closeDays.length) * 10) / 10 : null,
      pages: [...byPage.values()].map((g) => ({ ...g, avg: g.ratings.length ? Math.round((g.ratings.reduce((a, b) => a + b, 0) / g.ratings.length) * 10) / 10 : null, ratings: undefined })).sort((a, b) => b.open - a.open || b.n - a.n)
    };
  }

  return { add, move, list, stats };
}
