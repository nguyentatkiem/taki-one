import { it, expect } from 'vitest';
import { Store, MemoryPersistence } from '../../src/core/store';
import { seedDemo, DEMO } from '../../src/core/seed';
import { NoteApp } from '../../src/core/app';
import { SyncServer, LocalTransport, applySyncBatch } from '../../src/core/sync';
import { addProperty, addRecord, changePropertyType, schemaConflictInfo, resolveSchemaConflict, records } from '../../src/core/database';
import { addChild, setGroupNote, exportMarkdown, exportOpml, parseMarkdownOutline, parseOpml, importOutline, rootOf } from '../../src/core/mindmap';

it('F12: hai thiết bị đổi cùng thuộc tính sang kiểu khác nhau → xung đột schema, chọn một kiểu thì dữ liệu được chuyển lại đúng kiểu, không mất giá trị', async () => {
  const server = new SyncServer();
  const sA = new Store(new MemoryPersistence()); const a = seedDemo(sA);
  const prop = addProperty(a, DEMO.db, { name: 'Thời lượng', type: 'text' });
  const r1 = addRecord(a, DEMO.db, { [prop.id]: '45' }, 'Bài 1');
  const r2 = addRecord(a, DEMO.db, { [prop.id]: 'nửa giờ' }, 'Bài 2');
  await applySyncBatch(sA, new LocalTransport(server), DEMO.ws);
  const sB = new Store(new MemoryPersistence()); sB.deviceId = 'B';
  await applySyncBatch(sB, new LocalTransport(server), DEMO.ws);
  const b = new NoteApp(sB, DEMO.owner, DEMO.ws);
  // A đổi sang số, B đổi sang chọn một — cùng lúc, offline
  changePropertyType(a, prop.id, 'number');
  changePropertyType(b, prop.id, 'select');
  await applySyncBatch(sA, new LocalTransport(server), DEMO.ws);
  await applySyncBatch(sB, new LocalTransport(server), DEMO.ws);
  const conf = sB.list('conflict', (c) => c.entityId === prop.id && c.status === 'open')[0];
  expect(conf).toBeTruthy();
  const info = schemaConflictInfo(b, conf.id)!;
  expect([info.theirs, info.mine]).toEqual(['number', 'select']);
  // B chọn giữ kiểu của máy chủ (số): giá trị được chuyển lại; giá trị không chuyển được nằm ở trường dự phòng
  resolveSchemaConflict(b, conf.id, 'theirs');
  const p = sB.get(prop.id, 'property')!;
  expect(p.type).toBe('number');
  const vals = Object.fromEntries(records(b, DEMO.db).filter((r) => [r1.id, r2.id].includes(r.id)).map((r) => [r.title, [r.values?.[prop.id], r.values?.[prop.id + ':raw']]]));
  expect(vals['Bài 1'][0]).toBe(45);
  expect(vals['Bài 2']).toEqual([null, 'nửa giờ']);
  expect(sB.get(conf.id, 'conflict')!.status).toBe('resolved');
  expect(sB.list('conflict', (c) => c.status === 'open').length).toBe(0); // xung đột giá trị do đổi kiểu được đóng cùng
  await applySyncBatch(sB, new LocalTransport(server), DEMO.ws);
  await applySyncBatch(sA, new LocalTransport(server), DEMO.ws);
  expect(sA.get(prop.id, 'property')!.type).toBe('number');
});

it('F07: ghi chú nhóm cho các nhánh con — lưu, xuất/nhập Markdown và OPML giữ nguyên', () => {
  const s = new Store(new MemoryPersistence()); const app = seedDemo(s);
  const root = rootOf(app, DEMO.map)!;
  const g = addChild(app, root.id, 'Giai đoạn triển khai');
  addChild(app, g.id, 'Thu thập dữ liệu'); addChild(app, g.id, 'Huấn luyện agent');
  expect(() => setGroupNote(app, addChild(app, root.id, 'Lá').id, 'x')).toThrow(/chưa có node con/);
  setGroupNote(app, g.id, 'Quý 1');
  expect(s.get(g.id, 'mapNode')!.groupNote).toBe('Quý 1');
  const md = exportMarkdown(app, DEMO.map).text;
  expect(md).toContain('- Giai đoạn triển khai {nhóm: Quý 1}');
  const parsed = parseMarkdownOutline(md);
  const find = (ns: any[]): any => ns.flatMap((n) => [n, ...find(n.children)]);
  expect(find(parsed).find((n: any) => n.label === 'Giai đoạn triển khai').groupNote).toBe('Quý 1');
  const op = parseOpml(exportOpml(app, DEMO.map).text);
  expect(find(op).find((n: any) => n.label === 'Giai đoạn triển khai').groupNote).toBe('Quý 1');
  const n = importOutline(app, DEMO.map, root.id, [{ label: 'Nhập', children: [{ label: 'a', children: [] }], groupNote: 'Nhóm nhập' }]);
  expect(n).toBe(2);
  expect(s.list('mapNode', (x) => x.label === 'Nhập')[0].groupNote).toBe('Nhóm nhập');
  setGroupNote(app, g.id, '');
  expect(s.get(g.id, 'mapNode')!.groupNote).toBeUndefined();
});
