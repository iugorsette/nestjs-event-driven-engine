import { config } from 'dotenv';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { PostgresPool } from './postgres-pool';

export async function migrate(pool: PostgresPool): Promise<void> {
  const migrations = await Promise.all(
    ['001_order_projection.sql', '002_transactional_outbox.sql'].map((file) =>
      readFile(join(__dirname, 'migrations', file), 'utf8').catch(
        (error: NodeJS.ErrnoException) => {
          if (error.code !== 'ENOENT') throw error;
          return readFile(
            join(process.cwd(), 'src', 'persistence', 'migrations', file),
            'utf8',
          );
        },
      ),
    ),
  );
  const client = await pool.connect();
  try {
    await client.query('begin');
    await client.query('select pg_advisory_xact_lock(483191, 1)');
    for (const sql of migrations) await client.query(sql);
    await client.query('commit');
  } catch (error) {
    await client.query('rollback');
    throw error;
  } finally {
    client.release();
  }
}

if (require.main === module) {
  config();
  const pool = new PostgresPool();
  migrate(pool)
    .then(
      () => console.log('Postgres migration applied.'),
      (error: unknown) => {
        console.error(
          'Postgres migration failed.',
          error instanceof Error ? error.name : 'UnknownError',
        );
        process.exitCode = 1;
      },
    )
    .finally(() => pool.end());
}
