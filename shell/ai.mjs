/**
 * Động cơ AI của trợ lý TAKI ONE.
 * - Có ANTHROPIC_API_KEY trong .env của taki-one → gọi Messages API (tính tiền theo token).
 * - Không có → mượn gói sub đã đăng nhập của Claude Code qua `claude -p` (chi phí thêm bằng 0).
 *   Chạy cách ly: thư mục tạm rỗng, --setting-sources "" (không nạp CLAUDE.md / hồ sơ cá nhân), --tools "" (không công cụ),
 *   --system-prompt thay toàn bộ prompt mặc định, không lưu phiên. Có CLAUDE_CODE_OAUTH_TOKEN trong .env thì dùng token đó.
 */
import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const MODEL_API = process.env.TAKI_ONE_AI_MODEL || "claude-sonnet-5-5";
const MODEL_CLI = process.env.TAKI_ONE_AI_CLI_MODEL || "sonnet";
const TIMEOUT = 90_000;
let running = 0;
const MAX_PARALLEL = 2;

export function engineName() {
  return process.env.ANTHROPIC_API_KEY ? `API (${MODEL_API})` : `Gói sub Claude (${MODEL_CLI})`;
}

/** messages: [{role:"user"|"assistant", content:string}] — trả { ok, text, ms, engine, error } */
/** Như complete nhưng gọi onDelta(text) mỗi khi có thêm chữ (chỉ đường gói sub; đường API trả một lần). */
export async function completeStream(system, messages, onDelta) {
  if (running >= MAX_PARALLEL) return { ok: false, error: "BUSY", message: "Trợ lý đang trả lời câu khác, thử lại sau vài giây." };
  running++;
  const t0 = Date.now();
  try {
    let r;
    if (process.env.ANTHROPIC_API_KEY) { r = await viaApi(system, messages); if (r.ok) onDelta(r.text); }
    else r = await viaCli(system, messages, onDelta);
    return { ...r, ms: Date.now() - t0, engine: engineName() };
  } finally { running--; }
}

export async function complete(system, messages) {
  if (running >= MAX_PARALLEL) return { ok: false, error: "BUSY", message: "Trợ lý đang trả lời câu khác, thử lại sau vài giây." };
  running++;
  const t0 = Date.now();
  try {
    const r = process.env.ANTHROPIC_API_KEY ? await viaApi(system, messages) : await viaCli(system, messages);
    return { ...r, ms: Date.now() - t0, engine: engineName() };
  } finally { running--; }
}

async function viaApi(system, messages) {
  const ctl = AbortSignal.timeout(TIMEOUT);
  const res = await fetch("https://api.anthropic.com/v1/messages", {
    method: "POST", signal: ctl,
    headers: { "content-type": "application/json", "x-api-key": process.env.ANTHROPIC_API_KEY, "anthropic-version": "2023-06-01" },
    body: JSON.stringify({ model: MODEL_API, max_tokens: 1500, system, messages })
  }).catch((e) => ({ ok: false, status: 0, _e: e }));
  if (!res.ok) return { ok: false, error: "AI_API", message: res.status ? `API trả HTTP ${res.status}` : "Không gọi được API" };
  const j = await res.json();
  return { ok: true, text: (j.content ?? []).filter((c) => c.type === "text").map((c) => c.text).join("\n").trim() };
}

function viaCli(system, messages, onDelta) {
  return new Promise((resolve) => {
    const dir = mkdtempSync(join(tmpdir(), "taki-one-ai-"));
    const sysFile = join(dir, "system.txt");
    writeFileSync(sysFile, system);
    // Hội thoại trước đó gộp thành một lượt (CLI không nhận nhiều lượt trực tiếp)
    const prior = messages.slice(0, -1).map((m) => `${m.role === "user" ? "Người dùng" : "Trợ lý"}: ${m.content}`).join("\n\n");
    const last = messages.at(-1)?.content ?? "";
    const prompt = prior ? `Hội thoại trước:\n${prior}\n\nCâu hỏi mới:\n${last}` : last;
    // Môi trường sạch: bỏ biến của phiên Claude Code/desktop cha (nếu vỏ được bật từ đó), chỉ giữ token gói sub nếu có
    const env = {};
    for (const [k, v] of Object.entries(process.env)) {
      if (k === "CLAUDE_CODE_OAUTH_TOKEN" || !(k.startsWith("CLAUDE") || k.startsWith("ANTHROPIC") || k.startsWith("TAKI_ONE"))) env[k] = v;
    }
    // Thư mục cấu hình rỗng riêng: không có thông tin tài khoản (email…) để Claude Code tự chèn vào ngữ cảnh.
    // Đã kiểm: với cấu hình mặc định, mô hình thấy email chủ tài khoản; với thư mục rỗng + token thì không thấy gì.
    mkdirSync(join(dir, "cfg"));
    env.CLAUDE_CONFIG_DIR = join(dir, "cfg");
    const bin = process.env.TAKI_ONE_CLAUDE_BIN || "claude";
    const fmt = onDelta ? ["--output-format", "stream-json", "--verbose", "--include-partial-messages"] : ["--output-format", "json"];
    const p = spawn(bin, ["-p", ...fmt, "--model", MODEL_CLI, "--setting-sources", "", "--tools", "", "--exclude-dynamic-system-prompt-sections", "--system-prompt-file", sysFile, "--no-session-persistence"], { cwd: dir, env, stdio: ["pipe", "pipe", "pipe"] });
    let out = "", err = "", buf = "", final = null;
    const timer = setTimeout(() => p.kill("SIGKILL"), TIMEOUT);
    p.stdout.on("data", (d) => {
      if (!onDelta) { out += d; return; }
      buf += d;
      let i;
      while ((i = buf.indexOf("\n")) >= 0) {
        const line = buf.slice(0, i); buf = buf.slice(i + 1);
        try {
          const j = JSON.parse(line);
          if (j.type === "stream_event" && j.event?.type === "content_block_delta" && j.event.delta?.text) onDelta(j.event.delta.text);
          else if (j.type === "result") final = j;
        } catch {}
      }
    });
    p.stderr.on("data", (d) => (err += d));
    p.on("error", () => done({ ok: false, error: "AI_CLI_MISSING", message: "Không tìm thấy lệnh claude trên máy." }));
    p.on("close", () => {
      try {
        const j = onDelta ? (final ?? JSON.parse(buf || "null")) : JSON.parse(out);
        if (j.is_error) {
          const auth = /authenticat|oauth|login/i.test(j.result ?? "");
          return done({ ok: false, error: auth ? "AI_LOGIN" : "AI_CLI", message: auth ? "Trợ lý chưa có token gói sub Claude hoặc token đã hết hạn. Mở Terminal, chạy: cd ~/projects/taki-one && zsh scripts/ai-token.sh rồi khởi động lại vỏ." : String(j.result ?? "Lỗi động cơ AI").slice(0, 200) });
        }
        done({ ok: true, text: String(j.result ?? "").trim() });
      } catch { done({ ok: false, error: "AI_CLI", message: (err || out || "Động cơ AI không trả kết quả").slice(0, 200) }); }
    });
    p.stdin.end(prompt);
    function done(v) { clearTimeout(timer); try { rmSync(dir, { recursive: true, force: true }); } catch {} resolve(v); }
  });
}
