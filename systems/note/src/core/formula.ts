// Công thức: tham chiếu thuộc tính bằng ID dạng prop("propId"). Có kiểm cú pháp, lỗi theo ô.
export type FVal = number | string | boolean | null;
type Tok = { t: 'num' | 'str' | 'id' | 'op' | 'lp' | 'rp' | 'comma'; v: string };

export class FormulaError extends Error {}

function lex(src: string): Tok[] {
  const out: Tok[] = [];
  let i = 0;
  while (i < src.length) {
    const c = src[i];
    if (/\s/.test(c)) { i++; continue; }
    if (/[0-9.]/.test(c)) { let j = i; while (j < src.length && /[0-9.]/.test(src[j])) j++; out.push({ t: 'num', v: src.slice(i, j) }); i = j; continue; }
    if (c === '"') { let j = i + 1; let s = ''; while (j < src.length && src[j] !== '"') { if (src[j] === '\\') j++; s += src[j++]; } if (j >= src.length) throw new FormulaError('Thiếu dấu " đóng chuỗi'); out.push({ t: 'str', v: s }); i = j + 1; continue; }
    if (/[A-Za-z_]/.test(c)) { let j = i; while (j < src.length && /[A-Za-z0-9_]/.test(src[j])) j++; out.push({ t: 'id', v: src.slice(i, j) }); i = j; continue; }
    const two = src.slice(i, i + 2);
    if (['>=', '<=', '==', '!=', '&&', '||'].includes(two)) { out.push({ t: 'op', v: two }); i += 2; continue; }
    if ('+-*/<>!'.includes(c)) { out.push({ t: 'op', v: c }); i++; continue; }
    if (c === '(') { out.push({ t: 'lp', v: c }); i++; continue; }
    if (c === ')') { out.push({ t: 'rp', v: c }); i++; continue; }
    if (c === ',') { out.push({ t: 'comma', v: c }); i++; continue; }
    throw new FormulaError(`Ký tự không hợp lệ "${c}"`);
  }
  return out;
}

export type Node =
  | { k: 'lit'; v: FVal } | { k: 'prop'; id: string } | { k: 'call'; fn: string; args: Node[] }
  | { k: 'bin'; op: string; a: Node; b: Node } | { k: 'un'; op: string; a: Node };

const FNS = ['if', 'concat', 'len', 'round', 'abs', 'min', 'max', 'now', 'lower', 'upper', 'empty', 'days', 'prop', 'not'];

export function parseFormula(src: string): Node {
  const toks = lex(src);
  let p = 0;
  const peek = () => toks[p];
  const eat = (t?: Tok['t'], v?: string) => { const k = toks[p]; if (!k || (t && k.t !== t) || (v && k.v !== v)) throw new FormulaError(`Cú pháp lỗi gần "${k?.v ?? 'cuối công thức'}"`); p++; return k; };
  const PREC: Record<string, number> = { '||': 1, '&&': 2, '==': 3, '!=': 3, '<': 4, '>': 4, '<=': 4, '>=': 4, '+': 5, '-': 5, '*': 6, '/': 6 };
  const primary = (): Node => {
    const k = peek();
    if (!k) throw new FormulaError('Công thức chưa hoàn chỉnh');
    if (k.t === 'num') { p++; return { k: 'lit', v: Number(k.v) }; }
    if (k.t === 'str') { p++; return { k: 'lit', v: k.v }; }
    if (k.t === 'op' && (k.v === '-' || k.v === '!')) { p++; return { k: 'un', op: k.v, a: primary() }; }
    if (k.t === 'lp') { p++; const e = expr(0); eat('rp'); return e; }
    if (k.t === 'id') {
      p++;
      if (k.v === 'true' || k.v === 'false') return { k: 'lit', v: k.v === 'true' };
      if (!FNS.includes(k.v)) throw new FormulaError(`Hàm không tồn tại: ${k.v}`);
      eat('lp');
      const args: Node[] = [];
      if (peek()?.t !== 'rp') { args.push(expr(0)); while (peek()?.t === 'comma') { p++; args.push(expr(0)); } }
      eat('rp');
      if (k.v === 'prop') { if (args[0]?.k !== 'lit' || typeof args[0].v !== 'string') throw new FormulaError('prop() cần mã thuộc tính'); return { k: 'prop', id: args[0].v }; }
      return { k: 'call', fn: k.v, args };
    }
    throw new FormulaError(`Cú pháp lỗi gần "${k.v}"`);
  };
  const expr = (min: number): Node => {
    let a = primary();
    while (peek()?.t === 'op' && PREC[peek().v] !== undefined && PREC[peek().v] > min) {
      const op = eat().v;
      const b = expr(PREC[op]);
      a = { k: 'bin', op, a, b };
    }
    return a;
  };
  const n = expr(0);
  if (p < toks.length) throw new FormulaError(`Thừa "${toks[p].v}"`);
  return n;
}

