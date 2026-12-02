import { NoteApp, ValidationError, PermissionError } from './app';
import type { FilterCond, FilterGroup, ID, Item, Property, PropType, View } from './types';
import { canRead } from './permissions';
import { createItem } from './workspace';
import { evalFormula, parseFormula, propDeps, FormulaError, namesToIds } from './formula';
import { csvParse, fold, uid } from './util';
import { handleEvent } from './automation';

export function properties(app: NoteApp, dbId: ID) {
  return app.store.list('property', (p) => p.databaseId === dbId).sort((a, b) => a.order - b.order);
}
export function views(app: NoteApp, dbId: ID) { return app.store.list('view', (v) => v.databaseId === dbId).sort((a, b) => a.order - b.order); }

/** Bản ghi người dùng được xem (bản ghi là item con của database). */
export function records(app: NoteApp, dbId: ID): Item[] {
  return app.store.list('item', (i) => i.itemType === 'record' && i.databaseId === dbId)
    .filter((r) => canRead(app.store, app.userId, r.id))
    .sort((a, b) => a.order - b.order);
}

export function addProperty(app: NoteApp, dbId: ID, data: Partial<Property> & { name: string; type: PropType }) {
  app.require(dbId, 'edit', 'sửa cấu trúc');
  if (properties(app, dbId).some((p) => p.name === data.name)) throw new ValidationError('Tên thuộc tính đã tồn tại');
  const props = properties(app, dbId);
  const p = { ...data } as Partial<Property>;
  if (data.type === 'formula') {
    p.formula = namesToIds(data.formula ?? '0', props);
    parseFormula(p.formula);
  }
  if (data.type === 'status' && !data.options) p.options = [
    { id: 'todo', label: 'Cần làm', color: '#94a3b8' }, { id: 'doing', label: 'Đang làm', color: '#3b82f6' },
    { id: 'waiting', label: 'Chờ phản hồi', color: '#f59e0b' }, { id: 'done', label: 'Hoàn thành', color: '#22c55e' }];
  const prop = app.store.create('property', app.workspaceId, { order: props.length, schemaVersion: 1, ...p, databaseId: dbId } as any);
  if (prop.type === 'formula' && formulaCycle(app, dbId)) { app.store.destroy(prop.id); throw new ValidationError('Công thức tạo vòng phụ thuộc'); }
  return prop;
}

export function formulaCycle(app: NoteApp, dbId: ID): boolean {
  const props = properties(app, dbId).filter((p) => p.type === 'formula');
  const deps = new Map<ID, ID[]>();
  for (const p of props) { try { deps.set(p.id, [...propDeps(parseFormula(p.formula ?? '0'))]); } catch { deps.set(p.id, []); } }
  const state = new Map<ID, number>();
  const visit = (id: ID): boolean => {
    if (state.get(id) === 1) return true;
    if (state.get(id) === 2) return false;
    state.set(id, 1);
    for (const d of deps.get(id) ?? []) if (deps.has(d) && visit(d)) return true;
    state.set(id, 2);
    return false;
  };
  return props.some((p) => visit(p.id));
}

/** Xem trước tác động khi xóa / đổi kiểu thuộc tính. */
export function previewPropertyChange(app: NoteApp, propId: ID, newType?: PropType) {
  const p = app.store.get(propId, 'property');
  if (!p) throw new ValidationError('Không có thuộc tính');
  const rs = records(app, p.databaseId).filter((r) => r.values?.[propId] !== undefined && r.values?.[propId] !== null && r.values?.[propId] !== '');
  if (!newType) return { affected: rs.length, lossy: rs.length, samples: rs.slice(0, 5).map((r) => ({ title: r.title, from: r.values![propId], to: null })) };
  const conv = rs.map((r) => ({ title: r.title, from: r.values![propId], to: convertValue(r.values![propId], newType) }));
  return { affected: rs.length, lossy: conv.filter((c) => c.to === null).length, samples: conv.slice(0, 5) };
}

