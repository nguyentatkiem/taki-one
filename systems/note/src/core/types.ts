// Mô hình dữ liệu TAKI ONE NOTE. Mọi thực thể có ID ổn định, workspaceId, rev và dấu thời gian.
export type ID = string;

export type EntityKind =
  | 'workspace' | 'member' | 'group' | 'grant' | 'shareLink'
  | 'item' | 'block' | 'task' | 'boardObject' | 'connector'
  | 'mapNode' | 'crossLink' | 'property' | 'view' | 'asset'
  | 'comment' | 'version' | 'approval' | 'inbox' | 'notification'
  | 'audit' | 'rule' | 'ruleRun' | 'transcript' | 'conflict' | 'importJob' | 'formSubmission';

export interface Base {
  id: ID;
  kind: EntityKind;
  workspaceId: ID;
  rev: number;
  createdAt: number;
  updatedAt: number;
  createdBy: ID;
  /** Tombstone: thực thể đã xóa giữ lại để đồng bộ không khôi phục nhầm. */
  deletedAt?: number;
  /** Vào thùng rác (người dùng xóa), còn khôi phục được. */
  trashedAt?: number;
  trashedFrom?: ID | null;
  /** Rev đã biết trên máy chủ (để gộp cấp trường). */
  srev?: number;
}

export type WorkspaceRole = 'owner' | 'admin' | 'member' | 'guest';
export type Role = 'none' | 'view' | 'comment' | 'edit' | 'share' | 'manage';
export const ROLE_ORDER: Role[] = ['none', 'view', 'comment', 'edit', 'share', 'manage'];

export interface Workspace extends Base {
  kind: 'workspace';
  name: string;
  mode: 'personal' | 'team';
  aiEnabled: boolean;
  aiProvider: 'local' | 'service';
  settings: { reviewDays: number };
}

export interface Member extends Base {
  kind: 'member';
  userId: ID;
  name: string;
  email: string;
  role: WorkspaceRole;
  groupIds: ID[];
  active: boolean;
  /** Kênh nhận thông báo ngoài ứng dụng (mặc định bật cả email và đẩy khi dịch vụ có cấu hình). */
  notify?: { email?: boolean; push?: boolean; types?: Notification['type'][] };
}

export interface Group extends Base { kind: 'group'; name: string }

export interface Grant extends Base {
  kind: 'grant';
  itemId: ID;
  principalId: ID; // userId hoặc groupId
  role: Role;
}

export interface ShareLink extends Base {
  kind: 'shareLink';
  itemId: ID;
  token: string;
  role: Role;
  recipients: string[]; // rỗng + isPublic=false => chỉ thành viên
  isPublic: boolean;
  expiresAt?: number;
  revokedAt?: number;
}

export type ItemType = 'space' | 'folder' | 'project' | 'page' | 'database' | 'board' | 'map' | 'record';
export type SopStatus = 'draft' | 'pending' | 'published' | 'archived';

export interface Item extends Base {
  kind: 'item';
  itemType: ItemType;
  title: string;
  parentId: ID | null;
  order: number;
  icon?: string;
  visibility: 'workspace' | 'private';
  pinnedBy: ID[];
  favoriteBy: ID[];
  tags: string[];
  ownerId: ID;
  isTemplate?: boolean;
  templateKind?: string;
  /** Vòng đời tài liệu (SOP). */
  docStatus?: SopStatus;
  reviewDue?: number;
  publishedVersionId?: ID;
  /** Bản ghi cơ sở dữ liệu: giá trị theo propertyId. */
  databaseId?: ID;
  values?: Record<ID, unknown>;
  /** Giữ chỗ cho liên kết hiển thị thêm (một vị trí sở hữu, các nơi khác là link). */
  linkedFrom?: ID[];
  meeting?: { date: number; attendees: ID[] };
}

