import './bootstrap/load-env.js';
import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import { Logger } from 'nestjs-pino';
import { AppModule } from './app.module.js';
import { EnquiryReminderRunner } from './modules/admissions/index.js';
import { FeeReminderRunner } from './modules/fees/index.js';
import { JobRunner } from './platform/jobs/index.js';
import { SocietyDeletionRunner } from './platform/society-deletion/index.js';
import { SweepsRunner } from './platform/sweeps/index.js';

/**
 * The background worker (SDD 11.2, plan decision 5): the same code base as the API, started apart from it. It listens
 * on no port; it takes jobs from the queue, sweeps what is past its keeping hourly, queues the fee reminders and the
 * admission follow-ups once a day and the deletion of departed Societies when due, until it is told to stop, and
 * finishes the job in hand first.
 */
async function work(): Promise<void> {
  const app = await NestFactory.createApplicationContext(AppModule, { bufferLogs: true });
  app.useLogger(app.get(Logger));
  const stop = new AbortController();
  for (const signal of ['SIGINT', 'SIGTERM'] as const) process.once(signal, () => stop.abort());
  await Promise.all([
    app.get(JobRunner).runUntil(stop.signal),
    app.get(SweepsRunner).runUntil(stop.signal),
    app.get(SocietyDeletionRunner).runUntil(stop.signal),
    app.get(FeeReminderRunner).runUntil(stop.signal),
    app.get(EnquiryReminderRunner).runUntil(stop.signal),
  ]);
  await app.close();
}

await work();
