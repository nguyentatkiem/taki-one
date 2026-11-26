import type { ClientBase } from 'pg';

type PoolClient = ClientBase;

export type SeedEnv = {
  /** workspace demo */
  ws: string;
  /** workspace thật */
  mainWs: string;
  ownerId: string;
  now: Date;
};

export type SeedFn = (c: PoolClient, env: SeedEnv) => Promise<void>;