export type BlockType =
  | 'paragraph' | 'heading1' | 'heading2' | 'heading3' | 'bullet' | 'numbered' | 'todo'
  | 'quote' | 'callout' | 'toggle' | 'divider' | 'toc' | 'code' | 'math' | 'table'
  | 'image' | 'file' | 'audio' | 'video' | 'pdf' | 'link' | 'childPage' | 'ref' | 'embed' | 'synced';

export interface Block extends Base {
  kind: 'block';
  pageId: ID;
  parentBlockId: ID | null;
  order: number;
  type: BlockType;
  text: string;
  props: {
    checked?: boolean;
    assetId?: ID;
    caption?: string;
    refId?: ID; // tham chiếu tới task/item/record theo ID
    refKind?: RefKind;
    lang?: string;
    url?: string;
    column?: number;
    rows?: string[][];
    /** Vùng ô gộp của bảng. */
    merges?: { r: number; c: number; rs: number; cs: number }[];
    collapsed?: boolean;
    syncedFrom?: ID;
    color?: string;
  };
}

export type RefKind = 'task' | 'item' | 'record' | 'view' | 'block' | 'mapNode' | 'boardObject';

export type TaskStatus = 'todo' | 'doing' | 'waiting' | 'done';
export const TASK_STATUS_LABEL: Record<TaskStatus, string> = {
  todo: 'Cần làm', doing: 'Đang làm', waiting: 'Chờ phản hồi', done: 'Hoàn thành',
};

export interface SourceLink { kind: RefKind | 'meeting' | 'inbox' | 'ai'; id: ID; itemId: ID; label?: string }

export interface Task extends Base {
  kind: 'task';
  title: string;
  status: TaskStatus;
  assigneeId?: ID;
  priority: 'low' | 'normal' | 'high' | 'urgent';
  due?: number;
  projectId?: ID;
  parentTaskId?: ID;
  dependsOn: ID[];
  repeat?: 'daily' | 'weekly' | 'monthly';
  reminders: { at: number; key: string; sentAt?: number }[];
  source?: SourceLink;
  copiedFrom?: ID;
  note?: string;
}

export type BoardObjectType = 'sticky' | 'text' | 'shape' | 'image' | 'file' | 'pen' | 'link' | 'ref' | 'frame' | 'icon';

export interface BoardObject extends Base {
  kind: 'boardObject';
  boardId: ID;
  type: BoardObjectType;
  x: number; y: number; w: number; h: number;
  z: number;
  text: string;
  color: string;
  shape?: 'rect' | 'ellipse' | 'diamond';
  refId?: ID;
  refKind?: RefKind;
  assetId?: ID;
  url?: string;
  points?: { x: number; y: number; p?: number }[];
  locked?: boolean;
  groupId?: ID;
  tags?: string[];
  votes?: ID[];
}

export type Anchor = 'top' | 'right' | 'bottom' | 'left' | 'center';
export interface Connector extends Base {
  kind: 'connector';
  boardId: ID;
  from: { objectId: ID; anchor: Anchor };
  to: { objectId: ID; anchor: Anchor };
  label: string;
  arrow: 'none' | 'end' | 'both';
}

export interface MapNode extends Base {
  kind: 'mapNode';
  mapId: ID;
  parentId: ID | null;
  order: number;
  label: string;
  note: string;
  color?: string;
  priority?: 1 | 2 | 3;
  progress?: number;
  refId?: ID;
  refKind?: RefKind;
  tags: string[];
  manualPos?: { x: number; y: number };
  collapsed?: boolean;
  assetId?: ID;
  /** Ghi chú nhóm: khung bao các nhánh con kèm nhãn tóm tắt (vd "Giai đoạn 1"). */
  groupNote?: string;
}

export interface CrossLink extends Base { kind: 'crossLink'; mapId: ID; fromId: ID; toId: ID; label: string }

export type PropType =
  | 'title' | 'text' | 'number' | 'currency' | 'date' | 'due' | 'person' | 'select' | 'multiSelect'
  | 'status' | 'checkbox' | 'url' | 'file' | 'formula' | 'relation' | 'rollup';

