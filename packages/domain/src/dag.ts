/** DAG công việc: chặn vòng lặp phụ thuộc và chỉ rõ đường vòng (T044). */
export function findCycle(edges: { from: string; to: string }[]): string[] | null {
  const adj = new Map<string, string[]>();
  for (const e of edges) {
    if (!adj.has(e.from)) adj.set(e.from, []);
    adj.get(e.from)!.push(e.to);
  }
  const state = new Map<string, 1 | 2>();
  const stack: string[] = [];
  const dfs = (n: string): string[] | null => {
    state.set(n, 1);
    stack.push(n);
    for (const m of adj.get(n) ?? []) {
      if (state.get(m) === 1) return [...stack.slice(stack.indexOf(m)), m];
      if (!state.has(m)) {
        const c = dfs(m);
        if (c) return c;
      }
    }
    stack.pop();
    state.set(n, 2);
    return null;
  };
  for (const n of adj.keys()) {
    if (!state.has(n)) {
      const c = dfs(n);
      if (c) return c;
    }
  }
  return null;
}

/** Thứ tự topo; ném lỗi nếu có vòng. */
export function topoOrder(nodes: string[], edges: { from: string; to: string }[]): string[] {
  const cyc = findCycle(edges);
  if (cyc) throw new Error(`Vòng phụ thuộc: ${cyc.join(" → ")}`);
  const indeg = new Map(nodes.map((n) => [n, 0]));
  for (const e of edges) indeg.set(e.to, (indeg.get(e.to) ?? 0) + 1);
  const q = nodes.filter((n) => (indeg.get(n) ?? 0) === 0);
  const out: string[] = [];
  while (q.length) {
    const n = q.shift()!;
    out.push(n);
    for (const e of edges.filter((x) => x.from === n)) {
      indeg.set(e.to, (indeg.get(e.to) ?? 0) - 1);
      if (indeg.get(e.to) === 0) q.push(e.to);
    }
  }
  return out;
}

/** Ước tính công suất: tổng giờ theo vai trò so với năng lực (writer, editor, expert tính riêng). */
export function capacityCheck(items: { role: string; hours: number }[], capacity: Record<string, number>): { role: string; demand: number; capacity: number | null; over: boolean }[] {
  const by = new Map<string, number>();
  for (const i of items) by.set(i.role, (by.get(i.role) ?? 0) + i.hours);
  return [...by.entries()].map(([role, demand]) => {
    const cap = capacity[role];
    return { role, demand, capacity: cap ?? null, over: cap === undefined ? true : demand > cap };
  });
}
