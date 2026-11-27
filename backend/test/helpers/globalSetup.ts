import { execSync } from 'node:child_process';
import { PostgreSqlContainer, type StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import type { TestProject } from 'vitest/node';

declare module 'vitest' {
  export interface ProvidedContext {
    databaseUrl: string;
  }
}

let container: StartedPostgreSqlContainer | undefined;

/**
 * Starts a real PostgreSQL 16 (same major as production) and applies the real migrations, so integration
 * tests exercise the actual SQL — aging arithmetic, indexes, constraints and the append-only trigger.
 * Set TEST_DATABASE_URL to reuse an existing (empty, disposable!) database instead of Docker.
 */
export default async function setup(project: TestProject) {
  let url = process.env.TEST_DATABASE_URL;
  if (!url) {
    container = await new PostgreSqlContainer('postgres:16-alpine').withDatabase('inventory_test').start();
    url = container.getConnectionUri();
  }
  execSync('npx prisma migrate deploy', { env: { ...process.env, DATABASE_URL: url }, stdio: 'pipe' });
  project.provide('databaseUrl', url);

  return async () => {
    await container?.stop();
  };
}