export interface Property extends Base {
  kind: 'property';
  databaseId: ID;
  name: string;
  type: PropType;
  order: number;
  required?: boolean;
  defaultValue?: unknown;
  options?: { id: string; label: string; color: string }[];
  formula?: string;
  relationDatabaseId?: ID;
  rollup?: { relationPropId: ID; targetPropId: ID; fn: 'count' | 'sum' | 'min' | 'max' | 'latest' };
  schemaVersion: number;
}

export interface FilterCond { propId: ID; op: 'eq' | 'neq' | 'contains' | 'gt' | 'lt' | 'empty' | 'notEmpty' | 'checked'; value?: unknown }
export interface FilterGroup { mode: 'and' | 'or'; conds: (FilterCond | FilterGroup)[] }

export interface View extends Base {
  kind: 'view';
  databaseId: ID;
  name: string;
  layout: 'table' | 'list' | 'kanban' | 'calendar' | 'gallery' | 'timeline';
  filter: FilterGroup;
  sorts: { propId: ID; dir: 'asc' | 'desc' }[];
  groupBy?: ID;
  dateProp?: ID;
  endDateProp?: ID;
  hidden: ID[];
  order: number;
}

export type AnnotationShape =
  | { t: 'arrow'; x1: number; y1: number; x2: number; y2: number; color: string }
  | { t: 'rect'; x: number; y: number; w: number; h: number; color: string }
  | { t: 'highlight'; x: number; y: number; w: number; h: number }
  | { t: 'blur'; x: number; y: number; w: number; h: number }
  | { t: 'redact'; x: number; y: number; w: number; h: number }
  | { t: 'step'; x: number; y: number; n: number }
  | { t: 'text'; x: number; y: number; text: string; color: string }
  | { t: 'pen'; points: { x: number; y: number }[]; color: string };

export interface OcrWord { text: string; x: number; y: number; w: number; h: number }

export interface Asset extends Base {
  kind: 'asset';
  name: string;
  mime: string;
  size: number;
  checksum: string;
  width?: number;
  height?: number;
  /** Item sở hữu (quyền của tệp đi theo item này). */
  ownerItemId: ID | null;
  uploadState: 'local' | 'pending' | 'uploaded' | 'failed';
  ocrStatus: 'none' | 'queued' | 'processing' | 'done' | 'failed';
  ocrWords: OcrWord[];
  ocrTextEdited?: string;
  annotations: AnnotationShape[];
  crop?: { x: number; y: number; w: number; h: number };
  rotate?: 0 | 90 | 180 | 270;
  altText: string;
  caption: string;
  derivedFrom?: ID;
  redacted?: boolean;
  capture?: { mode: string; at: number; seq: number; batchId: ID };
  /** Phiên bản tệp cũ (mới nhất cuối). Blob lưu ở khóa riêng `blobKey`. */
  versions?: AssetVersion[];
  /** Số phiên bản hiện tại (1 = bản đầu). */
  version?: number;
}

export interface AssetVersion {
  n: number; blobKey: string; name: string; mime: string; size: number; checksum: string;
  width?: number; height?: number; annotations: AnnotationShape[]; at: number; by: ID; note?: string; uploaded?: boolean;
}

export interface CommentAnchor {
  blockId?: ID; quote?: string; objectId?: ID; nodeId?: ID; x?: number; y?: number;
}
export interface Comment extends Base {
  kind: 'comment';
  itemId: ID;
  threadId: ID;
  anchor: CommentAnchor;
  body: string;
  authorId: ID;
  resolved: boolean;
  orphaned?: boolean;
  suggestion?: { blockId: ID; newText: string; status: 'open' | 'accepted' | 'rejected' };
  mentions: ID[];
}

