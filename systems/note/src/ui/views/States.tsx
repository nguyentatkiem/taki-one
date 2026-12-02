import React from 'react';
import { useRt, useCmd, go, itemHref } from '../runtime';
import { Topbar, Icon } from '../App';
import { checkShareLink, restoreItem } from '../../core/workspace';

/** Màn khôi phục / xin quyền khi mở link (D15-access). */
export function LinkState({ id, state }: { id: string; state: string }) {
  const { rt } = useRt();
  const run = useCmd();
  const raw: any = rt.store.getRaw(id);
  const owner = raw?.ownerId ? rt.store.list('member', (m) => m.userId === raw.ownerId)[0] : undefined;
  if (state === 'trashed') return (
    <div className="card centerstate" style={{ margin: 40 }}><span className="symbol big"><Icon c="⌫" /></span><h2>Mục này đang trong thùng rác</h2><p>Bạn có thể khôi phục về vị trí cũ nếu có quyền.</p>
      <div className="row"><button className="btn primary" onClick={() => { run(() => restoreItem(rt.app, raw.kind === 'item' ? id : raw.pageId), 'Đã khôi phục'); go(itemHref(id)); }}>Khôi phục</button><a className="btn" href="#/trash">Mở thùng rác</a></div></div>
  );
  if (state === 'forbidden') return (
    <div className="card centerstate" style={{ margin: 40 }}><span className="symbol big"><Icon c="🔒" /></span><h2>Tài liệu hạn chế</h2><p>Bạn chưa có quyền xem. Tiêu đề và nội dung được ẩn.{owner ? ` Chủ sở hữu: ${owner.name}.` : ''}</p>
      <div className="row"><button className="btn primary" onClick={() => { if (raw?.ownerId) run(() => rt.app.notify(raw.ownerId, 'system', `${rt.app.member?.name} xin quyền xem một tài liệu`, id, 'access:' + id + ':' + rt.userId), 'Đã gửi yêu cầu truy cập'); }}>Xin quyền truy cập</button><a className="btn" href="#/home">Về trang chủ</a></div></div>
  );
  return (
    <div className="card centerstate" style={{ margin: 40 }}><span className="symbol big"><Icon c="⚠" /></span><h2>{state === 'deleted' ? 'Nội dung đã bị xóa vĩnh viễn' : 'Không tìm thấy liên kết'}</h2><p>Liên kết có thể đã bị xóa hoặc sai địa chỉ. Kiểm tra gói sao lưu nếu cần phục hồi.</p><div className="row"><a className="btn" href="#/search">Tìm kiếm</a><a className="btn primary" href="#/home">Về trang chủ</a></div></div>
  );
}

/** Mở link chia sẻ (D49-revoked). */
export function ShareLanding({ token }: { token: string }) {
  const { rt } = useRt();
  const r = checkShareLink(rt.app, token, rt.app.member?.email);
  return (
    <>
      <Topbar crumbs={[{ label: 'Link chia sẻ' }]} />
      <main className="main tinted" id="main-content">
        {r.ok ? <div className="card centerstate" style={{ margin: 40 }}><h2>Link hợp lệ</h2><a className="btn primary" href={itemHref(r.itemId!)}>Mở tài liệu</a></div> : (
          <div className="card centerstate" style={{ margin: 40 }}><span className="symbol big"><Icon c="⊘" /></span><h2>Không thể mở link</h2><p>{r.reason}. Hãy liên hệ người chia sẻ để được cấp lại quyền truy cập.</p><a className="btn" href="#/home">Về trang chủ</a></div>
        )}
      </main>
    </>
  );
}
