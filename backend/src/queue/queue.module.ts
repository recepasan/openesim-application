import { Global, Logger, Module, OnApplicationShutdown } from '@nestjs/common';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { ModuleRef } from '@nestjs/core';
import { Queue, QueueOptions } from 'bullmq';
import IORedis, { Redis } from 'ioredis';

export const REDIS = 'REDIS_CONNECTION';
export const Q_WEBHOOK = 'webhook-events';
export const Q_PROVISION = 'provision';
export const Q_USAGE = 'usage';
export const Q_NOTIFY = 'notify';

const Q_ALL = [Q_WEBHOOK, Q_PROVISION, Q_USAGE, Q_NOTIFY] as const;

@Global()
@Module({
  imports: [ConfigModule],
  providers: [
    {
      provide: REDIS,
      inject: [ConfigService],
      useFactory: (config: ConfigService): Redis =>
        new IORedis(config.get<string>('REDIS_URL') ?? 'redis://localhost:6379', {
          maxRetriesPerRequest: null,
        }),
    },
    ...Q_ALL.map((name) => ({
      provide: name,
      inject: [REDIS],
      useFactory: (connection: Redis) =>
        new Queue(name, { connection } as QueueOptions),
    })),
  ],
  exports: [REDIS, Q_WEBHOOK, Q_PROVISION, Q_USAGE, Q_NOTIFY],
})
export class QueueModule implements OnApplicationShutdown {
  private readonly log = new Logger(QueueModule.name);

  constructor(private readonly moduleRef: ModuleRef) {}

  /**
   * Graceful shutdown: close every BullMQ Queue (flushes pending writes) and
   * then quit the shared Redis client. Without this, in-flight jobs can be
   * lost on a SIGTERM during deploys.
   */
  async onApplicationShutdown(signal?: string): Promise<void> {
    this.log.log(`Shutting down queues (signal=${signal ?? 'unknown'})`);
    for (const name of Q_ALL) {
      try {
        const q = this.moduleRef.get<Queue>(name, { strict: false });
        await q.close();
      } catch (e) {
        this.log.warn(`Failed to close queue ${name}: ${(e as Error).message}`);
      }
    }
    try {
      const redis = this.moduleRef.get<Redis>(REDIS, { strict: false });
      await redis.quit();
    } catch (e) {
      this.log.warn(`Failed to quit Redis: ${(e as Error).message}`);
    }
  }
}