export interface Version extends Base {
  kind: 'version';
  itemId: ID;
  number: number;
  label: string;
  vkind: 'auto' | 'submitted' | 'published' | 'restore';
  snapshot: { item: Item; blocks: Block[] };
  authorId: ID;
  readonly: boolean;
  publishedAt?: number;
  approvedBy?: ID;
  supersededBy?: ID;
}

export interface Approval extends Base {
  kind: 'approval';
  itemId: ID;
  versionId: ID;
  status: 'pending' | 'approved' | 'returned' | 'superseded';
  reviewerIds: ID[];
  submittedBy: ID;
  reason?: string;
  notes: { by: ID; at: number; text: string }[];
  decidedBy?: ID;
  decidedAt?: number;
}

export interface InboxItem extends Base {
  kind: 'inbox';
  type: 'text' | 'link' | 'image' | 'file' | 'audio';
  text: string;
  assetIds: ID[];
  tags: string[];
  reason?: string;
  processed?: { targetId: ID; targetTitle: string; at: number; as: string };
  ownerId: ID;
}

export interface Notification extends Base {
  kind: 'notification';
  userId: ID;
  type: 'mention' | 'reply' | 'assign' | 'approval' | 'due' | 'system';
  text: string;
  targetId?: ID;
  read: boolean;
  dedupeKey: string;
}

export interface AuditEvent extends Base {
  kind: 'audit';
  actorId: ID;
  action: string;
  objectId?: ID;
  result: 'ok' | 'denied' | 'error';
  detail?: string;
}

export interface Rule extends Base {
  kind: 'rule';
  name: string;
  enabled: boolean;
  trigger: { type: 'statusChanged' | 'reviewDue' | 'formSubmitted' | 'mention'; to?: string; databaseId?: ID };
  conditions: { field: string; eq: unknown }[];
  actions: ({ type: 'createTask'; title: string } | { type: 'notify'; userId: ID; text: string } | { type: 'setField'; field: string; value: unknown })[];
}

export interface RuleRun extends Base {
  kind: 'ruleRun';
  ruleId: ID;
  eventId: string;
  status: 'ok' | 'skipped' | 'error' | 'dryRun';
  depth: number;
  log: string;
}

export interface TranscriptSegment extends Base { kind: 'transcript'; pageId: ID; t: number; text: string; speaker?: string }

export interface Conflict extends Base {
  kind: 'conflict';
  entityId: ID;
  entityKind: EntityKind;
  fields: string[];
  mine: Record<string, unknown>;
  theirs: Record<string, unknown>;
  status: 'open' | 'resolved';
}

export interface FormSubmission extends Base { kind: 'formSubmission'; databaseId: ID; opKey: string; recordId: ID }

export interface ImportJob extends Base {
  kind: 'importJob';
  source: string;
  status: 'running' | 'done' | 'failed' | 'cancelled';
  results: { row: number; key?: string; status: 'created' | 'updated' | 'skipped' | 'error'; message?: string; id?: ID }[];
}

export type Entity =
  | Workspace | Member | Group | Grant | ShareLink | Item | Block | Task | BoardObject | Connector
  | MapNode | CrossLink | Property | View | Asset | Comment | Version | Approval | InboxItem
  | Notification | AuditEvent | Rule | RuleRun | TranscriptSegment | Conflict | FormSubmission | ImportJob;

export type EntityOf<K extends EntityKind> = Extract<Entity, { kind: K }>;

/** Một thao tác ghi: đơn vị của hàng đợi đồng bộ và undo. */
export interface Op {
  opId: string; // idempotency key
  entityId: ID;
  entityKind: EntityKind;
  workspaceId: ID;
  type: 'create' | 'patch' | 'delete';
  baseRev: number;
  patch: Record<string, unknown>;
  before: Record<string, unknown>;
  at: number;
  actorId: ID;
  deviceId: string;
  txId: string;
  attempts: number;
  status: 'pending' | 'synced' | 'conflict' | 'failed';
  lastError?: string;
}
