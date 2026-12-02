import { describe, it, expect, beforeEach } from 'vitest';
import { Store, MemoryPersistence } from '../../src/core/store';
import { NoteApp } from '../../src/core/app';
import { seedDemo, DEMO } from '../../src/core/seed';
import * as ws from '../../src/core/workspace';
import * as pages from '../../src/core/pages';
import * as tasks from '../../src/core/tasks';
import * as board from '../../src/core/board';
import * as mm from '../../src/core/mindmap';
import * as db from '../../src/core/database';
import * as ap from '../../src/core/approvals';
import * as assets from '../../src/core/assets';
import * as ai from '../../src/core/ai';
import * as backup from '../../src/core/backup';
import { SearchIndex } from '../../src/core/search';
import { SyncServer, LocalTransport, applySyncBatch, resolveConflict, syncState } from '../../src/core/sync';
import { handleEvent } from '../../src/core/automation';
import { createWorkspace } from '../../src/core/workspace';

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4]);
const png = (n: number) => new Uint8Array([...PNG, n]);

let store: Store; let persist: MemoryPersistence; let owner: NoteApp; let member: NoteApp; let guest: NoteApp; let blobs: assets.MemoryBlobStore;
beforeEach(() => {
  persist = new MemoryPersistence();
  store = new Store(persist);
  owner = seedDemo(store);
  member = owner.as(DEMO.member);
  guest = owner.as(DEMO.guest);
  blobs = new assets.MemoryBlobStore();
});

async function capture(app: NoteApp, n: number) {
  const batch = 'cap_batch';
  const out = [];
  for (let i = 0; i < n; i++) out.push(await assets.createAsset(app, blobs, { bytes: png(i), mime: 'image/png', name: `vung-${i + 1}.png`, width: 400, height: 300, capture: { mode: 'region', at: Date.now(), seq: i, batchId: batch }, caption: `Vùng ${i + 1}` }));
  return out;
}

describe('AC01 — chụp ba vùng, chèn đúng vị trí, đúng thứ tự, còn sau restart', () => {
  it('chèn sau khối đang gõ theo thứ tự chụp và tồn tại sau khi nạp lại', async () => {
    const a = await capture(member, 3);
    const res = pages.insertCapturedAssets(member, { workspaceId: DEMO.ws, pageId: DEMO.page, afterBlockId: DEMO.anchorBlock }, [a[2].id, a[0].id, a[1].id]);
    expect(res.placed).toBe('target');
    const bl = ws.blocksOf(member, DEMO.page);
    const i = bl.findIndex((b) => b.id === DEMO.anchorBlock);
    expect(bl.slice(i + 1, i + 4).map((b) => b.props.caption)).toEqual(['Vùng 1', 'Vùng 2', 'Vùng 3']);
    pages.updateBlock(member, res.blockIds[0], { props: { caption: 'Bước 1: mở CRM' } });
    await store.whenSaved();
    const s2 = new Store(persist); await s2.load();
    const app2 = new NoteApp(s2, DEMO.member, DEMO.ws);
    const bl2 = ws.blocksOf(app2, DEMO.page);
    const j = bl2.findIndex((b) => b.id === DEMO.anchorBlock);
    expect(bl2.slice(j + 1, j + 4).map((b) => b.props.caption)).toEqual(['Bước 1: mở CRM', 'Vùng 2', 'Vùng 3']);
  });
  it('khối neo bị xóa nhưng trang còn → chèn cuối trang và báo vị trí thay thế', async () => {
    const a = await capture(member, 1);
    pages.deleteBlocks(member, [DEMO.anchorBlock]);
    const r = pages.insertCapturedAssets(member, { workspaceId: DEMO.ws, pageId: DEMO.page, afterBlockId: DEMO.anchorBlock }, [a[0].id]);
    expect(r.placed).toBe('fallback-end');
    expect(r.message).toMatch(/cuối trang/);
  });
});

describe('AC02 — trang bị đóng hoặc thu hồi quyền trước khi chèn → Inbox', () => {
  it('thu hồi quyền: ảnh vào Inbox, chuyển đích thủ công được', async () => {
    const a = await capture(member, 2);
    ws.setVisibility(owner, DEMO.page, 'private');
    const r = pages.insertCapturedAssets(member, { workspaceId: DEMO.ws, pageId: DEMO.page, afterBlockId: DEMO.anchorBlock }, a.map((x) => x.id));
    expect(r.placed).toBe('inbox');
    const inbox = pages.inboxList(member).find((i) => i.id === r.inboxId)!;
    expect(inbox.assetIds).toHaveLength(2);
    const other = ws.createItem(member, { itemType: 'page', title: 'Trang khác', parentId: DEMO.project });
    pages.moveInboxToPage(member, inbox.id, other.id);
    expect(ws.blocksOf(member, other.id).filter((b) => b.type === 'image')).toHaveLength(2);
    expect(store.get(inbox.id, 'inbox')!.processed?.targetId).toBe(other.id);
  });
  it('trang bị xóa vào thùng rác: ảnh vào Inbox', async () => {
    const a = await capture(owner, 1);
    ws.trashItem(owner, DEMO.page);
    expect(pages.insertCapturedAssets(owner, { workspaceId: DEMO.ws, pageId: DEMO.page }, [a[0].id]).placed).toBe('inbox');
  });
});