export function propDeps(n: Node, out = new Set<string>()): Set<string> {
  if (n.k === 'prop') out.add(n.id);
  if (n.k === 'call') n.args.forEach((a) => propDeps(a, out));
  if (n.k === 'bin') { propDeps(n.a, out); propDeps(n.b, out); }
  if (n.k === 'un') propDeps(n.a, out);
  return out;
}

export function evalFormula(n: Node, get: (id: string) => FVal, now = Date.now()): FVal {
  const ev = (x: Node): FVal => evalFormula(x, get, now);
  switch (n.k) {
    case 'lit': return n.v;
    case 'prop': return get(n.id);
    case 'un': { const v = ev(n.a); return n.op === '-' ? -Number(v) : !v; }
    case 'bin': {
      const a = ev(n.a), b = ev(n.b);
      switch (n.op) {
        case '+': return typeof a === 'string' || typeof b === 'string' ? `${a ?? ''}${b ?? ''}` : Number(a) + Number(b);
        case '-': return Number(a) - Number(b);
        case '*': return Number(a) * Number(b);
        case '/': if (Number(b) === 0) throw new FormulaError('Chia cho 0'); return Number(a) / Number(b);
        case '==': return a === b; case '!=': return a !== b;
        case '<': return (a as any) < (b as any); case '>': return (a as any) > (b as any);
        case '<=': return (a as any) <= (b as any); case '>=': return (a as any) >= (b as any);
        case '&&': return !!a && !!b; case '||': return !!a || !!b;
      }
      return null;
    }
    case 'call': {
      const args = n.args.map(ev);
      switch (n.fn) {
        case 'if': return args[0] ? args[1] ?? null : args[2] ?? null;
        case 'concat': return args.map((x) => x ?? '').join('');
        case 'len': return String(args[0] ?? '').length;
        case 'round': { const f = 10 ** Number(args[1] ?? 0); return Math.round(Number(args[0]) * f) / f; }
        case 'abs': return Math.abs(Number(args[0]));
        case 'min': return Math.min(...args.map(Number));
        case 'max': return Math.max(...args.map(Number));
        case 'now': return now;
        case 'lower': return String(args[0] ?? '').toLowerCase();
        case 'upper': return String(args[0] ?? '').toUpperCase();
        case 'empty': return args[0] === null || args[0] === undefined || args[0] === '';
        case 'not': return !args[0];
        case 'days': return Math.round((Number(args[0]) - Number(args[1] ?? now)) / 86400000);
      }
    }
  }
  return null;
}

/** Đổi tên hiển thị sang ID khi lưu: prop("Tên") -> prop("id"). */
export function namesToIds(src: string, props: { id: string; name: string }[]) {
  return src.replace(/prop\("([^"]+)"\)/g, (m, name) => { const p = props.find((x) => x.name === name || x.id === name); if (!p) throw new FormulaError(`Không có thuộc tính "${name}"`); return `prop("${p.id}")`; });
}
export function idsToNames(src: string, props: { id: string; name: string }[]) {
  return src.replace(/prop\("([^"]+)"\)/g, (m, id) => { const p = props.find((x) => x.id === id); return p ? `prop("${p.name}")` : `prop("⚠ đã xóa")`; });
}
