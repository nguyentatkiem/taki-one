import { objectExists, signedUrl } from '@tva/domain';

/** URL media có thời hạn; chỉ ký khi file có trong kho, URL ngoài giữ nguyên. */
export function mediaUrl(key: string | null | undefined, ws: string): string | null {
  if (!key) return null;
  if (/^https?:\/\//i.test(key)) return key;
  if (!(key.startsWith(`ws/${ws}/`) || key.startsWith('demo/'))) return null;
  return objectExists(key) ? signedUrl(key, ws) : null;
}

export function qaSummary(report: any): { status: 'pass' | 'warn' | 'fail' | 'unknown'; blockers: number; warnings: number } {
  if (!report) return { status: 'unknown', blockers: 0, warnings: 0 };
  const blockers = report.blockers?.length ?? 0;
  const warnings = report.warnings?.length ?? 0;
  const unknown = (report.checks ?? []).some((c: any) => c.status === 'unknown');
  return { status: blockers ? 'fail' : warnings ? 'warn' : unknown ? 'unknown' : 'pass', blockers, warnings };
}

/** Giữ module g5 dùng chung một đường dẫn tới dịch vụ nhóm trong packages/domain. */
export * from '../../../../../packages/domain/src/services/groups/g5-publishing';