describe('AC04 — một nguồn dữ liệu cho việc trên node, board, trang', () => {
  it('đổi trạng thái ở board phản ánh mọi nơi; bản sao độc lập', () => {
    const node = mm.childrenOf(owner, mm.rootOf(owner, DEMO.map).id)[0];
    const t = tasks.taskFromSource(owner, { kind: 'mapNode', id: node.id });
    const bo = tasks.createReference(owner, 'task', t.id, { boardId: DEMO.board, x: 0, y: 600 }) as any;
    tasks.createReference(owner, 'task', t.id, { pageId: DEMO.page });
    expect(tasks.referencesTo(owner, t.id).map((r) => r.hostKind).sort()).toEqual(['block', 'boardObject', 'mapNode']);
    tasks.setTaskStatus(owner, store.get(bo.id, 'boardObject')!.refId!, 'done');
    for (const r of tasks.referencesTo(owner, t.id)) {
      const host: any = store.get(r.hostId);
      expect(store.get(host.refId ?? host.props?.refId, 'task')!.status).toBe('done');
    }
    const copy = tasks.copyTask(owner, t.id);
    expect(copy.id).not.toBe(t.id);
    tasks.setTaskStatus(owner, copy.id, 'doing');
    expect(store.get(t.id, 'task')!.status).toBe('done');
    expect(store.get(copy.id, 'task')!.copiedFrom).toBe(t.id);
  });
  it('chặn phụ thuộc vòng', () => {
    const a = tasks.createTask(owner, { title: 'A' }); const b = tasks.createTask(owner, { title: 'B' });
    tasks.addDependency(owner, a.id, b.id);
    expect(() => tasks.addDependency(owner, b.id, a.id)).toThrow(/vòng/);
  });
});

describe('AC05 — Outline đổi cha phản ánh Mind Map, giữ liên kết phụ, chặn vòng', () => {
  it('indent trong outline đổi cha; kéo vào con bị chặn', () => {
    const root = mm.rootOf(owner, DEMO.map);
    const [n1, n2] = mm.childrenOf(owner, root.id);
    const links = store.list('crossLink', (l) => l.mapId === DEMO.map).length;
    mm.indent(owner, n2.id);
    expect(store.get(n2.id, 'mapNode')!.parentId).toBe(n1.id);
    const pos = mm.layout(owner, DEMO.map, 'horizontal');
    expect(pos.get(n2.id)!.x).toBeGreaterThan(pos.get(n1.id)!.x);
    expect(store.list('crossLink', (l) => l.mapId === DEMO.map).length).toBe(links);
    const grandChild = mm.childrenOf(owner, n2.id)[0];
    expect(() => mm.moveMapNode(owner, n2.id, grandChild.id)).toThrow(/con của chính nó/);
    expect(() => mm.moveMapNode(owner, n1.id, n1.id)).toThrow();
  });
  it('giữ thứ tự con khi đổi bố cục', () => {
    const root = mm.rootOf(owner, DEMO.map);
    const order = mm.childrenOf(owner, root.id).map((n) => n.id);
    for (const l of ['vertical', 'radial', 'org'] as const) { mm.layout(owner, DEMO.map, l); expect(mm.childrenOf(owner, root.id).map((n) => n.id)).toEqual(order); }
  });
  it('nhập Markdown/OPML và xuất có tóm tắt phần mất', () => {
    const root = mm.rootOf(owner, DEMO.map);
    const n = mm.importOutline(owner, DEMO.map, root.id, mm.parseMarkdownOutline('# A\n## A1\n- x\n  - y\n# B'));
    expect(n).toBe(5);
    const ex = mm.exportOpml(owner, DEMO.map);
    expect(ex.lost).toContain('Đường nối phụ');
    expect(mm.parseOpml(ex.text)[0].label).toBe('Hệ thống AI Agent');
  });
});

