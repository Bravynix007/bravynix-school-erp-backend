import { AsyncLocalStorage } from 'node:async_hooks';
import pg from 'pg';
import { afterAll, afterEach } from 'vitest';
import { DatabaseService } from '../../src/platform/database/database.service.js';
import { JobsRepository } from '../../src/platform/jobs/jobs.repository.js';

/**
 * Fails a test when the application asks the pool for a connection while one of its transactions already holds one.
 * With enough requests doing that at once, every connection is held by a request that waits for another and the server
 * stalls; a test with one request at a time cannot show it. A transaction a test opens for itself is not counted, nor
 * one opened on `database.db` directly. The test fails even where the application catches the refusal and goes on.
 */
interface Held {
  byTheApp: boolean;
}

type Method = (this: unknown, ...args: unknown[]) => unknown;

// Kept on the process: `pg` is loaded once for all test files, the application's modules once for each.
const shared = globalThis as {
  erpHeldConnection?: AsyncLocalStorage<Held>;
  erpRefused?: Error[];
  erpGuarded?: boolean;
};
const held = (shared.erpHeldConnection ??= new AsyncLocalStorage<Held>());
const refused = (shared.erpRefused ??= []);

/** Whether the nearest caller in this repository is application code. */
function calledByTheApp(): boolean {
  const caller = (new Error('caller').stack ?? '')
    .split('\n')
    .slice(1)
    .find(
      (line) => /\/(src|test)\//.test(line) && !/database\.service|connection-guard/.test(line),
    );
  return caller?.includes('/src/') ?? false;
}

const service = DatabaseService.prototype as unknown as Record<'transaction' | 'snapshot', Method>;
for (const name of ['transaction', 'snapshot'] as const) {
  const original = service[name];
  service[name] = function (...args) {
    const holding: Held = { byTheApp: calledByTheApp() };
    return original.apply(
      this,
      // The work is the one function among the arguments, wherever the signature puts it.
      args.map((arg) =>
        typeof arg !== 'function'
          ? arg
          : (tx: unknown) =>
              held.run(holding, () =>
                // Work left running after the commit holds nothing any more.
                (arg as (tx: unknown) => Promise<unknown>)(tx).finally(() => {
                  holding.byTheApp = false;
                }),
              ),
      ),
    );
  };
}

// The one second connection that is meant: an export keeps its job's lease while it reads its snapshot, and the lease
// has to commit at once, which the read-only snapshot cannot do. A worker runs one job at a time, so it holds two.
const jobs = JobsRepository.prototype as unknown as { extend: Method };
const extend = jobs.extend;
jobs.extend = function (...args) {
  return held.exit(() => extend.apply(this, args));
};

function failIfRefused(): void {
  const [first] = refused.splice(0);
  if (first) throw first;
}
afterEach(failIfRefused);
afterAll(failIfRefused);

if (!shared.erpGuarded) {
  shared.erpGuarded = true;
  const pool = pg.Pool.prototype as unknown as { connect: Method };
  const connect = pool.connect;
  pool.connect = function (...args) {
    if (held.getStore()?.byTheApp) {
      const error = new Error(
        'A second database connection was asked for inside a transaction: pass the transaction to this query',
      );
      refused.push(error);
      throw error;
    }
    return connect.apply(this, args);
  };
}