export function convertValue(v: unknown, t: PropType): unknown {
  if (v === null || v === undefined) return null;
  switch (t) {
    case 'number': case 'currency': { if (typeof v === 'number') return v; const s = String(v).replace(/[\s.](?=\d{3}\b)/g, '').replace(/[^\d.,-]/g, '').replace(',', '.'); const n = Number(s); return s !== '' && Number.isFinite(n) ? n : null; }
    case 'checkbox': return v === true || ['true', '1', 'x', 'có', 'yes'].includes(fold(String(v)));
    case 'date': case 'due': { if (typeof v === 'number') return v; const d = Date.parse(String(v)); return Number.isFinite(d) ? d : null; }
    case 'multiSelect': return Array.isArray(v) ? v : String(v).split(/[,;]/).map((s) => s.trim()).filter(Boolean);
    case 'select': case 'status': return Array.isArray(v) ? v[0] ?? null : String(v);
    default: return Array.isArray(v) ? v.join(', ') : String(v);
  }
}

export function changePropertyType(app: NoteApp, propId: ID, newType: PropType) {
  const p = app.store.get(propId, 'property')!;
  app.require(p.databaseId, 'edit', 'đổi kiểu');
  app.store.tx('changeType', () => {
    for (const r of app.store.list('item', (r) => r.databaseId === p.databaseId && r.itemType === 'record')) {
      const old = r.values?.[propId];
      if (old === undefined) continue;
      const nv = convertValue(old, newType);
      // giữ giá trị gốc trong trường dự phòng để tránh mất dữ liệu
      app.store.patch<'item'>(r.id, { values: { ...r.values, [propId]: nv, ...(nv === null ? { [propId + ':raw']: old } : {}) } });
    }
    app.store.patch<'property'>(propId, { type: newType, schemaVersion: p.schemaVersion + 1 });
  });
}

export function deleteProperty(app: NoteApp, propId: ID) {
  const p = app.store.get(propId, 'property');
  if (!p) return;
  if (p.type === 'title') throw new ValidationError('Không xóa được trường tiêu đề');
  app.require(p.databaseId, 'edit', 'xóa thuộc tính');
  app.store.destroy(propId);
}

export function addRecord(app: NoteApp, dbId: ID, values: Record<ID, unknown> = {}, title = ''): Item {
  app.require(dbId, 'edit', 'thêm bản ghi');
  const props = properties(app, dbId);
  const v: Record<ID, unknown> = {};
  for (const p of props) if (p.defaultValue !== undefined) v[p.id] = p.defaultValue;
  Object.assign(v, values);
  const titleProp = props.find((p) => p.type === 'title');
  const t = title || (titleProp ? String(v[titleProp.id] ?? '') : '');
  validateRecord(props, v, t);
  return createItem(app, { itemType: 'record', title: t, parentId: dbId, extra: { databaseId: dbId, values: v } });
}