describe('AC06 — connector bám vật thể, còn nhãn sau khi mở lại', () => {
  it('kéo đối tượng, lưu, mở lại', async () => {
    const a = board.addObject(owner, DEMO.board, { type: 'sticky', x: 0, y: 1000, text: 'A' });
    const b = board.addObject(owner, DEMO.board, { type: 'sticky', x: 400, y: 1000, text: 'B' });
    const c = board.connect(owner, DEMO.board, a.id, b.id, { label: 'dẫn tới' });
    const g1 = board.connectorGeometry(owner, c)!;
    board.moveObjects(owner, [b.id], 0, 300);
    const g2 = board.connectorGeometry(owner, store.get(c.id, 'connector')!)!;
    expect(g2.y2).toBeGreaterThan(g1.y2);
    await store.whenSaved();
    const s2 = new Store(persist); await s2.load();
    const app2 = new NoteApp(s2, DEMO.owner, DEMO.ws);
    const c2 = s2.get(c.id, 'connector')!;
    expect(c2.label).toBe('dẫn tới');
    const g3 = board.connectorGeometry(app2, c2)!;
    expect(g3).toEqual(g2);
    const bb = s2.get(b.id, 'boardObject')!;
    expect(g3.y2).toBeGreaterThanOrEqual(bb.y); expect(g3.y2).toBeLessThanOrEqual(bb.y + bb.h);
  });
});

describe('AC07 — nhiều view một CSDL, Kanban/lịch, import retry không trùng', () => {
  it('kéo Kanban cập nhật bảng, lịch đổi ngày, import lại không trùng', () => {
    const [table, kanban, cal] = db.views(owner, DEMO.db);
    const r = db.runView(owner, kanban.id);
    const rec = r.groups!.find((g) => g.key === 'todo')!.records[0];
    db.moveCard(owner, kanban.id, rec.id, 'done');
    const t = db.runView(owner, table.id);
    const st = t.allProps.find((p) => p.type === 'status')!;
    expect(t.records.find((x) => x.id === rec.id)!.values![st.id]).toBe('done');
    const newDate = Date.UTC(2027, 0, 15);
    db.moveOnCalendar(owner, cal.id, rec.id, newDate);
    expect(store.get(rec.id, 'item')!.values![cal.dateProp!]).toBe(newDate);
    const props = db.properties(owner, DEMO.db);
    const title = props.find((p) => p.type === 'title')!;
    const steps = props.find((p) => p.name === 'Số bước')!;
    const csv = 'Tên,Số bước\nSOP A,3\nSOP B,abc\nSOP C,5\n';
    const opts = { mapping: { 'Tên': title.id, 'Số bước': steps.id }, keyColumn: 'Tên', onDuplicate: 'skip' as const, batchKey: 'lo-1' };
    const first = db.importCsv(owner, DEMO.db, csv, opts);
    expect(first.summary).toMatchObject({ created: 2, errors: 1 });
    expect(first.results.find((x) => x.status === 'error')!.row).toBe(3);
    const before = db.records(owner, DEMO.db).length;
    const fixed = 'Tên,Số bước\nSOP A,3\nSOP B,4\nSOP C,5\n';
    const second = db.importCsv(owner, DEMO.db, fixed, opts);
    expect(second.summary).toMatchObject({ created: 1, skipped: 2 });
    expect(db.records(owner, DEMO.db).length).toBe(before + 1);
  });
  it('công thức tham chiếu ID, lỗi theo ô, chặn vòng', () => {
    const props = db.properties(owner, DEMO.db);
    const f = props.find((p) => p.type === 'formula')!;
    const rec = db.records(owner, DEMO.db)[0];
    expect(db.cellValue(owner, rec, f).value).toBe(75);
    db.addProperty(owner, DEMO.db, { name: 'X', type: 'formula', formula: 'prop("Thời lượng (phút)") / 0' });
    const x = db.properties(owner, DEMO.db).find((p) => p.name === 'X')!;
    expect(db.cellValue(owner, rec, x).error).toMatch(/Chia cho 0/);
    expect(() => db.addProperty(owner, DEMO.db, { name: 'Lỗi', type: 'formula', formula: 'prop("Số bước" +' })).toThrow();
    // Đổi tên thuộc tính không làm hỏng công thức (tham chiếu bằng ID)
    store.patch(props.find((p) => p.name === 'Số bước')!.id, { name: 'Bước' } as any);
    expect(db.cellValue(owner, rec, f).value).toBe(75);
  });
});

