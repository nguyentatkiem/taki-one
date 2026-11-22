import { agentConfigSchema } from '@tva/contracts';
import { flatten, hashObject, SYSTEM_STYLE_DEFAULTS, unflatten } from '@tva/domain';
import { skillVersionHash } from '../../packages/domain/src/services/groups/g3-skills';
import { styleVersionHash } from '../../packages/domain/src/services/groups/g3-styles';
import { AGENT_CONFIG_V1, AGENTS, BRANDS, CHANNELS, SKILL_VERSION, SKILLS, STYLE_VERSION, STYLES, USERS, type AgentKey } from './ids';
import type { SeedFn } from './types';

/**
 * Seed demo G3: 8 skill, 4 phong cách, 5 agent. Mọi dòng is_demo = true.
 * Skill "Tạo kịch bản video ngắn" có v1 và v2 cùng phát hành: agent Talking Head khoá v1, agent Tin tức dùng v2 (minh hoạ khoá phiên bản).
 */
type SkillSeed = {
  name: string;
  type: string;
  description: string;
  owner: string;
  versions: { status: 'draft' | 'testing' | 'released' | 'deprecated'; note: string; days_ago: number }[];
  output: Record<string, unknown>;
  fixture: Record<string, unknown>;
  caps: string[];
};

const scriptOut = { type: 'object', properties: { hook: { type: 'string', maxLength: 160 }, scenes: { type: 'array', minItems: 3, items: { type: 'object', properties: { text: { type: 'string' } }, required: ['text'] } }, cta: { type: 'string' } }, required: ['hook', 'scenes', 'cta'] };
const scriptFixture = { hook: 'Chủ doanh nghiệp đang tự làm 3 việc mà AI làm nhanh hơn', scenes: [{ text: 'Việc 1: tóm tắt cuộc họp' }, { text: 'Việc 2: viết nháp nội dung' }, { text: 'Việc 3: trả lời câu hỏi lặp lại của khách' }], cta: 'Nhắn tin để nhận tài liệu' };