function validateRecord(props: Property[], v: Record<ID, unknown>, title: string) {
  for (const p of props) {
    const val = p.type === 'title' ? title : v[p.id];
    if (p.required && (val === undefined || val === null || val === '' || (Array.isArray(val) && !val.length))) throw new ValidationError(`Trường "${p.name}" là bắt buộc`);
    if (val === undefined || val === null || val === '') continue;
    if ((p.type === 'number' || p.type === 'currency') && typeof val !== 'number') throw new ValidationError(`"${p.name}" phải là số`);
    if ((p.type === 'date' || p.type === 'due') && typeof val !== 'number') throw new ValidationError(`"${p.name}" phải là ngày`);
    if (p.type === 'url' && !/^https?:\/\//.test(String(val))) throw new ValidationError(`"${p.name}" phải là URL http(s)`);
    if ((p.type === 'select' || p.type === 'status') && p.options && !p.options.some((o) => o.id === val)) throw new ValidationError(`"${p.name}" có giá trị không hợp lệ`);
  }
}

export function setValue(app: NoteApp, recordId: ID, propId: ID, value: unknown) {
  const r = app.store.get(recordId, 'item');
  if (!r || r.itemType !== 'record') throw new ValidationError('Không có bản ghi');
  app.require(recordId, 'edit', 'sửa bản ghi');
  const props = properties(app, r.databaseId!);
  const p = props.find((x) => x.id === propId);
  if (!p) throw new ValidationError('Không có thuộc tính');
  if (p.type === 'formula' || p.type === 'rollup') throw new ValidationError('Trường tính toán không sửa trực tiếp');
  const next = { ...r.values, [propId]: value };
  const title = p.type === 'title' ? String(value ?? '') : r.title;
  validateRecord(props, next, title);
  return app.store.tx('setValue', () => {
    const before = r.values?.[propId];
    const n = app.store.patch<'item'>(recordId, { values: next, title });
    if (p.type === 'status' && before !== value) handleEvent(app, { type: 'statusChanged', entityId: recordId, to: String(value), eventId: `status:${recordId}:${n.rev}`, databaseId: r.databaseId });
    return n;
  });
}

/** Giá trị đã tính (công thức, rollup). Lỗi trả về theo ô. */
export function cellValue(app: NoteApp, record: Item, prop: Property, depth = 0): { value: unknown; error?: string } {
  if (prop.type === 'title') return { value: record.title };
  if (prop.type === 'formula') {
    if (depth > 8) return { value: null, error: 'Vòng phụ thuộc' };
    try {
      const props = properties(app, record.databaseId!);
      const ast = parseFormula(prop.formula ?? '0');
      const v = evalFormula(ast, (id) => {
        const q = props.find((x) => x.id === id);
        if (!q) throw new FormulaError('Thuộc tính đã bị xóa');
        return cellValue(app, record, q, depth + 1).value as any;
      }, app.store.now());
      return { value: v };
    } catch (e: any) { return { value: null, error: e.message }; }
  }
  if (prop.type === 'rollup' && prop.rollup) {
    const rel = app.store.get(prop.rollup.relationPropId, 'property');
    const ids = (record.values?.[prop.rollup.relationPropId] as ID[] | undefined) ?? [];
    // Chỉ tính trên bản ghi người dùng có quyền xem (không rò dữ liệu).
    const targets = ids.map((id) => app.store.get(id, 'item')).filter((t): t is Item => !!t && canRead(app.store, app.userId, t.id));
    const tp = app.store.get(prop.rollup.targetPropId, 'property');
    const vals = targets.map((t) => (tp ? cellValue(app, t, tp, depth + 1).value : null)).filter((v) => v !== null && v !== undefined && v !== '');
    if (!rel) return { value: null, error: 'Quan hệ đã bị xóa' };
    switch (prop.rollup.fn) {
      case 'count': return { value: targets.length };
      case 'sum': return { value: vals.reduce((s: number, v) => s + Number(v), 0) };
      case 'min': return { value: vals.length ? Math.min(...vals.map(Number)) : null };
      case 'max': return { value: vals.length ? Math.max(...vals.map(Number)) : null };
      case 'latest': return { value: vals.length ? Math.max(...vals.map(Number)) : null };
    }
  }
  return { value: record.values?.[prop.id] ?? null };
}

function matchCond(app: NoteApp, r: Item, c: FilterCond, props: Property[]): boolean {
  const p = props.find((x) => x.id === c.propId);
  if (!p) return true;
  const v = cellValue(app, r, p).value;
  switch (c.op) {
    case 'eq': return Array.isArray(v) ? v.includes(c.value) : v === c.value;
    case 'neq': return Array.isArray(v) ? !v.includes(c.value) : v !== c.value;
    case 'contains': return fold(Array.isArray(v) ? v.join(' ') : String(v ?? '')).includes(fold(String(c.value ?? '')));
    case 'gt': return Number(v) > Number(c.value);
    case 'lt': return Number(v) < Number(c.value);
    case 'empty': return v === null || v === undefined || v === '' || (Array.isArray(v) && !v.length);
    case 'notEmpty': return !(v === null || v === undefined || v === '' || (Array.isArray(v) && !v.length));
    case 'checked': return !!v === (c.value ?? true);
  }
}

export function matchGroup(app: NoteApp, r: Item, g: FilterGroup, props: Property[]): boolean {
  if (!g.conds.length) return true;
  const res = g.conds.map((c) => ('mode' in c ? matchGroup(app, r, c, props) : matchCond(app, r, c, props)));
  return g.mode === 'and' ? res.every(Boolean) : res.some(Boolean);
}

export function runView(app: NoteApp, viewId: ID) {
  const v = app.store.get(viewId, 'view');
  if (!v) throw new ValidationError('Không có view');
  app.require(v.databaseId, 'view', 'xem dữ liệu');
  const props = properties(app, v.databaseId);
  let rs = records(app, v.databaseId).filter((r) => matchGroup(app, r, v.filter, props));
  if (v.sorts.length) {
    rs = [...rs].sort((a, b) => {
      for (const s of v.sorts) {
        const p = props.find((x) => x.id === s.propId); if (!p) continue;
        const va = cellValue(app, a, p).value as any, vb = cellValue(app, b, p).value as any;
        if (va === vb) continue;
        const r = va === null || va === undefined ? 1 : vb === null || vb === undefined ? -1 : typeof va === 'string' ? va.localeCompare(vb, 'vi') : va < vb ? -1 : 1;
        return s.dir === 'asc' ? r : -r;
      }
      return a.order - b.order;
    });
  }
  let groups: { key: string; label: string; color?: string; records: Item[] }[] | undefined;
  if (v.groupBy) {
    const gp = props.find((p) => p.id === v.groupBy);
    if (gp) {
      const opts = gp.options ?? [];
      const keys = gp.type === 'checkbox' ? [{ id: 'true', label: 'Đã chọn', color: '' }, { id: 'false', label: 'Chưa chọn', color: '' }] : opts.length ? opts : [...new Set(rs.map((r) => String(cellValue(app, r, gp).value ?? '')))].map((k) => ({ id: k, label: k || 'Trống', color: '' }));
      groups = keys.map((o) => ({ key: o.id, label: o.label, color: o.color, records: rs.filter((r) => { const val = cellValue(app, r, gp).value; return Array.isArray(val) ? val.includes(o.id) : String(val ?? (gp.type === 'checkbox' ? false : '')) === o.id; }) }));
      const none = rs.filter((r) => { const val = cellValue(app, r, gp).value; return (val === null || val === undefined || val === '') && gp.type !== 'checkbox'; });
      if (none.length && opts.length) groups.push({ key: '', label: 'Chưa có', records: none });
    }
  }
  return { view: v, props: props.filter((p) => !v.hidden.includes(p.id)), allProps: props, records: rs, groups };
}

export function updateView(app: NoteApp, viewId: ID, patch: Partial<View>) {
  const v = app.store.get(viewId, 'view')!;
  app.require(v.databaseId, 'edit', 'lưu view');
  return app.store.patch<'view'>(viewId, patch);
}

export function addView(app: NoteApp, dbId: ID, name: string, layout: View['layout']) {
  app.require(dbId, 'edit', 'thêm view');
  const props = properties(app, dbId);
  const groupBy = layout === 'kanban' ? props.find((p) => p.type === 'status' || p.type === 'select')?.id : undefined;
  const dateProp = layout === 'calendar' || layout === 'timeline' ? props.find((p) => p.type === 'date' || p.type === 'due')?.id : undefined;
  return app.store.create('view', app.workspaceId, { databaseId: dbId, name, layout, filter: { mode: 'and', conds: [] }, sorts: [], hidden: [], order: views(app, dbId).length, groupBy, dateProp });
}

/** Kéo thẻ Kanban sang cột: cập nhật trường nhóm nếu ánh xạ hợp lệ. */
export function moveCard(app: NoteApp, viewId: ID, recordId: ID, toGroupKey: string) {
  const v = app.store.get(viewId, 'view')!;
  const gp = v.groupBy ? app.store.get(v.groupBy, 'property') : undefined;
  if (!gp) throw new ValidationError('View chưa có trường nhóm');
  if (gp.type === 'formula' || gp.type === 'rollup') throw new ValidationError('Không thể kéo theo trường tính toán');
  let value: unknown = toGroupKey === '' ? null : toGroupKey;
  if (gp.type === 'checkbox') value = toGroupKey === 'true';
  if (gp.type === 'multiSelect') { const r = app.store.get(recordId, 'item')!; value = toGroupKey ? [toGroupKey] : []; void r; }
  return setValue(app, recordId, gp.id, value);
}

/** Đổi ngày trên lịch/timeline. Nếu phải đổi nhiều trường ngày, trả về câu hỏi xác nhận. */
export function moveOnCalendar(app: NoteApp, viewId: ID, recordId: ID, newStart: number, confirmMulti = false) {
  const v = app.store.get(viewId, 'view')!;
  if (!v.dateProp) throw new ValidationError('View chưa chọn trường ngày');
  const r = app.store.get(recordId, 'item')!;
  const start = r.values?.[v.dateProp] as number | undefined;
  if (v.endDateProp && r.values?.[v.endDateProp] && !confirmMulti) return { needsConfirm: true, fields: [v.dateProp, v.endDateProp] };
  app.store.tx('moveOnCalendar', () => {
    setValue(app, recordId, v.dateProp!, newStart);
    if (v.endDateProp && start !== undefined && r.values?.[v.endDateProp]) setValue(app, recordId, v.endDateProp, (r.values[v.endDateProp] as number) + (newStart - start));
  });
  return { needsConfirm: false };
}

/** Sửa hàng loạt: preview trước, apply sau. */
export function bulkEditPreview(app: NoteApp, recordIds: ID[], propId: ID, value: unknown) {
  const p = app.store.get(propId, 'property')!;
  const ok: { id: ID; title: string; from: unknown }[] = []; const errors: { id: ID; title: string; error: string }[] = [];
  for (const id of recordIds) {
    const r = app.store.get(id, 'item');
    if (!r) continue;
    if (!canRead(app.store, app.userId, id) || app.role(id) === 'view' || app.role(id) === 'comment') { errors.push({ id, title: r.title, error: 'Không có quyền sửa' }); continue; }
    try { validateRecord([p], { ...r.values, [propId]: value }, r.title); ok.push({ id, title: r.title, from: r.values?.[propId] }); } catch (e: any) { errors.push({ id, title: r.title, error: e.message }); }
  }
  return { ok, errors };
}
export function bulkEditApply(app: NoteApp, recordIds: ID[], propId: ID, value: unknown) {
  const pv = bulkEditPreview(app, recordIds, propId, value);
  app.store.tx('bulkEdit', () => { for (const r of pv.ok) setValue(app, r.id, propId, value); });
  return pv;
}

/**
 * Nhập CSV có ánh xạ cột, khóa trùng, báo lỗi theo dòng. Nhập lại không tạo trùng mục đã thành công (khóa + opKey).
 */
export function importCsv(app: NoteApp, dbId: ID, csv: string, opts: { mapping: Record<string, ID | ''>; keyColumn?: string; onDuplicate: 'skip' | 'update'; batchKey?: string; dryRun?: boolean }) {
  app.require(dbId, 'edit', 'nhập dữ liệu');
  const rows = csvParse(csv);
  const [header, ...body] = rows;
  if (!header) throw new ValidationError('Tệp trống');
  const props = properties(app, dbId);
  const titleProp = props.find((p) => p.type === 'title')!;
  const keyIdx = opts.keyColumn ? header.indexOf(opts.keyColumn) : -1;
  const keyProp = opts.keyColumn ? opts.mapping[opts.keyColumn] : undefined;
  const results: { row: number; key?: string; status: 'created' | 'updated' | 'skipped' | 'error'; message?: string; id?: ID }[] = [];
  const existing = records(app, dbId);
  const run = () => body.forEach((cells, i) => {
    const rowNo = i + 2;
    try {
      const values: Record<ID, unknown> = {};
      let title = '';
      header.forEach((h, ci) => {
        const pid = opts.mapping[h];
        if (!pid) return;
        const p = props.find((x) => x.id === pid)!;
        const raw = cells[ci] ?? '';
        if (p.type === 'title') title = raw.trim();
        else if (raw.trim() !== '') {
          let v = convertValue(raw.trim(), p.type);
          if ((p.type === 'select' || p.type === 'status') && p.options) { const o = p.options.find((o) => fold(o.label) === fold(String(v)) || o.id === v); if (!o) throw new ValidationError(`Giá trị "${raw}" không có trong "${p.name}"`); v = o.id; }
          if (v === null) throw new ValidationError(`Cột "${h}": "${raw}" không đúng kiểu ${p.type}`);
          values[pid] = v;
        }
      });
      const key = keyIdx >= 0 ? (cells[keyIdx] ?? '').trim() : undefined;
      const opKey = opts.batchKey ? `${opts.batchKey}:${key ?? rowNo}` : undefined;
      const dup = key ? existing.find((r) => (keyProp === titleProp.id ? r.title : String(r.values?.[keyProp!] ?? '')) === key) : undefined;
      if (opKey && app.store.list('formSubmission', (f) => f.opKey === opKey).length) { results.push({ row: rowNo, key, status: 'skipped', message: 'Đã nhập ở lần trước' }); return; }
      if (dup) {
        if (opts.onDuplicate === 'skip') { results.push({ row: rowNo, key, status: 'skipped', message: 'Trùng khóa', id: dup.id }); return; }
        if (!opts.dryRun) app.store.tx('importUpdate', () => { app.store.patch<'item'>(dup.id, { title: title || dup.title, values: { ...dup.values, ...values } }); if (opKey) app.store.create('formSubmission', app.workspaceId, { databaseId: dbId, opKey, recordId: dup.id }); });
        results.push({ row: rowNo, key, status: 'updated', id: dup.id });
        return;
      }
      if (opts.dryRun) { validateRecord(props, values, title); results.push({ row: rowNo, key, status: 'created' }); return; }
      const rec = app.store.tx('importRow', () => { const r = addRecord(app, dbId, values, title); if (opKey) app.store.create('formSubmission', app.workspaceId, { databaseId: dbId, opKey, recordId: r.id }); return r; });
      existing.push(rec);
      results.push({ row: rowNo, key, status: 'created', id: rec.id });
    } catch (e: any) {
      results.push({ row: rowNo, status: 'error', message: e.message });
    }
  });
  run();
  if (!opts.dryRun) app.store.create('importJob', app.workspaceId, { source: 'csv', status: 'done', results });
  return { results, summary: { created: results.filter((r) => r.status === 'created').length, updated: results.filter((r) => r.status === 'updated').length, skipped: results.filter((r) => r.status === 'skipped').length, errors: results.filter((r) => r.status === 'error').length } };
}

/** Biểu mẫu nội bộ: gửi lại cùng mã thao tác không tạo bản ghi trùng. */
export function submitForm(app: NoteApp, dbId: ID, opKey: string, values: Record<ID, unknown>, title: string) {
  const prior = app.store.list('formSubmission', (f) => f.opKey === opKey && f.databaseId === dbId)[0];
  if (prior) return { record: app.store.get(prior.recordId, 'item')!, duplicate: true };
  return app.store.tx('submitForm', () => {
    const record = addRecord(app, dbId, values, title);
    app.store.create('formSubmission', app.workspaceId, { databaseId: dbId, opKey, recordId: record.id });
    handleEvent(app, { type: 'formSubmitted', entityId: record.id, eventId: 'form:' + opKey, databaseId: dbId });
    return { record, duplicate: false };
  });
}

/** Thống kê theo nhóm cho trang báo cáo. */
export function chartData(app: NoteApp, dbId: ID, groupProp: ID, valueProp?: ID, fn: 'count' | 'sum' = 'count') {
  const props = properties(app, dbId);
  const gp = props.find((p) => p.id === groupProp)!;
  const vp = valueProp ? props.find((p) => p.id === valueProp) : undefined;
  const rs = records(app, dbId);
  const map = new Map<string, number>();
  for (const r of rs) {
    const k = cellValue(app, r, gp).value;
    const keys = Array.isArray(k) ? k : [k ?? '—'];
    for (const kk of keys) {
      const label = gp.options?.find((o) => o.id === kk)?.label ?? String(kk);
      map.set(label, (map.get(label) ?? 0) + (fn === 'sum' && vp ? Number(cellValue(app, r, vp).value ?? 0) : 1));
    }
  }
  return { total: rs.length, unit: fn === 'sum' && vp ? vp.name : 'bản ghi', rows: [...map.entries()].map(([label, value]) => ({ label, value })) };
}

export function relationOptions(app: NoteApp, propId: ID) {
  const p = app.store.get(propId, 'property');
  if (!p?.relationDatabaseId) return [];
  if (!canRead(app.store, app.userId, p.relationDatabaseId)) return [];
  return records(app, p.relationDatabaseId);
}

export function newOptionId() { return uid('opt'); }
export { PermissionError };

// ---------- F12: xung đột đổi schema ----------
/** Xung đột đổi kiểu thuộc tính: hai thiết bị đổi cùng một thuộc tính sang kiểu khác nhau. */
export function schemaConflictInfo(app: NoteApp, conflictId: ID) {
  const c = app.store.get(conflictId, 'conflict');
  if (!c || c.entityKind !== 'property' || !c.fields.includes('type')) return null;
  const p = app.store.get(c.entityId, 'property');
  if (!p) return null;
  const mine = c.mine.type as PropType, theirs = c.theirs.type as PropType;
  return { property: p, mine, theirs, previewMine: previewPropertyChange(app, p.id, mine), previewTheirs: previewPropertyChange(app, p.id, theirs) };
}

/**
 * Giải xung đột schema: chọn một kiểu rồi CHUYỂN ĐỔI LẠI toàn bộ giá trị theo kiểu đó (giá trị không chuyển được
 * giữ ở trường dự phòng), tăng schemaVersion, đánh dấu đã giải. Khác với chọn bản thường: dữ liệu luôn khớp schema.
 */
export function resolveSchemaConflict(app: NoteApp, conflictId: ID, choice: 'mine' | 'theirs') {
  const info = schemaConflictInfo(app, conflictId);
  if (!info) throw new ValidationError('Không phải xung đột đổi kiểu thuộc tính');
  const target = choice === 'mine' ? info.mine : info.theirs;
  app.store.tx('resolveSchemaConflict', () => {
    // khôi phục giá trị gốc từ trường dự phòng (nếu lần đổi kiểu trước làm mất) trước khi chuyển đổi lại
    for (const r of app.store.list('item', (r) => r.databaseId === info.property.databaseId && r.itemType === 'record')) {
      const raw = r.values?.[info.property.id + ':raw'];
      if (raw !== undefined && (r.values?.[info.property.id] === null || r.values?.[info.property.id] === undefined)) {
        const { [info.property.id + ':raw']: _drop, ...rest } = r.values!; void _drop;
        app.store.patch<'item'>(r.id, { values: { ...rest, [info.property.id]: raw } });
      }
    }
    changePropertyType(app, info.property.id, target);
    const other = Object.fromEntries(Object.entries(choice === 'mine' ? app.store.get(conflictId, 'conflict')!.mine : {}).filter(([k]) => k !== 'type'));
    if (Object.keys(other).length) app.store.patch<'property'>(info.property.id, other as any);
    app.store.patch<'conflict'>(conflictId, { status: 'resolved' });
    // Xung đột giá trị bản ghi chỉ do lần đổi kiểu này gây ra: đã chuyển lại theo kiểu thống nhất → đóng luôn
    const pid = info.property.id, keys = new Set([pid, pid + ':raw']);
    for (const c of app.store.list('conflict', (c) => c.status === 'open' && c.entityKind === 'item' && c.fields.length === 1 && c.fields[0] === 'values')) {
      const rec = app.store.get(c.entityId, 'item');
      if (rec?.databaseId !== info.property.databaseId) continue;
      const a = (c.mine.values ?? {}) as Record<string, unknown>, b = (c.theirs.values ?? {}) as Record<string, unknown>;
      const diff = [...new Set([...Object.keys(a), ...Object.keys(b)])].filter((k) => JSON.stringify(a[k]) !== JSON.stringify(b[k]));
      if (diff.every((k) => keys.has(k))) app.store.patch<'conflict'>(c.id, { status: 'resolved' });
    }
  });
  return target;
}
