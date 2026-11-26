import type { Adapter } from './contract';
import { claudeCliAdapter } from './claude-cli';
import { localAdapters } from './local';
import { mockAdapter } from './mock';
import { facebookAdapter, manualAdapter, tiktokAdapter } from './platforms';

const registry = new Map<string, Adapter>();

export function registerAdapter(a: Adapter) {
  registry.set(a.id, a);
}

for (const a of [mockAdapter, manualAdapter, tiktokAdapter, facebookAdapter, claudeCliAdapter, ...localAdapters]) registerAdapter(a);

export function getAdapter(id: string): Adapter | undefined {
  return registry.get(id);
}

export function listAdapters(): Adapter[] {
  return [...registry.values()];
}