describe('AC08 — không rò dữ liệu nguồn riêng tư qua board, tìm kiếm, rollup', () => {
  it('khách xem board nhưng không thấy tiêu đề việc riêng tư', () => {
    const objs = board.boardObjects(guest, DEMO.board);
    const privRef = objs.find((o) => o.refId === DEMO.privateTask)!;
    expect(tasks.readReference(guest, privRef.refId)).toEqual({ state: 'forbidden' });
    expect(tasks.readReference(owner, privRef.refId).state).toBe('ok');
    const idx = new SearchIndex(member);
    expect(idx.search('lương').total).toBe(0);
    expect(idx.search('NỘI-BỘ-42').total).toBe(0);
    expect(new SearchIndex(guest).search('SOP').total).toBe(0);
    expect(new SearchIndex(owner).search('luong thuong').total).toBeGreaterThan(0);
    expect(new SearchIndex(member).autocomplete('Lương')).toEqual([]);
  });
  it('rollup chỉ tính bản ghi người xem có quyền', () => {
    const other = ws.createItem(owner, { itemType: 'database', title: 'Chi phí', parentId: DEMO.space, visibility: 'private' });
    const amt = db.addProperty(owner, other.id, { name: 'Số tiền', type: 'number' });
    const r1 = db.addRecord(owner, other.id, { [amt.id]: 1000 }, 'Mật');
    const rel = db.addProperty(owner, DEMO.db, { name: 'Chi phí', type: 'relation', relationDatabaseId: other.id });
    const roll = db.addProperty(owner, DEMO.db, { name: 'Tổng chi', type: 'rollup', rollup: { relationPropId: rel.id, targetPropId: amt.id, fn: 'sum' } });
    const rec = db.records(owner, DEMO.db)[0];
    db.setValue(owner, rec.id, rel.id, [r1.id]);
    expect(db.cellValue(owner, store.get(rec.id, 'item')!, roll).value).toBe(1000);
    expect(db.cellValue(member, store.get(rec.id, 'item')!, roll).value).toBe(0);
    expect(db.relationOptions(member, rel.id)).toEqual([]);
  });
  it('thu hồi quyền chặn truy cập tệp', async () => {
    const [a] = await capture(owner, 1);
    pages.insertCapturedAssets(owner, { workspaceId: DEMO.ws, pageId: DEMO.page }, [a.id]);
    expect((await assets.readAssetBytes(member, blobs, a.id)).state).toBe('ok');
    ws.setVisibility(owner, DEMO.page, 'private');
    await expect(assets.readAssetBytes(member, blobs, a.id)).rejects.toThrow(/quyền/);
  });
});

describe('AC09 — xuất ảnh đã che không lộ dữ liệu', () => {
  it('raster che đặc, bỏ OCR vùng che, không có ảnh gốc/metadata', async () => {
    const [a] = await capture(owner, 1);
    store.patch(a.id, { ocrWords: [{ text: 'Email', x: 0, y: 0, w: 40, h: 10 }, { text: 'mk:BiMat123', x: 50, y: 50, w: 60, h: 10 }], ocrStatus: 'done' } as any);
    assets.setAnnotations(owner, a.id, [{ t: 'redact', x: 45, y: 45, w: 80, h: 20 }]);
    const W = 200, H = 100;
    const px = new Uint8ClampedArray(W * H * 4).fill(200);
    assets.applyRedactionToPixels(px, W, H, [{ x: 45, y: 45, w: 80, h: 20 }]);
    for (let y = 45; y < 65; y++) for (let x = 45; x < 125; x++) expect(px[(y * W + x) * 4]).toBe(0);
    const flat = new Uint8Array([...PNG, 9, 9]);
    const red = await assets.createRedactedExport(owner, blobs, a.id, flat, W, H);
    expect(red.ocrWords.map((w) => w.text)).toEqual(['Email']);
    expect(red.derivedFrom).toBeUndefined();
    expect(red.capture).toBeUndefined();
    const pkg = { files: [{ name: red.name, bytes: (await blobs.get(red.id))!.bytes }], manifest: { name: red.name, ocr: red.ocrWords } };
    expect(assets.auditRedactedPackage(pkg, ['BiMat123'], a.checksum)).toEqual([]);
    expect(new SearchIndex(owner).search('BiMat123').total).toBe(0);
  });
});

describe('AC10 — offline, khởi động lại, đồng bộ không trùng', () => {
  it('ghi offline, restart, kết nối lại', async () => {
    const server = new SyncServer();
    const tr = new LocalTransport(server);
    expect((await applySyncBatch(store, tr, DEMO.ws)).ok).toBe(true);
    const countBefore = server.entities.size;
    tr.online = false;
    const p = ws.createItem(owner, { itemType: 'page', title: 'Ghi chú offline', parentId: DEMO.project });
    pages.insertBlock(owner, p.id, { text: 'Viết khi mất mạng' });
    const [a] = await capture(owner, 1);
    pages.insertCapturedAssets(owner, { workspaceId: DEMO.ws, pageId: p.id }, [a.id]);
    const r1 = await applySyncBatch(store, tr, DEMO.ws);
    expect(r1.ok).toBe(false);
    expect(syncState(store, DEMO.ws, true)).toBe('pending');
    await store.whenSaved();
    const s2 = new Store(persist); await s2.load();
    expect(s2.get(p.id, 'item')!.title).toBe('Ghi chú offline');
    tr.online = true;
    const r2 = await applySyncBatch(s2, tr, DEMO.ws);
    expect(r2.ok).toBe(true);
    // Retry gửi lại cùng lô (giả lập mất phản hồi) không tạo trùng
    server.push(store.ops.filter((o) => o.entityId === p.id));
    expect([...server.entities.values()].filter((e: any) => e.title === 'Ghi chú offline')).toHaveLength(1);
    expect([...server.entities.values()].filter((e: any) => e.kind === 'asset' && e.id === a.id)).toHaveLength(1);
    expect(server.entities.size).toBeGreaterThan(countBefore);
    expect(syncState(s2, DEMO.ws, true)).toBe('synced');
  });
});

