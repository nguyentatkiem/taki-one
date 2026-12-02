// AI qua dịch vụ: gọi Claude bằng SDK chính thức. Khóa API chỉ nằm ở máy chủ, không bao giờ xuống trình duyệt.
// Máy khách chỉ gửi nội dung người dùng đang có quyền đọc; kết quả luôn là BẢN NHÁP chờ người dùng duyệt trước khi ghi.
import Anthropic from '@anthropic-ai/sdk';

export type AiTask = 'summarize' | 'rewrite' | 'translate' | 'checklist' | 'extract_tasks' | 'image_steps' | 'ask';

export interface AiRequest {
  task: AiTask;
  text?: string;
  question?: string;
  targetLang?: string;
  tone?: string;
  members?: string[];
  today?: string;
  sources?: { n: number; title: string; text: string }[];
  image?: { mediaType: 'image/png' | 'image/jpeg' | 'image/gif' | 'image/webp'; base64: string };
}

export interface AiResult {
  status: 'ok' | 'insufficient' | 'refused' | 'error';
  draft?: string;
  items?: { title: string; assignee: string | null; due: string | null; evidence: string }[];
  citations?: number[];
  model?: string;
  message?: string;
}

export const AI_MODEL = 'claude-opus-5-5';

const SYSTEM = `Bạn là trợ lý soạn thảo của TAKI ONE NOTE, làm việc bằng tiếng Việt (trừ khi được yêu cầu dịch).
Chỉ dùng nội dung được cung cấp trong yêu cầu. Không bịa tên người, ngày, số liệu.
Kết quả của bạn là bản nháp; người dùng sẽ xem và duyệt trước khi ghi vào tài liệu.`;

const SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['status', 'draft', 'items', 'citations'],
  properties: {
    status: { type: 'string', enum: ['ok', 'insufficient'] },
    draft: { type: 'string' },
    items: {
      type: 'array',
      items: {
        type: 'object', additionalProperties: false, required: ['title', 'assignee', 'due', 'evidence'],
        properties: { title: { type: 'string' }, assignee: { type: ['string', 'null'] }, due: { type: ['string', 'null'] }, evidence: { type: 'string' } },
      },
    },
    citations: { type: 'array', items: { type: 'integer' } },
  },
} as const;

function instruction(r: AiRequest): string {
  const doc = r.text ? `\n\n<tai_lieu>\n${r.text}\n</tai_lieu>` : '';
  switch (r.task) {
    case 'summarize': return `Tóm tắt tài liệu dưới đây trong 3–6 gạch đầu dòng ngắn, giữ thuật ngữ gốc. Đặt kết quả vào "draft". "items" và "citations" để mảng rỗng.${doc}`;
    case 'rewrite': return `Viết lại tài liệu dưới đây cho ${r.tone ?? 'rõ ràng, ngắn gọn, chuyên nghiệp'}, giữ nguyên ý và các mục. Trả bản viết lại dạng Markdown trong "draft".${doc}`;
    case 'translate': return `Dịch tài liệu dưới đây sang ${r.targetLang ?? 'tiếng Anh'}, giữ định dạng Markdown, tên riêng và mã. Trả bản dịch trong "draft".${doc}`;
    case 'checklist': return `Chuyển tài liệu dưới đây thành checklist các bước có thể kiểm tra được. Mỗi bước một dòng bắt đầu bằng "- [ ] " trong "draft".${doc}`;
    case 'extract_tasks': return `Trích các đầu việc cần làm từ biên bản dưới đây vào "items".
Quy tắc: "assignee" chỉ điền khi văn bản nêu rõ người phụ trách và người đó có trong danh sách thành viên: ${JSON.stringify(r.members ?? [])}; nếu không, để null.
"due" chỉ điền (dạng YYYY-MM-DD, hôm nay là ${r.today ?? new Date().toISOString().slice(0, 10)}) khi văn bản nêu rõ hạn; nếu không, để null.
"evidence" là câu gốc trong văn bản làm căn cứ. Không thêm việc không có trong văn bản. "draft" là một câu tóm tắt số việc tìm được.${doc}`;
    case 'image_steps': return `Ảnh chụp màn hình đi kèm. Viết hướng dẫn từng bước người dùng cần làm trên màn hình này, đánh số, trong "draft". Chỉ mô tả những gì nhìn thấy trong ảnh; thứ không đọc được thì nói là không đọc được.`;
    case 'ask': return `Trả lời câu hỏi chỉ dựa trên các nguồn được đánh số dưới đây. Ghi số nguồn đã dùng vào "citations" và chèn [n] trong câu trả lời ở "draft".
Nếu các nguồn không đủ để trả lời, đặt "status" là "insufficient" và giải thích ngắn trong "draft".

<cau_hoi>${r.question ?? ''}</cau_hoi>
${(r.sources ?? []).map((s) => `<nguon so="${s.n}" tieu_de="${s.title.replace(/"/g, "'")}">\n${s.text}\n</nguon>`).join('\n')}`;
  }
}

