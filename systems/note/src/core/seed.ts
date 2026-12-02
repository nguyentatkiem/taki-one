import { Store } from './store';
import { NoteApp } from './app';
import { createWorkspace, createItem, inviteMember } from './workspace';
import { insertBlock, BUILTIN_TEMPLATES, createFromTemplate } from './pages';
import { createTask, createReference } from './tasks';
import { addObject, connect } from './board';
import { addChild, addCrossLink, rootOf } from './mindmap';
import { addProperty, addRecord, addView } from './database';
import { DAY } from './util';

/** ID cố định cho luồng demo. Dữ liệu giả, không phải người thật. */
export const DEMO = {
  ws: 'ws_taki_academy',
  owner: 'u_minhanh', member: 'u_hoangnam', reviewer: 'u_lanphuong', guest: 'u_khach',
  space: 'it_space_chung', project: 'it_proj_ai', page: 'it_page_sop_onboarding', board: 'it_board_landing', map: 'it_map_agent',
  db: 'it_db_kho_sop', meeting: 'it_page_hop_tuan', privatePage: 'it_page_rieng_tu', task: 'tk_kiem_tra_email',
  privateTask: 'tk_rieng_tu', anchorBlock: 'bl_sop_buoc_2',
};

export function seedDemo(store: Store, now = Date.now()) {
  store.now = () => now;
  createWorkspace(store, { id: DEMO.ws, name: 'TAKI Academy', mode: 'team', userId: DEMO.owner, userName: 'Minh Anh (demo)', email: 'minhanh@demo.taki' });
  const app = new NoteApp(store, DEMO.owner, DEMO.ws);
  inviteMember(app, { userId: DEMO.member, name: 'Hoàng Nam (demo)', email: 'nam@demo.taki', role: 'member' });
  inviteMember(app, { userId: DEMO.reviewer, name: 'Lan Phương (demo)', email: 'phuong@demo.taki', role: 'member' });
  inviteMember(app, { userId: DEMO.guest, name: 'Khách Thu (demo)', email: 'thu@khach.demo', role: 'guest' });

  createItem(app, { id: DEMO.space, itemType: 'space', title: 'Đào tạo', parentId: null, icon: '▱' });
  createItem(app, { id: 'it_space_marketing', itemType: 'space', title: 'Marketing', parentId: null, icon: '▱' });
  createItem(app, { id: DEMO.project, itemType: 'project', title: 'AI Business Systems', parentId: DEMO.space, icon: '🤖' });

  // Trang SOP
  const page = createItem(app, { id: DEMO.page, itemType: 'page', title: 'SOP onboarding học viên', parentId: DEMO.project, icon: '📘', extra: { tags: ['sop', 'onboarding'], docStatus: 'draft' } });
  const first = store.list('block', (b) => b.pageId === page.id)[0];
  store.patch<'block'>(first.id, { type: 'heading2', text: 'Mục đích' });
  let after = insertBlock(app, page.id, { text: 'Quy trình xác nhận thông tin, gửi email và chuẩn bị cho học viên trước buổi đầu tiên. Đảm bảo mọi học viên mới được chào đón, có tài khoản học tập và biết lộ trình trong 24 giờ đầu.' }).id;
  after = insertBlock(app, page.id, { afterId: after, type: 'heading2', text: 'Các bước' }).id;
  after = insertBlock(app, page.id, { afterId: after, type: 'numbered', text: 'Xác nhận thanh toán và tạo hồ sơ học viên trong CRM.' }).id;
  after = insertBlock(app, page.id, { id: DEMO.anchorBlock, afterId: after, type: 'numbered', text: 'Gửi email chào mừng kèm đường dẫn nhóm học tập.' }).id;
  after = insertBlock(app, page.id, { afterId: after, type: 'numbered', text: 'Mời học viên vào nhóm Zalo lớp và giới thiệu trợ giảng.' }).id;
  after = insertBlock(app, page.id, { afterId: after, type: 'callout', text: 'Liên quan: [[Hệ thống AI Agent]] và [[Phân tích landing page]].' }).id;
  after = insertBlock(app, page.id, { afterId: after, type: 'heading2', text: 'Kiểm tra' }).id;
  after = insertBlock(app, page.id, { afterId: after, type: 'todo', text: 'Học viên đã đăng nhập được hệ thống học tập' }).id;

  // Đầu việc dùng chung trên 3 bề mặt
  store.now = () => now;
  createTask(app, { id: DEMO.task, title: 'Kiểm tra email chào mừng', assigneeId: DEMO.member, priority: 'high', due: now + 2 * DAY, projectId: DEMO.project, source: { kind: 'block', id: DEMO.anchorBlock, itemId: DEMO.page, label: 'SOP onboarding học viên' }, reminders: [{ at: now + DAY, key: 'r1' }] } as any);
  createReference(app, 'task', DEMO.task, { pageId: DEMO.page, afterBlockId: after });

  // Board
  createItem(app, { id: DEMO.board, itemType: 'board', title: 'Phân tích landing page', parentId: DEMO.project, icon: '🧩' });
  const f = addObject(app, DEMO.board, { type: 'frame', x: -40, y: -60, w: 1000, h: 520, text: 'Phễu chuyển đổi' });
  void f;
  const s1 = addObject(app, DEMO.board, { type: 'sticky', x: 0, y: 0, text: 'Tiêu đề chưa nêu lợi ích chính', color: '#fde68a', tags: ['nội dung'] });
  const s2 = addObject(app, DEMO.board, { type: 'sticky', x: 220, y: 0, text: 'Nút đăng ký nằm quá thấp trên mobile', color: '#fecaca', tags: ['giao diện'] });
  const s3 = addObject(app, DEMO.board, { type: 'sticky', x: 440, y: 0, text: 'Thiếu chứng thực của học viên cũ', color: '#fde68a', tags: ['nội dung'] });
  const sh = addObject(app, DEMO.board, { type: 'shape', x: 220, y: 240, w: 200, h: 90, text: 'Tỷ lệ chuyển đổi 2,1%', color: '#dbeafe' });
  connect(app, DEMO.board, s1.id, sh.id, { label: 'ảnh hưởng' });
  connect(app, DEMO.board, s2.id, sh.id, { label: 'ảnh hưởng' });
  void s3;
  createReference(app, 'task', DEMO.task, { boardId: DEMO.board, x: 660, y: 220 });

  // Mind Map
  createItem(app, { id: DEMO.map, itemType: 'map', title: 'Hệ thống AI Agent', parentId: DEMO.project, icon: '🧠' });
  const root = rootOf(app, DEMO.map);
  const n1 = addChild(app, root.id, 'Dữ liệu');
  store.patch(n1.id, { color: 'blue' } as any);
  addChild(app, n1.id, 'Nguồn dữ liệu');
  const n1b = addChild(app, n1.id, 'Kho tài liệu & OCR');
  const n2 = addChild(app, root.id, 'Agent');
  store.patch(n2.id, { color: 'teal' } as any);
  addChild(app, n2.id, 'Agent nội dung');
  addChild(app, n2.id, 'Agent hỗ trợ lớp');
  const n3 = addChild(app, root.id, 'Vận hành');
  store.patch(n3.id, { color: 'violet' } as any);
  const n3a = addChild(app, n3.id, 'Onboarding học viên');
  store.patch(n3a.id, { refId: DEMO.page, refKind: 'item' } as any);
  createReference(app, 'task', DEMO.task, { mapId: DEMO.map, parentNodeId: n3.id });
  const n4 = addChild(app, root.id, 'Đo lường');
  store.patch(n4.id, { color: 'gold' } as any);
  addChild(app, n4.id, 'KPI lớp học');
  addCrossLink(app, n1b.id, n3a.id, 'cung cấp tài liệu');

  // Cơ sở dữ liệu
  createItem(app, { id: DEMO.db, itemType: 'database', title: 'Kho SOP TAKI', parentId: DEMO.project, icon: '🗂️' });
  const st = addProperty(app, DEMO.db, { name: 'Trạng thái', type: 'status' });
  const owner = addProperty(app, DEMO.db, { name: 'Phụ trách', type: 'person' });
  const rv = addProperty(app, DEMO.db, { name: 'Hạn rà soát', type: 'date' });
  const steps = addProperty(app, DEMO.db, { name: 'Số bước', type: 'number' });
  const team = addProperty(app, DEMO.db, { name: 'Bộ phận', type: 'select', options: [{ id: 'cs', label: 'CSKH', color: '#22c55e' }, { id: 'mkt', label: 'Marketing', color: '#3b82f6' }, { id: 'ops', label: 'Vận hành', color: '#f59e0b' }] });
  addProperty(app, DEMO.db, { name: 'Thời lượng (phút)', type: 'formula', formula: 'prop("Số bước") * 15' });
  addRecord(app, DEMO.db, { [st.id]: 'doing', [owner.id]: DEMO.member, [rv.id]: now + 20 * DAY, [steps.id]: 5, [team.id]: 'cs' }, 'SOP onboarding học viên');
  addRecord(app, DEMO.db, { [st.id]: 'done', [owner.id]: DEMO.reviewer, [rv.id]: now + 60 * DAY, [steps.id]: 7, [team.id]: 'mkt' }, 'SOP chạy quảng cáo khóa học');
  addRecord(app, DEMO.db, { [st.id]: 'todo', [owner.id]: DEMO.owner, [rv.id]: now - 3 * DAY, [steps.id]: 4, [team.id]: 'ops' }, 'SOP hoàn học phí');
  addRecord(app, DEMO.db, { [st.id]: 'waiting', [owner.id]: DEMO.member, [rv.id]: now + 5 * DAY, [steps.id]: 6, [team.id]: 'cs' }, 'SOP chăm sóc sau khóa học');
  addView(app, DEMO.db, 'Kanban', 'kanban');
  addView(app, DEMO.db, 'Lịch rà soát', 'calendar');
  addView(app, DEMO.db, 'Thư viện', 'gallery');

  // Biên bản họp
  createFromTemplate(app, 'meeting', DEMO.project, 'Họp tuần — vận hành khóa học', DEMO.meeting);
  const mb = store.list('block', (b) => b.pageId === DEMO.meeting).sort((a, b) => a.order - b.order);
  const set = (i: number, text: string) => mb[i] && store.patch<'block'>(mb[i].id, { text });
  set(1, 'Thời gian: thứ Hai, 9:00');
  set(2, 'Thành phần: Minh Anh, Hoàng Nam, Lan Phương');
  set(4, 'Tỷ lệ mở email chào mừng giảm còn 38%.');
  set(6, 'Viết lại tiêu đề email chào mừng theo hướng lợi ích.');
  set(8, '@HoàngNam cập nhật mẫu email chào mừng hạn 15/12');
  insertBlock(app, DEMO.meeting, { afterId: mb[8]?.id, type: 'todo', text: 'Kiểm tra lại luồng gửi email cho học viên học lại' });

  // Trang riêng tư + việc riêng tư (để kiểm tra không rò)
  createItem(app, { id: DEMO.privatePage, itemType: 'page', title: 'Lương thưởng quý 4 (riêng tư)', parentId: DEMO.space, visibility: 'private', icon: '🔒' });
  insertBlock(app, DEMO.privatePage, { text: 'Thưởng quý 4 dự kiến: mật mã NỘI-BỘ-42' });
  createTask(app, { id: DEMO.privateTask, title: 'Duyệt bảng lương bí mật', projectId: DEMO.privatePage } as any);
  createReference(app, 'task', DEMO.privateTask, { boardId: DEMO.board, x: 660, y: 360 });

  // Quyền: khách được xem board
  store.create('grant', DEMO.ws, { itemId: DEMO.board, principalId: DEMO.guest, role: 'view' });

  // Inbox
  store.create('inbox', DEMO.ws, { type: 'link', text: 'https://example.com/bai-viet-onboarding', assetIds: [], tags: ['tham khảo'], ownerId: DEMO.owner });
  store.create('inbox', DEMO.ws, { type: 'text', text: 'Ý tưởng: gửi video chào mừng cá nhân hóa cho từng học viên', assetIds: [], tags: [], ownerId: DEMO.owner });

  // Quy tắc tự động mẫu
  store.create('rule', DEMO.ws, { name: 'Việc hoàn thành → báo chủ dự án', enabled: true, trigger: { type: 'statusChanged', to: 'done' }, conditions: [], actions: [{ type: 'notify', userId: DEMO.owner, text: 'Một đầu việc vừa hoàn thành' }] });

  store.now = () => Date.now();
  void BUILTIN_TEMPLATES;
  return app;
}