describe('AC11 — hai thiết bị cùng sửa', () => {
  async function twoDevices() {
    const server = new SyncServer();
    const tA = new LocalTransport(server);
    await applySyncBatch(store, tA, DEMO.ws);
    const sB = new Store(new MemoryPersistence()); sB.deviceId = 'devB';
    await applySyncBatch(sB, new LocalTransport(server), DEMO.ws);
    return { server, tA, sB, tB: new LocalTransport(server) };
  }
  it('thay đổi độc lập được gộp', async () => {
    const { sB, tA, tB } = await twoDevices();
    const bA = new NoteApp(store, DEMO.owner, DEMO.ws); const bB = new NoteApp(sB, DEMO.member, DEMO.ws);
    const blocks = ws.blocksOf(bA, DEMO.page);
    pages.updateBlock(bA, blocks[1].id, { text: 'Sửa trên máy A' });
    pages.updateBlock(bB, blocks[2].id, { text: 'Sửa trên máy B' });
    ws.togglePin(bA, DEMO.page); ws.togglePin(bB, DEMO.page);
    await applySyncBatch(store, tA, DEMO.ws); await applySyncBatch(sB, tB, DEMO.ws); await applySyncBatch(store, tA, DEMO.ws);
    for (const s of [store, sB]) {
      expect(s.get(blocks[1].id, 'block')!.text).toBe('Sửa trên máy A');
      expect(s.get(blocks[2].id, 'block')!.text).toBe('Sửa trên máy B');
      expect(s.get(DEMO.page, 'item')!.pinnedBy.sort()).toEqual([DEMO.member, DEMO.owner].sort());
    }
  });
  it('sửa cạnh tranh không gộp được → giữ cả hai bản, có luồng hợp nhất', async () => {
    const { sB, tA, tB } = await twoDevices();
    const bA = new NoteApp(store, DEMO.owner, DEMO.ws); const bB = new NoteApp(sB, DEMO.member, DEMO.ws);
    pages.updateBlock(bA, DEMO.anchorBlock, { text: 'Bản của A' });
    pages.updateBlock(bB, DEMO.anchorBlock, { text: 'Bản của B' });
    await applySyncBatch(store, tA, DEMO.ws);
    const r = await applySyncBatch(sB, tB, DEMO.ws);
    expect(r.conflicts).toBe(1);
    const c = sB.list('conflict', (c) => c.status === 'open')[0];
    expect(c.mine.text).toBe('Bản của B');
    expect(c.theirs.text).toBe('Bản của A');
    expect(syncState(sB, DEMO.ws, true)).toBe('attention');
    resolveConflict(sB, c.id, { merged: { text: 'Bản của A + B' } });
    await applySyncBatch(sB, tB, DEMO.ws); await applySyncBatch(store, tA, DEMO.ws);
    expect(store.get(DEMO.anchorBlock, 'block')!.text).toBe('Bản của A + B');
  });
  it('tombstone: gói cũ không hồi sinh mục đã xóa', async () => {
    const { server, sB, tA, tB } = await twoDevices();
    const bA = new NoteApp(store, DEMO.owner, DEMO.ws); const bB = new NoteApp(sB, DEMO.member, DEMO.ws);
    pages.deleteBlocks(bA, [DEMO.anchorBlock]);
    await applySyncBatch(store, tA, DEMO.ws);
    pages.updateBlock(bB, DEMO.anchorBlock, { text: 'sửa trên bản cũ' });
    await applySyncBatch(sB, tB, DEMO.ws);
    expect(server.entities.get(DEMO.anchorBlock)!.deletedAt).toBeTruthy();
  });
});

