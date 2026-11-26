import type { Capability } from '@tva/contracts';
import type { StepDef, WorkflowGraph } from './types';

/**
 * Năm preset agent chạy trên cùng một engine (đặc tả mục 10): không tạo năm hệ thống độc lập.
 * Preset đầu tiên tuyến tính; kiến trúc cho phép nhánh (depends_on) và bước duyệt.
 */
const step = (s: Partial<StepDef> & Pick<StepDef, 'key' | 'label' | 'action'>): StepDef => ({
  depends_on: [],
  timeout_s: 300,
  retry: { max: 2 },
  paid: false,
  capability: null,
  ...s,
});

function productionGraph(key: string, label: string, sceneAction: string, sceneCap: Capability | null): WorkflowGraph {
  return {
    key,
    version: 1,
    label,
    steps: [
      step({ key: 'brief', label: 'Phân tích brief', action: 'brief.prepare' }),
      step({ key: 'script', label: 'Viết kịch bản', action: 'script.write', capability: 'generate_text', depends_on: ['brief'], paid: true }),
      step({ key: 'scene', label: 'Tạo hình cảnh', action: sceneAction, capability: sceneCap, depends_on: ['script'], foreach: 'scenes', paid: !!sceneCap, timeout_s: 900 }),
      step({ key: 'voice', label: 'Đọc lời thoại', action: 'audio.tts', capability: 'tts', depends_on: ['script'], foreach: 'scenes', paid: true }),
      step({ key: 'render', label: 'Dựng video', action: 'video.render', capability: 'render', depends_on: ['scene', 'voice'], paid: true, timeout_s: 1200 }),
      step({ key: 'qa', label: 'Kiểm tra chất lượng', action: 'qa.check', depends_on: ['render'], retry: { max: 0 } }),
      step({ key: 'review', label: 'Gửi duyệt', action: 'review.submit', depends_on: ['qa'], gate: 'review', retry: { max: 0 } }),
    ],
  };
}

export const PRESET_WORKFLOWS: Record<string, WorkflowGraph> = {
  'wf.talking_head': productionGraph('wf.talking_head', 'Talking head', 'scene.card', null),
  'wf.news_short': productionGraph('wf.news_short', 'Tin tức ngắn', 'scene.image', 'generate_image'),
  'wf.short_film': productionGraph('wf.short_film', 'Phim ngắn', 'scene.video', 'generate_video'),
  'wf.product_review': productionGraph('wf.product_review', 'Review sản phẩm', 'scene.image', 'generate_image'),
  'wf.tutorial': productionGraph('wf.tutorial', 'Video hướng dẫn', 'scene.card', null),
};

export type AgentPreset = {
  key: string;
  name: string;
  description: string;
  workflow_key: string;
  required_capabilities: Capability[];
};

export const AGENT_PRESETS: AgentPreset[] = [
  { key: 'talking_head', name: 'Talking head', description: 'Người dẫn nói trước máy: chia sẻ, đào tạo, quan điểm', workflow_key: 'wf.talking_head', required_capabilities: ['generate_text', 'tts', 'render'] },
  { key: 'news_short', name: 'Tin tức ngắn', description: 'Tổng hợp, phân tích tin trong 30 đến 60 giây', workflow_key: 'wf.news_short', required_capabilities: ['generate_text', 'generate_image', 'tts', 'render'] },
  { key: 'short_film', name: 'Phim ngắn', description: 'Kể chuyện có nhân vật, nhiều cảnh', workflow_key: 'wf.short_film', required_capabilities: ['generate_text', 'generate_video', 'tts', 'render'] },
  { key: 'product_review', name: 'Review sản phẩm', description: 'Đánh giá, so sánh, trải nghiệm sản phẩm', workflow_key: 'wf.product_review', required_capabilities: ['generate_text', 'generate_image', 'tts', 'render'] },
  { key: 'tutorial', name: 'Video hướng dẫn', description: 'Hướng dẫn từng bước, có chữ minh hoạ', workflow_key: 'wf.tutorial', required_capabilities: ['generate_text', 'tts', 'render'] },
];

/** Kiểm tra đồ thị: khoá duy nhất, phụ thuộc tồn tại, không có vòng. */
export function validateGraph(g: WorkflowGraph): string[] {
  const errs: string[] = [];
  const keys = new Set<string>();
  for (const s of g.steps) {
    if (keys.has(s.key)) errs.push(`Trùng khoá bước ${s.key}`);
    keys.add(s.key);
  }
  for (const s of g.steps) for (const d of s.depends_on) if (!keys.has(d)) errs.push(`Bước ${s.key} phụ thuộc bước không tồn tại ${d}`);
  const visiting = new Set<string>();
  const done = new Set<string>();
  const byKey = new Map(g.steps.map((s) => [s.key, s]));
  const visit = (k: string): boolean => {
    if (done.has(k)) return true;
    if (visiting.has(k)) return false;
    visiting.add(k);
    for (const d of byKey.get(k)?.depends_on ?? []) if (!visit(d)) return false;
    visiting.delete(k);
    done.add(k);
    return true;
  };
  for (const s of g.steps) if (!visit(s.key)) errs.push('Đồ thị có vòng lặp phụ thuộc');
  return [...new Set(errs)];
}

export function requiredCapabilities(g: WorkflowGraph): Capability[] {
  return [...new Set(g.steps.map((s) => s.capability).filter(Boolean) as Capability[])];
}
