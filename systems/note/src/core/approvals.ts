import { NoteApp, ValidationError, PermissionError } from './app';
import type { ID } from './types';
import { snapshotPage } from './pages';
import { canRead } from './permissions';
import { DAY } from './util';
import { handleEvent } from './automation';

/** Gửi duyệt: tạo snapshot chỉ đọc, gán người duyệt. Người khác sửa bản nháp không ảnh hưởng snapshot. */
export function submitApproval(app: NoteApp, itemId: ID, reviewerIds: ID[], note = '') {
  const item = app.require(itemId, 'edit', 'gửi duyệt');
  if (!reviewerIds.length) throw new ValidationError('Chọn ít nhất một người duyệt');
  for (const r of reviewerIds) if (!canRead(app.store, r, itemId)) throw new ValidationError('Người duyệt chưa có quyền xem tài liệu');
  return app.store.tx('submitApproval', () => {
    for (const a of app.store.list('approval', (a) => a.itemId === itemId && a.status === 'pending')) app.store.patch<'approval'>(a.id, { status: 'superseded' });
    const v = snapshotPage(app, itemId, 'Gửi duyệt', 'submitted', true);
    const ap = app.store.create('approval', app.workspaceId, { itemId, versionId: v.id, status: 'pending', reviewerIds, submittedBy: app.userId, notes: note ? [{ by: app.userId, at: app.store.now(), text: note }] : [] });
    app.store.patch<'item'>(itemId, { docStatus: 'pending' });
    for (const r of reviewerIds) app.notify(r, 'approval', `Cần duyệt: ${item.title} (v${v.number})`, itemId, 'approval:' + ap.id + ':' + r);
    app.audit('approval:submit', itemId, 'ok', v.id);
    return ap;
  });
}

function getPending(app: NoteApp, approvalId: ID) {
  const a = app.store.get(approvalId, 'approval');
  if (!a) throw new ValidationError('Không có yêu cầu duyệt');
  if (a.status !== 'pending') throw new ValidationError('Yêu cầu này không còn chờ duyệt');
  if (!a.reviewerIds.includes(app.userId) && !app.isAdmin) throw new PermissionError('Bạn không phải người duyệt');
  return a;
}

/** Bản nháp có thay đổi sau khi gửi? */
export function draftChangedSinceSubmit(app: NoteApp, approvalId: ID) {
  const a = app.store.get(approvalId, 'approval')!;
  const v = app.store.get(a.versionId, 'version')!;
  const now = app.store.list('block', (b) => b.pageId === a.itemId).sort((x, y) => x.order - y.order).map((b) => b.type + b.text).join('\n');
  const then = v.snapshot.blocks.map((b) => b.type + b.text).join('\n');
  return now !== then;
}

export function approvalNote(app: NoteApp, approvalId: ID, text: string) {
  const a = app.store.get(approvalId, 'approval')!;
  app.require(a.itemId, 'comment', 'nhận xét');
  app.store.patch<'approval'>(approvalId, { notes: [...a.notes, { by: app.userId, at: app.store.now(), text }] });
}

/** Ban hành đúng revision đã gửi; lưu thời điểm, người duyệt, ngày rà soát. */
export function approveAndPublish(app: NoteApp, approvalId: ID, reviewDays?: number) {
  const a = getPending(app, approvalId);
  const item = app.store.get(a.itemId, 'item')!;
  return app.store.tx('publish', () => {
    const t = app.store.now();
    const days = reviewDays ?? app.workspace?.settings.reviewDays ?? 90;
    const prev = item.publishedVersionId;
    app.store.patch<'version'>(a.versionId, { vkind: 'published', publishedAt: t, approvedBy: app.userId, readonly: true });
    if (prev) app.store.patch<'version'>(prev, { supersededBy: a.versionId });
    app.store.patch<'approval'>(approvalId, { status: 'approved', decidedBy: app.userId, decidedAt: t });
    const changed = draftChangedSinceSubmit(app, approvalId);
    app.store.patch<'item'>(a.itemId, { docStatus: changed ? 'draft' : 'published', publishedVersionId: a.versionId, reviewDue: t + days * DAY });
    app.notify(a.submittedBy, 'approval', `Đã ban hành: ${item.title}`, a.itemId, 'approved:' + approvalId);
    app.audit('approval:publish', a.itemId, 'ok', a.versionId);
    handleEvent(app, { type: 'statusChanged', entityId: a.itemId, to: 'published', eventId: 'publish:' + approvalId });
    return app.store.get(a.versionId, 'version')!;
  });
}

export function returnToDraft(app: NoteApp, approvalId: ID, reason: string) {
  if (!reason.trim()) throw new ValidationError('Cần ghi lý do trả về');
  const a = getPending(app, approvalId);
  app.store.tx('return', () => {
    app.store.patch<'approval'>(approvalId, { status: 'returned', reason, decidedBy: app.userId, decidedAt: app.store.now() });
    app.store.patch<'item'>(a.itemId, { docStatus: 'draft' });
    app.notify(a.submittedBy, 'approval', `Trả về nháp: ${reason}`, a.itemId, 'returned:' + approvalId);
    app.audit('approval:return', a.itemId);
  });
}

export function archiveDoc(app: NoteApp, itemId: ID) {
  app.require(itemId, 'manage', 'lưu trữ');
  app.store.patch<'item'>(itemId, { docStatus: 'archived' });
}

export function approvalsFor(app: NoteApp) {
  return app.store.list('approval', (a) => a.workspaceId === app.workspaceId && a.status === 'pending' && (a.reviewerIds.includes(app.userId) || a.submittedBy === app.userId));
}

export function overdueReviews(app: NoteApp) {
  const now = app.store.now();
  return app.store.list('item', (i) => i.workspaceId === app.workspaceId && !!i.reviewDue && i.reviewDue < now && i.docStatus !== 'archived').filter((i) => canRead(app.store, app.userId, i.id));
}

export function runReviewDue(app: NoteApp) {
  for (const i of overdueReviews(app)) {
    app.notify(i.ownerId, 'due', `Đến hạn rà soát: ${i.title}`, i.id, 'review:' + i.id + ':' + i.reviewDue);
    handleEvent(app, { type: 'reviewDue', entityId: i.id, eventId: 'review:' + i.id + ':' + i.reviewDue });
  }
}