describe('AC12 — duyệt SOP theo snapshot', () => {
  it('người duyệt thấy đúng snapshot; ban hành đúng revision có ngày rà soát', () => {
    const a = ap.submitApproval(member, DEMO.page, [DEMO.reviewer]);
    const snapText = store.get(a.versionId, 'version')!.snapshot.blocks.map((b) => b.text).join('|');
    pages.updateBlock(member, DEMO.anchorBlock, { text: 'Sửa sau khi gửi duyệt' });
    const reviewer = owner.as(DEMO.reviewer);
    expect(store.get(a.versionId, 'version')!.snapshot.blocks.map((b) => b.text).join('|')).toBe(snapText);
    expect(ap.draftChangedSinceSubmit(reviewer, a.id)).toBe(true);
    expect(() => ap.approveAndPublish(member, a.id)).toThrow(/người duyệt/);
    const v = ap.approveAndPublish(reviewer, a.id, 30);
    expect(v.id).toBe(a.versionId);
    expect(v.readonly).toBe(true);
    const item = store.get(DEMO.page, 'item')!;
    expect(item.publishedVersionId).toBe(a.versionId);
    expect(item.reviewDue! - v.publishedAt!).toBe(30 * 86400000);
    expect(item.docStatus).toBe('draft'); // có thay đổi sau gửi → bản nháp mới
    expect(store.list('notification', (n) => n.userId === DEMO.member && n.type === 'approval').length).toBe(1);
  });
  it('trả về nháp cần lý do', () => {
    const a = ap.submitApproval(member, DEMO.page, [DEMO.reviewer]);
    const reviewer = owner.as(DEMO.reviewer);
    expect(() => ap.returnToDraft(reviewer, a.id, '')).toThrow();
    ap.returnToDraft(reviewer, a.id, 'Thiếu bước kiểm tra');
    expect(store.get(DEMO.page, 'item')!.docStatus).toBe('draft');
  });
});

describe('AC13 — OCR tiếng Việt, truy vấn không dấu, mở đúng vùng, theo quyền', () => {
  it('tìm thấy từ có dấu bằng truy vấn không dấu', async () => {
    const [a] = await capture(owner, 1);
    pages.insertCapturedAssets(owner, { workspaceId: DEMO.ws, pageId: DEMO.privatePage }, [a.id]);
    const engine: assets.OcrEngine = { name: 'giả lập', recognize: async () => [{ text: 'Học viên', x: 10, y: 20, w: 80, h: 16 }, { text: 'chào mừng', x: 100, y: 20, w: 90, h: 16 }] };
    expect(store.get(a.id, 'asset')!.ocrStatus).toBe('queued');
    await assets.processOcrQueue(owner, blobs, engine);
    expect(store.get(a.id, 'asset')!.ocrStatus).toBe('done');
    const hit = new SearchIndex(owner).search('chao mung', { source: 'ocr' }).hits[0];
    expect(hit.anchor?.region).toEqual({ x: 10, y: 20, w: 180, h: 16 });
    expect(hit.snippet).toContain('Học viên chào mừng');
    expect(hit.itemId).toBe(DEMO.privatePage);
    expect(new SearchIndex(member).search('chao mung', { source: 'ocr' }).total).toBe(0);
  });
});

describe('AC14 — sao lưu và phục hồi sang workspace mới', () => {
  it('mở được trang, ảnh, board, map, bản ghi và quan hệ', async () => {
    const [a] = await capture(owner, 1);
    pages.insertCapturedAssets(owner, { workspaceId: DEMO.ws, pageId: DEMO.page }, [a.id]);
    const pkg = await backup.createBackup(owner, blobs);
    expect((await backup.verifyBackup(pkg)).ok).toBe(true);
    const tampered = structuredClone(pkg); (tampered.entities[5] as any).title = 'bị sửa';
    expect((await backup.verifyBackup(tampered)).ok).toBe(false);
    const { workspaceId, idMap } = await backup.restoreBackup(owner, blobs, JSON.parse(JSON.stringify(pkg)));
    const r = new NoteApp(store, DEMO.owner, workspaceId);
    expect(workspaceId).not.toBe(DEMO.ws);
    const page = store.get(idMap.get(DEMO.page)!, 'item')!;
    expect(page.title).toBe('SOP onboarding học viên');
    const img = ws.blocksOf(r, page.id).find((b) => b.type === 'image')!;
    expect((await assets.readAssetBytes(r, blobs, img.props.assetId!)).state).toBe('ok');
    const refBlock = ws.blocksOf(r, page.id).find((b) => b.type === 'ref')!;
    expect(tasks.readReference(r, refBlock.props.refId).state).toBe('ok');
    expect(board.boardObjects(r, idMap.get(DEMO.board)!).length).toBeGreaterThan(3);
    expect(board.boardConnectors(r, idMap.get(DEMO.board)!).every((c) => board.connectorGeometry(r, c))).toBe(true);
    expect(mm.tree(r, idMap.get(DEMO.map)!)!.children.length).toBe(4);
    const v = db.runView(r, db.views(r, idMap.get(DEMO.db)!)[0].id);
    expect(v.records.length).toBe(4);
    expect(db.cellValue(r, v.records[0], v.allProps.find((p) => p.type === 'formula')!).value).toBe(75);
    // dữ liệu gốc không đổi
    expect(store.get(DEMO.page, 'item')!.workspaceId).toBe(DEMO.ws);
  });
});