const SKILL_SEEDS: SkillSeed[] = [
  { name: 'Tạo kịch bản video ngắn', type: 'script', description: 'Tạo kịch bản 30 đến 60 giây: hook, các cảnh, lời kêu gọi hành động, đúng giọng thương hiệu', owner: USERS.owner.id, versions: [{ status: 'released', note: 'Phiên bản đầu tiên', days_ago: 40 }, { status: 'released', note: 'Tối ưu cấu trúc hook và số cảnh', days_ago: 6 }, { status: 'draft', note: 'Thử thêm biến thể hook câu hỏi', days_ago: 1 }], output: scriptOut, fixture: scriptFixture, caps: ['generate_text'] },
  { name: 'Phân tích xu hướng chủ đề', type: 'analysis', description: 'Phân tích dữ liệu tham chiếu, gom chủ đề đang tăng và lý do', owner: USERS.manager.id, versions: [{ status: 'draft', note: 'Bản nháp đầu', days_ago: 3 }], output: { type: 'object', properties: { topics: { type: 'array', items: { type: 'object', properties: { name: { type: 'string' }, reason: { type: 'string' } }, required: ['name'] } } }, required: ['topics'] }, fixture: { topics: [{ name: 'AI tóm tắt cuộc họp', reason: 'Nhiều video tham chiếu cùng chủ đề trong tuần' }] }, caps: ['generate_text'] },
  { name: 'Tạo prompt hình ảnh và video', type: 'prompt', description: 'Sinh prompt cảnh cho công cụ tạo hình theo phong cách đã chọn', owner: USERS.operator.id, versions: [{ status: 'released', note: 'Phiên bản đầu tiên', days_ago: 30 }, { status: 'testing', note: 'Thêm quy tắc nhất quán nhân vật', days_ago: 2 }], output: { type: 'object', properties: { prompts: { type: 'array', minItems: 1, items: { type: 'string' } } }, required: ['prompts'] }, fixture: { prompts: ['Văn phòng sáng, người dẫn trung niên mặc sơ mi trắng, khung dọc 9:16'] }, caps: ['generate_text'] },
  { name: 'Dựng video tự động', type: 'edit', description: 'Ghép cảnh, giọng đọc, phụ đề theo nhịp dựng của phong cách', owner: USERS.reviewer.id, versions: [{ status: 'released', note: 'Phiên bản đầu tiên', days_ago: 25 }], output: { type: 'object', properties: { timeline: { type: 'array', items: { type: 'object' } }, duration_s: { type: 'number', minimum: 5, maximum: 180 } }, required: ['timeline', 'duration_s'] }, fixture: { timeline: [{ scene: 1, start: 0 }], duration_s: 42 }, caps: ['render'] },
  { name: 'Kiểm tra bản quyền và an toàn', type: 'qa', description: 'Rà rủi ro bản quyền hình, nhạc, khuôn mặt, claim cấm trước khi gửi duyệt', owner: USERS.owner.id, versions: [{ status: 'released', note: 'Phiên bản đầu tiên', days_ago: 20 }], output: { type: 'object', properties: { risks: { type: 'array', items: { type: 'string' } }, blocking: { type: 'boolean' } }, required: ['risks', 'blocking'] }, fixture: { risks: [], blocking: false }, caps: ['generate_text'] },
  { name: 'Đánh giá tiềm năng nội dung', type: 'analysis', description: 'Chấm mức phù hợp của ý tưởng với khách hàng, chủ đề, mục tiêu (heuristic, không phải xác suất viral)', owner: USERS.operator.id, versions: [{ status: 'testing', note: 'Đang hiệu chỉnh trọng số', days_ago: 4 }], output: { type: 'object', properties: { score: { type: 'number', minimum: 0, maximum: 100 }, reasons: { type: 'array', items: { type: 'string' } } }, required: ['score', 'reasons'] }, fixture: { score: 72, reasons: ['Đúng khách hàng chủ doanh nghiệp'] }, caps: ['generate_text'] },
  { name: 'Viết tiêu đề và mô tả', type: 'script', description: 'Tiêu đề, mô tả, hashtag đúng giới hạn nền tảng', owner: USERS.manager.id, versions: [{ status: 'released', note: 'Phiên bản đầu tiên', days_ago: 18 }], output: { type: 'object', properties: { title: { type: 'string', maxLength: 100 }, caption: { type: 'string', maxLength: 2200 }, hashtags: { type: 'array', items: { type: 'string' } } }, required: ['title', 'caption'] }, fixture: { title: '3 việc nên giao cho AI trước tiên', caption: 'Bắt đầu từ việc lặp lại nhiều nhất.', hashtags: ['#AIchodoanhnghiep'] }, caps: ['generate_text'] },
  { name: 'Thử nghiệm biến thể ý tưởng', type: 'measure', description: 'Sinh nhiều biến thể hook để thử nghiệm có kiểm soát', owner: USERS.operator.id, versions: [{ status: 'draft', note: 'Bản nháp đầu', days_ago: 2 }], output: { type: 'object', properties: { variants: { type: 'array', minItems: 2, items: { type: 'string' } } }, required: ['variants'] }, fixture: { variants: ['Hook câu hỏi', 'Hook số liệu từ nguồn'] }, caps: ['generate_text'] },
];