export function validateAiRequest(r: any): string | null {
  const tasks: AiTask[] = ['summarize', 'rewrite', 'translate', 'checklist', 'extract_tasks', 'image_steps', 'ask'];
  if (!r || !tasks.includes(r.task)) return 'task không hợp lệ';
  if (r.task === 'image_steps') { if (!r.image?.base64 || !/^image\/(png|jpeg|gif|webp)$/.test(r.image.mediaType)) return 'thiếu ảnh'; }
  else if (r.task === 'ask') { if (!r.question || !Array.isArray(r.sources)) return 'thiếu câu hỏi hoặc nguồn'; }
  else if (typeof r.text !== 'string' || !r.text.trim()) return 'thiếu nội dung';
  const size = JSON.stringify(r).length;
  if (size > 4_000_000) return 'nội dung quá lớn';
  return null;
}

type MessagesApi = Pick<Anthropic['beta']['messages'], 'create'>;

export function createAiHandler(opts: { messages?: MessagesApi; model?: string } = {}) {
  let api = opts.messages;
  const model = opts.model ?? AI_MODEL;
  return async function handle(r: AiRequest): Promise<AiResult> {
    if (!r.sources?.length && r.task === 'ask') return { status: 'insufficient', draft: 'Không có nguồn nào trong phạm vi bạn được xem để trả lời câu hỏi này.', citations: [] };
    api ??= new Anthropic().beta.messages;
    const content: Anthropic.Beta.BetaContentBlockParam[] = [];
    if (r.image) content.push({ type: 'image', source: { type: 'base64', media_type: r.image.mediaType, data: r.image.base64 } });
    content.push({ type: 'text', text: instruction(r) });
    try {
      const msg = await api.create({
        model,
        max_tokens: 16000,
        system: SYSTEM,
        messages: [{ role: 'user', content }],
        output_config: { effort: 'medium', format: { type: 'json_schema', schema: SCHEMA as any } },
        // Khi bị từ chối theo chính sách, máy chủ Anthropic tự chạy lại trên mô hình dự phòng phù hợp.
        betas: ['server-side-fallback-2026-07-01'],
        fallbacks: 'default',
      });
      if (msg.stop_reason === 'refusal') return { status: 'refused', message: 'Mô hình từ chối yêu cầu này.', model: msg.model };
      if (msg.stop_reason === 'max_tokens') return { status: 'error', message: 'Kết quả quá dài, hãy rút gọn nội dung gửi đi.', model: msg.model };
      const text = msg.content.flatMap((b) => (b.type === 'text' ? [b.text] : [])).join('');
      const parsed = JSON.parse(text) as { status: 'ok' | 'insufficient'; draft: string; items: AiResult['items']; citations: number[] };
      // Chỉ giữ trích dẫn trỏ tới nguồn thật đã gửi
      const valid = new Set((r.sources ?? []).map((s) => s.n));
      return { status: parsed.status, draft: parsed.draft, items: parsed.items ?? [], citations: (parsed.citations ?? []).filter((n) => valid.has(n)), model: msg.model };
    } catch (e) {
      if (e instanceof Anthropic.AuthenticationError) return { status: 'error', message: 'Khóa API của dịch vụ AI không hợp lệ.' };
      if (e instanceof Anthropic.RateLimitError) return { status: 'error', message: 'Dịch vụ AI đang quá tải, thử lại sau.' };
      if (e instanceof Anthropic.APIError) return { status: 'error', message: `Dịch vụ AI lỗi ${e.status ?? ''}`.trim() };
      if (e instanceof SyntaxError) return { status: 'error', message: 'Kết quả AI không đọc được.' };
      return { status: 'error', message: 'Không kết nối được dịch vụ AI.' };
    }
  };
}

/** Bật khi máy chủ có thông tin xác thực Anthropic (biến môi trường hoặc hồ sơ `ant auth login`). */
export const aiConfigured = () => !!(process.env.ANTHROPIC_API_KEY || process.env.ANTHROPIC_AUTH_TOKEN || process.env.TAKI_NOTE_AI === '1');