describe('AC15 — AI đề xuất việc từ biên bản, chỉ tạo sau khi duyệt', () => {
  it('trường thiếu bằng chứng để trống, có nguồn, tôn trọng quyền', () => {
    const sug = ai.suggestTasksFromMeeting(owner, DEMO.meeting);
    expect(sug.length).toBeGreaterThanOrEqual(2);
    const withMention = sug.find((s) => s.title.includes('cập nhật mẫu email'))!;
    expect(withMention.assigneeId).toBe(DEMO.member);
    expect(withMention.due).toBeTruthy();
    const plain = sug.find((s) => s.title.includes('Kiểm tra lại luồng'))!;
    expect(plain.assigneeId).toBeUndefined();
    expect(plain.due).toBeUndefined();
    const before = store.list('task').length;
    ai.applyTaskSuggestions(owner, sug, []);
    expect(store.list('task').length).toBe(before);
    const created = ai.applyTaskSuggestions(owner, sug, [plain.key]);
    expect(created[0].source).toMatchObject({ kind: 'block', id: plain.source.blockId, itemId: DEMO.meeting });
    expect(() => ai.suggestTasksFromMeeting(member.as(DEMO.guest), DEMO.meeting)).toThrow();
    expect(ai.ask(member, 'bảng lương bí mật').status).toBe('insufficient');
    expect(ai.ask(owner, 'email chào mừng').status).toBe('ok');
  });
});

describe('AC16 — bàn phím (tầng lệnh): di chuyển node bằng outline, khối lên/xuống', () => {
  it('moveUpDown/outdent/nudgeBlock', () => {
    const root = mm.rootOf(owner, DEMO.map);
    const kids = mm.childrenOf(owner, root.id);
    mm.moveUpDown(owner, kids[2].id, -1);
    expect(mm.childrenOf(owner, root.id).map((n) => n.id)).toEqual([kids[0].id, kids[2].id, kids[1].id, kids[3].id]);
    const gc = mm.childrenOf(owner, kids[0].id)[0];
    mm.outdent(owner, gc.id);
    expect(store.get(gc.id, 'mapNode')!.parentId).toBe(root.id);
    const bl = ws.blocksOf(owner, DEMO.page);
    pages.nudgeBlock(owner, bl[2].id, -1);
    expect(ws.blocksOf(owner, DEMO.page)[1].id).toBe(bl[2].id);
    // IME tiếng Việt: chuỗi tổ hợp được lưu nguyên dạng NFC
    pages.updateBlock(owner, bl[0].id, { text: 'Tiếng Việt có dấu: ượ ẫ ữ' });
    expect(store.get(bl[0].id, 'block')!.text).toBe('Tiếng Việt có dấu: ượ ẫ ữ');
  });
});

describe('AC17 — biểu mẫu gửi lại và webhook retry chỉ ghi một kết quả', () => {
  it('cùng mã thao tác', () => {
    const props = db.properties(owner, DEMO.db);
    const n0 = db.records(owner, DEMO.db).length;
    const r1 = db.submitForm(member, DEMO.db, 'form-op-1', {}, 'SOP gửi từ form');
    const r2 = db.submitForm(member, DEMO.db, 'form-op-1', {}, 'SOP gửi từ form');
    expect(r2.duplicate).toBe(true);
    expect(r2.record.id).toBe(r1.record.id);
    expect(db.records(owner, DEMO.db).length).toBe(n0 + 1);
    void props;
  });
  it('quy tắc tự động idempotent theo eventId, chặn vòng lặp', () => {
    const ev = { type: 'statusChanged', entityId: DEMO.task, to: 'done', eventId: 'webhook-evt-1' };
    handleEvent(owner, ev); handleEvent(owner, ev);
    expect(store.list('notification', (n) => n.dedupeKey.includes('webhook-evt-1')).length).toBe(1);
    expect(store.list('ruleRun', (r) => r.eventId === 'webhook-evt-1' && r.status === 'ok').length).toBe(1);
    // quy tắc tự kích hoạt lại chính nó bị chặn bởi độ sâu
    store.create('rule', DEMO.ws, { name: 'vòng', enabled: true, trigger: { type: 'statusChanged', to: 'doing' }, conditions: [], actions: [{ type: 'setField', field: 'status', value: 'doing' }] });
    const res = handleEvent(owner, { type: 'statusChanged', entityId: DEMO.task, to: 'doing', eventId: 'loop-1' });
    expect(res.length).toBeGreaterThan(0);
    expect(store.list('ruleRun', (r) => r.eventId.startsWith('loop-1')).length).toBeLessThanOrEqual(4);
  });
});