const STYLE_SEEDS = [
  { name: 'Năng động hiện đại', video_type: 'talking_head', description: 'Người dẫn nói trước máy, chữ nhấn vàng, cắt nhanh', brand: BRANDS.taki, cfg: { content: { hook_type: 'question', emotion_level: 4 }, visual: { palette: ['#2563EB', '#FFFFFF', '#F59E0B'], setting: 'studio' }, editing: { cut_pace_s: 2, zoom: 'subtle' }, text: { font: 'Montserrat', accent_color: '#F59E0B', size_px: 64 }, output: { target_duration_s: 45 } }, locked: ['text.font'], versions: [{ status: 'released', label: '1.0', days_ago: 30 }, { status: 'draft', label: '1.1', days_ago: 1 }] },
  { name: 'Tin nhanh rõ ràng', video_type: 'news_short', description: 'Tiêu đề lớn, nền xanh đậm, nhịp đều', brand: BRANDS.taki, cfg: { content: { hook_type: 'headline', narrative: 'news' }, visual: { palette: ['#0F2A4A', '#FFFFFF', '#38BDF8'] }, editing: { cut_pace_s: 3, transition: 'cut' }, text: { font: 'Inter', size_px: 60, position: 'top' } }, locked: [], versions: [{ status: 'released', label: '1.0', days_ago: 22 }] },
  { name: 'Điện ảnh kể chuyện', video_type: 'short_film', description: 'Ánh sáng ấm, nhịp chậm, phụ đề nhỏ', brand: null, cfg: { content: { narrative: 'story', emotion_level: 5 }, visual: { lighting: 'warm', camera: 'wide' }, editing: { cut_pace_s: 4, transition: 'fade' }, text: { font: 'Be Vietnam Pro', size_px: 52 }, audio: { music_volume: 0.25 } }, locked: ['output.aspect_ratio'], versions: [{ status: 'released', label: '1.0', days_ago: 15 }, { status: 'released', label: '2.0', days_ago: 5 }] },
  { name: 'Review sản phẩm sáng', video_type: 'product_review', description: 'Cận sản phẩm, nền sáng, chữ đậm', brand: BRANDS.remin, cfg: { content: { hook_type: 'demo', cta: 'Xem thử bản ghi mẫu' }, visual: { palette: ['#F97316', '#FFFFFF', '#1E40AF'], composition: 'product_center' }, text: { font: 'Montserrat', size_px: 68 } }, locked: ['visual.palette'], versions: [{ status: 'released', label: '1.0', days_ago: 12 }, { status: 'draft', label: '1.1', days_ago: 2 }] },
];

type AgentSeed = { key: AgentKey; name: string; status: 'active' | 'paused' | 'ready'; mode: 'guided' | 'auto_production'; goal: string; channels: string[]; skills: [number, number][]; style: [number, number]; daily: number };
const AGENT_SEEDS: AgentSeed[] = [
  { key: 'talking_head', name: 'Talking Head TAKI', status: 'active', mode: 'auto_production', goal: 'Video chia sẻ, đào tạo, quan điểm của người dẫn cho chủ doanh nghiệp', channels: [CHANNELS.taki_tt, CHANNELS.taki_fb], skills: [[0, 1], [6, 1], [4, 1]], style: [0, 1], daily: 300000 },
  { key: 'news_short', name: 'Tin tức AI', status: 'active', mode: 'guided', goal: 'Tổng hợp và phân tích tin AI trong 30 đến 60 giây, có nguồn', channels: [CHANNELS.taki_fb, CHANNELS.taki_tt], skills: [[0, 2], [2, 1]], style: [1, 1], daily: 200000 },
  { key: 'short_film', name: 'Phim ngắn doanh nhân', status: 'paused', mode: 'guided', goal: 'Phim ngắn kể chuyện một ngày làm việc có trợ lý AI', channels: [CHANNELS.taki_fb], skills: [[0, 2], [2, 1]], style: [2, 2], daily: 500000 },
  { key: 'product_review', name: 'Review REMIN', status: 'active', mode: 'guided', goal: 'Thử thực tế Remin Note và App Remin trong bối cảnh họp, tư vấn', channels: [CHANNELS.remin_tt, CHANNELS.remin_fb], skills: [[0, 2], [4, 1]], style: [3, 1], daily: 250000 },
  { key: 'tutorial', name: 'Hướng dẫn nhanh', status: 'active', mode: 'guided', goal: 'Hướng dẫn từng bước thao tác, có chữ minh hoạ', channels: [CHANNELS.remin_tt, CHANNELS.taki_fb], skills: [[0, 2], [3, 1]], style: [0, 1], daily: 150000 },
];

