import { spawn } from 'node:child_process';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { AdapterError, type Adapter, type GenerateTextIn } from './contract';

/**
 * Sinh văn bản bằng Claude Code CLI đã đăng nhập trên máy (gói subscription, không cần API key).
 * Chỉ bật khi LLM_PROVIDER=claude_cli. Cách ly cấu hình cá nhân: --setting-sources "" và không cấp tool.
 */
const MODEL = process.env.CLAUDE_MODEL || 'claude-opus-5-5';

export function findClaudeCli(): string | null {
  if (process.env.CLAUDE_CLI_PATH && existsSync(process.env.CLAUDE_CLI_PATH)) return process.env.CLAUDE_CLI_PATH;
  const base = join(homedir(), 'Library/Application Support/Claude/claude-code');
  try {
    const versions = readdirSync(base).sort((a, b) => a.localeCompare(b, undefined, { numeric: true })).reverse();
    for (const v of versions) {
      for (const h of readdirSync(join(base, v))) {
        const p = join(base, v, h, 'claude.app/Contents/MacOS/claude');
        if (existsSync(p)) return p;
      }
    }
  } catch {
    /* không có app */
  }
  return null;
}

function oauthToken(): string | undefined {
  if (process.env.CLAUDE_CODE_OAUTH_TOKEN) return process.env.CLAUDE_CODE_OAUTH_TOKEN;
  try {
    return readFileSync(join(homedir(), '.claude-code-token'), 'utf8').trim() || undefined;
  } catch {
    return undefined;
  }
}

export const claudeCliAdapter: Adapter = {
  id: 'claude_cli',
  label: 'Claude (CLI trên máy)',
  is_mock: false,
  declared: ['generate_text'],
  async test() {
    const enabled = process.env.LLM_PROVIDER === 'claude_cli';
    const cli = findClaudeCli();
    if (!enabled) return { generate_text: { supported: !!cli, verified: false, message: 'Chưa bật (LLM_PROVIDER khác claude_cli)' } };
    if (!cli) return { generate_text: { supported: false, verified: false, message: 'Không tìm thấy Claude CLI trên máy' } };
    try {
      const r = await runCli(cli, { prompt: 'Trả lời đúng một chữ: OK' }, 60_000);
      return { generate_text: { supported: true, verified: /ok/i.test(r.text), message: `Phản hồi thử: ${r.text.slice(0, 40)}` } };
    } catch (e) {
      return { generate_text: { supported: true, verified: false, message: (e as Error).message } };
    }
  },
  estimate() {
    return { amount_minor: 0, currency: 'VND', basis: 'Gói Claude trên máy, không tính tiền theo lượt' };
  },
  async invoke(cap, input: GenerateTextIn, ctx) {
    if (cap !== 'generate_text') throw new AdapterError('not_supported', 'Claude CLI chỉ hỗ trợ sinh văn bản');
    if (process.env.LLM_PROVIDER !== 'claude_cli') throw new AdapterError('unavailable', 'Bộ sinh văn bản chưa bật (LLM_PROVIDER)');
    const cli = findClaudeCli();
    if (!cli) throw new AdapterError('unavailable', 'Không tìm thấy Claude CLI trên máy');
    const out = await runCli(cli, input, ctx.timeout_ms ?? 180_000);
    return { state: 'ok', output: out, provider_request_id: out.session_id ?? null, cost: { actual_minor: 0, currency: 'VND', note: 'Gói Claude trên máy' } };
  },
};

function runCli(cli: string, input: GenerateTextIn, timeoutMs: number): Promise<{ text: string; json?: unknown; model: string; session_id?: string }> {
  return new Promise((resolve, reject) => {
    const args = ['-p', '--output-format', 'json', '--model', MODEL, '--setting-sources', '', '--tools', '', '--strict-mcp-config'];
    if (input.system) args.push('--system-prompt', input.system);
    if (input.json_schema) args.push('--json-schema', JSON.stringify(input.json_schema));
    const env: NodeJS.ProcessEnv = { PATH: process.env.PATH, HOME: process.env.HOME, LANG: 'en_US.UTF-8' };
    const tok = oauthToken();
    if (tok) env.CLAUDE_CODE_OAUTH_TOKEN = tok;
    const child = spawn(cli, args, { env, stdio: ['pipe', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    const timer = setTimeout(() => {
      child.kill('SIGKILL');
      reject(new AdapterError('timeout', 'Claude CLI quá thời gian'));
    }, timeoutMs);
    child.stdout.on('data', (d) => (stdout += d));
    child.stderr.on('data', (d) => (stderr += d));
    child.on('error', (e) => {
      clearTimeout(timer);
      reject(new AdapterError('unavailable', e.message));
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      if (code !== 0) return reject(new AdapterError('provider', `Claude CLI lỗi (${code}): ${stderr.slice(0, 300)}`));
      try {
        const env = JSON.parse(stdout);
        if (env.is_error) return reject(new AdapterError('provider', String(env.result ?? 'Lỗi không rõ').slice(0, 300)));
        resolve({ text: String(env.result ?? ''), json: env.structured_output, model: MODEL, session_id: env.session_id });
      } catch {
        reject(new AdapterError('provider', 'Không đọc được phản hồi JSON của Claude CLI'));
      }
    });
    child.stdin.end(input.prompt);
  });
}