describe('F01/F02/F11/F13 — điều hướng, soạn thảo, quyền, nhật ký', () => {
  it('không cho chuyển mục vào con của nó, xem trước quyền khi chuyển', () => {
    expect(() => ws.moveItem(owner, DEMO.project, DEMO.page)).toThrow(/con của nó/);
    const pv = ws.previewMove(owner, DEMO.page, DEMO.privatePage);
    expect(pv.ok && pv.lose.length).toBeGreaterThan(0);
  });
  it('undo chỉ hoàn tác thao tác của chính mình', () => {
    pages.updateBlock(owner, DEMO.anchorBlock, { text: 'owner sửa' });
    const other = new NoteApp(store, DEMO.member, DEMO.ws);
    const bl = ws.blocksOf(owner, DEMO.page)[0];
    pages.updateBlock(other, bl.id, { text: 'member sửa' });
    store.actorId = DEMO.owner;
    store.undo();
    expect(store.get(DEMO.anchorBlock, 'block')!.text).toBe('Gửi email chào mừng kèm đường dẫn nhóm học tập.');
    expect(store.get(bl.id, 'block')!.text).toBe('member sửa');
    store.redo();
    expect(store.get(DEMO.anchorBlock, 'block')!.text).toBe('owner sửa');
  });
  it('bình luận mất mốc khi đoạn bị xóa', () => {
    const c = pages.addComment(member, DEMO.page, 'Đoạn này cần rõ hơn @Lan', { blockId: DEMO.anchorBlock, quote: 'email chào mừng' });
    expect(store.list('notification', (n) => n.userId === DEMO.reviewer && n.type === 'mention')).toHaveLength(1);
    pages.deleteBlocks(member, [DEMO.anchorBlock]);
    expect(store.get(c.id, 'comment')!.orphaned).toBe(true);
    expect(ws.resolveLink(member, DEMO.anchorBlock).state).toBe('ok'); // mở trang cha
  });
  it('khách không sửa được; thao tác bị từ chối có nhật ký', () => {
    expect(() => pages.insertBlock(guest, DEMO.page, { text: 'x' })).toThrow();
    expect(store.list('audit', (a) => a.result === 'denied').length).toBeGreaterThan(0);
  });
  it('thùng rác khôi phục về chỗ cũ, link tới mục đã xóa có trạng thái', () => {
    ws.trashItem(owner, DEMO.board);
    expect(ws.resolveLink(owner, DEMO.board).state).toBe('trashed');
    expect(ws.restoreItem(owner, DEMO.board)).toBe(DEMO.project);
    expect(ws.resolveLink(member, DEMO.privatePage).state).toBe('forbidden');
    expect(ws.resolveLink(member, 'khong_ton_tai').state).toBe('missing');
  });
  it('nhân bản cây với ánh xạ liên kết nội bộ', () => {
    const copy = ws.duplicateTree(owner, DEMO.project, { linkMode: 'remap' });
    const kids = ws.children(owner, copy.id);
    expect(kids.map((k) => k.title).sort()).toEqual(ws.children(owner, DEMO.project).map((k) => k.title).sort());
    const dbCopy = kids.find((k) => k.itemType === 'database')!;
    expect(db.records(owner, dbCopy.id).length).toBe(4);
  });
  it('link chia sẻ: giới hạn người nhận, hết hạn, thu hồi', () => {
    const l = ws.createShareLink(owner, DEMO.page, { role: 'view', recipients: ['a@x.vn'], expiresAt: Date.now() + 1000 });
    expect(ws.checkShareLink(owner, l.token, 'b@x.vn').ok).toBe(false);
    expect(ws.checkShareLink(owner, l.token, 'a@x.vn').ok).toBe(true);
    ws.revokeShareLink(owner, l.id);
    expect(ws.checkShareLink(owner, l.token, 'a@x.vn').ok).toBe(false);
  });
  it('nghỉ việc: khóa thành viên, chuyển tài liệu', () => {
    const p = ws.createItem(member, { itemType: 'page', title: 'Của Nam', parentId: DEMO.project });
    expect(ws.offboardMember(owner, DEMO.member, DEMO.owner)).toBeGreaterThan(0);
    expect(store.get(p.id, 'item')!.ownerId).toBe(DEMO.owner);
    expect(() => pages.insertBlock(member, p.id, { text: 'x' })).toThrow();
  });
  it('nhắc việc không tạo trùng khi chạy lại', () => {
    store.now = () => Date.now() + 2 * 86400000;
    tasks.runReminders(owner); tasks.runReminders(owner);
    expect(store.list('notification', (n) => n.dedupeKey === `reminder:${DEMO.task}:r1`)).toHaveLength(1);
  });
  it('workspace cá nhân tạo được', () => {
    const w = createWorkspace(store, { name: 'Cá nhân', mode: 'personal', userId: 'u_x', userName: 'X' });
    expect(store.get(w.id, 'workspace')!.workspaceId).toBe(w.id);
  });
});