const ago = (now: Date, days: number) => new Date(now.getTime() - days * 86_400_000);

export const seed: SeedFn = async (c, env) => {
  const ws = env.ws;
  // ---- Skill ----
  for (const [i, s] of SKILL_SEEDS.entries()) {
    await c.query(`insert into skills (id, workspace_id, name, type, description, owner_user_id, is_demo, created_at, updated_at) values ($1,$2,$3,$4,$5,$6,true,$7,$7)`, [SKILLS[i], ws, s.name, s.type, s.description, s.owner, ago(env.now, s.versions[0].days_ago)]);
    for (const [vi, v] of s.versions.entries()) {
      const content = {
        input_schema: { type: 'object', properties: { topic: { type: 'string', minLength: 3 }, audience: { type: 'string' }, brand_voice: { type: 'string' } }, required: ['topic'] },
        output_schema: s.output,
        instructions: `${s.description}.\nChỉ dùng dữ kiện có trong đầu vào, không bịa số liệu, không hứa thu nhập.${vi > 0 ? '\nBổ sung: ' + v.note.toLowerCase() + '.' : ''}`,
        decision_rules: [{ when: 'đầu vào thiếu chủ đề', then: 'dừng và báo thiếu dữ liệu', stop: true }, { when: 'thương hiệu có quy tắc nội dung', then: 'áp dụng quy tắc trước mọi mẫu câu' }],
        required_capabilities: s.caps,
        quality_rubric: { criteria: [{ key: 'brief_fit', label: 'Đúng brief', weight: 2 }, { key: 'voice', label: 'Đúng giọng thương hiệu', weight: 1 }], blocking: ['Có số liệu không nguồn', 'Hứa thu nhập'], pass_threshold: 70 },
        test_cases: [
          { id: 'tc1', name: 'Chủ đề AI cho chủ doanh nghiệp', required: true, input: { topic: 'AI cho chủ doanh nghiệp', audience: 'Chủ SME' }, expected: s.fixture, fixture_output: s.fixture, checks: [{ type: 'not_contains', value: 'chắc chắn viral' }] },
          { id: 'tc2', name: 'Chủ đề ghi âm cuộc họp', required: true, input: { topic: 'Ghi âm cuộc họp bằng AI', audience: 'Trưởng phòng' }, expected: s.fixture, fixture_output: s.fixture, checks: [] },
        ],
      };
      const hash = skillVersionHash(content);
      const created = ago(env.now, v.days_ago);
      const vid = SKILL_VERSION(i, vi + 1);
      await c.query(
        `insert into skill_versions (id, workspace_id, skill_id, version_number, base_version_id, input_schema, output_schema, instructions, decision_rules, required_capabilities, quality_rubric, test_cases, sources, status, change_note, owner_user_id, hash, released_at, released_by, is_demo, created_at, updated_at)
         values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,'[]',$13,$14,$15,$16, case when $13 in ('released','deprecated') then $17::timestamptz end, case when $13 in ('released','deprecated') then $18::uuid end, true, $17, $17)`,
        [vid, ws, SKILLS[i], vi + 1, vi > 0 ? SKILL_VERSION(i, vi) : null, JSON.stringify(content.input_schema), JSON.stringify(content.output_schema), content.instructions, JSON.stringify(content.decision_rules), content.required_capabilities, JSON.stringify(content.quality_rubric), JSON.stringify(content.test_cases), v.status, v.note, s.owner, hash, created, USERS.owner.id],
      );
      if (v.status !== 'draft') {
        const results = content.test_cases.map((tc) => ({ case_id: tc.id, name: tc.name, required: true, input: tc.input, output: tc.fixture_output, source: 'fixture', duration_ms: 3, cost_minor: null, currency: null, score: 100, passed: true, status: 'passed', errors: [], checks: [{ type: 'output_schema', passed: true, message: 'Đầu ra đúng output_schema' }], rubric_ai: { status: 'skipped', note: 'Rubric AI chỉ hỗ trợ; chưa chấm' } }));
        const summary = { total: 2, passed: 2, failed: 0, errors: 0, required_total: 2, required_passed: 2, schema_valid: true, schema_errors: [], used_mock: false, tested_hash: hash, cost_minor: 0, demo: true };
        await c.query(`insert into skill_test_runs (workspace_id, skill_version_id, status, results, summary, started_at, finished_at, created_by, created_at) values ($1,$2,'passed',$3,$4,$5,$5,$6,$5)`, [ws, vid, JSON.stringify(results), JSON.stringify(summary), new Date(created.getTime() - 3_600_000), USERS.owner.id]);
      }
    }
  }

  // ---- Phong cách ----
  for (const [i, st] of STYLE_SEEDS.entries()) {
    await c.query(`insert into styles (id, workspace_id, name, video_type, brand_id, description, is_demo, created_at, updated_at) values ($1,$2,$3,$4,$5,$6,true,$7,$7)`, [STYLES[i], ws, st.name, st.video_type, st.brand, st.description, ago(env.now, st.versions[0].days_ago)]);
    for (const [vi, v] of st.versions.entries()) {
      const config = unflatten({ ...SYSTEM_STYLE_DEFAULTS, ...flatten(st.cfg), ...(vi > 0 ? { 'editing.cut_pace_s': Number((st.cfg as any).editing?.cut_pace_s ?? 2.5) - 0.5 } : {}) });
      const created = ago(env.now, v.days_ago);
      await c.query(
        `insert into style_versions (id, workspace_id, style_id, version_label, version_number, config, locked_fields, status, change_note, hash, released_at, released_by, is_demo, created_by, created_at, updated_at)
         values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10, case when $8 = 'released' then $11::timestamptz end, case when $8 = 'released' then $12::uuid end, true, $12, $11, $11)`,
        [STYLE_VERSION(i, vi + 1), ws, STYLES[i], v.label, vi + 1, JSON.stringify(config), st.locked, v.status, vi === 0 ? 'Phiên bản đầu tiên' : 'Nhịp cắt nhanh hơn', styleVersionHash(config, st.locked), created, USERS.owner.id],
      );
    }
  }
  // Lớp kế thừa: thương hiệu TAKI khoá font Montserrat; kênh TikTok TAKI đặt hồ sơ nền tảng
  await c.query(`insert into config_layers (workspace_id, scope_type, scope_id, values, locked_fields, updated_by) values ($1,'brand',$2,$3,$4,$5)`, [ws, BRANDS.taki, JSON.stringify({ 'text.font': 'Montserrat', 'text.accent_color': '#F59E0B' }), ['text.font'], USERS.owner.id]);
  await c.query(`insert into config_layers (workspace_id, scope_type, scope_id, values, locked_fields, updated_by) values ($1,'brand',$2,$3,$4,$5)`, [ws, BRANDS.remin, JSON.stringify({ 'visual.palette': ['#F97316', '#FFFFFF', '#1E40AF'] }), [], USERS.owner.id]);
  await c.query(`insert into config_layers (workspace_id, scope_type, scope_id, values, locked_fields, updated_by) values ($1,'channel',$2,$3,'{}',$4)`, [ws, CHANNELS.taki_tt, JSON.stringify({ 'output.platform_profile': 'tiktok', 'output.target_duration_s': 40 }), USERS.owner.id]);
  await c.query(`insert into config_layers (workspace_id, scope_type, scope_id, values, locked_fields, updated_by) values ($1,'channel',$2,$3,'{}',$4)`, [ws, CHANNELS.taki_fb, JSON.stringify({ 'output.platform_profile': 'facebook_reels' }), USERS.owner.id]);

  // ---- Agent ----
  const wfRows = (await c.query(`select id, workflow_key from workflow_versions where workspace_id = $1`, [ws])).rows as { id: string; workflow_key: string }[];
  const wf = (key: string) => {
    const r = wfRows.find((x) => x.workflow_key === key);
    if (!r) throw new Error(`Seed g3: thiếu workflow ${key} (base seed chưa chạy?)`);
    return r.id;
  };
  for (const a of AGENT_SEEDS) {
    const cfg = agentConfigSchema.parse({
      name: a.name,
      agent_type: a.key,
      mode: a.mode,
      goal: a.goal,
      knowledge_refs: ['Quy tắc nội dung thương hiệu', 'Bộ câu hỏi khách hàng thường gặp'],
      skill_version_ids: a.skills.map(([si, v]) => SKILL_VERSION(si, v)),
      style_version_id: STYLE_VERSION(a.style[0], a.style[1]),
      workflow_version_id: wf(`wf.${a.key}`),
      target_channels: a.channels,
      trigger: a.mode === 'auto_production' ? { type: 'schedule', cron: '0 9,19 * * *', description: 'Hằng ngày 09:00 và 19:00' } : { type: 'manual' },
      timezone: 'Asia/Ho_Chi_Minh',
      concurrency_limit: 2,
      daily_budget: { amount_minor: a.daily, currency: 'VND' },
      per_task_budget: { amount_minor: Math.round(a.daily / 4), currency: 'VND' },
      approval_policy: { gates: ['video'], reviewer_ids: [USERS.reviewer.id], sla_hours: 24 },
      retry_policy: { max_retries: 2, backoff: 'exponential' },
      escalation_owner: USERS.owner.id,
    });
    const id = AGENTS[a.key];
    const created = ago(env.now, 35);
    await c.query(`insert into agents (id, workspace_id, name, agent_type, description, status, mode, escalation_owner, is_demo, created_by, created_at, updated_at) values ($1,$2,$3,$4,$5,$6,$7,$8,true,$8,$9,$9)`, [id, ws, a.name, a.key, a.goal, a.status, a.mode, USERS.owner.id, created]);
    await c.query(`insert into agent_config_versions (id, workspace_id, agent_id, version_number, config, hash, change_note, created_by, created_at) values ($1,$2,$3,1,$4,$5,'Cấu hình ban đầu',$6,$7)`, [AGENT_CONFIG_V1(a.key), ws, id, JSON.stringify(cfg), hashObject(cfg), USERS.owner.id, created]);
    await c.query(`update agents set current_config_version_id = $2 where id = $1`, [id, AGENT_CONFIG_V1(a.key)]);
    await c.query(`insert into budgets (workspace_id, scope_type, scope_id, period, limit_minor, currency, updated_by) values ($1,'agent',$2,'daily',$3,'VND',$4)`, [ws, id, a.daily, USERS.owner.id]);
    for (const ch of a.channels) {
      await c.query(`insert into channel_agent_assignments (workspace_id, channel_id, agent_id, task_type, topic, created_by) values ($1,$2,$3,$4,null,$5)`, [ws, ch, id, a.key, USERS.owner.id]);
    }
  }
  // ví dụ cấu hình riêng của agent: Talking Head đặt tốc độ đọc
  await c.query(`insert into config_layers (workspace_id, scope_type, scope_id, values, locked_fields, updated_by) values ($1,'agent',$2,$3,'{}',$4)`, [ws, AGENTS.talking_head, JSON.stringify({ 'audio.speech_rate': 1.2 }), USERS.owner.id]);
};

export const seedMain: SeedFn = async () => {};
