import { Controller, Get, Inject, ServiceUnavailableException } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import type { Redis } from 'ioredis';
import { PrismaService } from '../prisma/prisma.service';
import { REDIS } from '../queue/queue.module';

interface ComponentStatus {
  ok: boolean;
  detail?: string;
  latencyMs?: number;
}

@ApiTags('health')
@Controller('health')
export class HealthController {
  constructor(
    private readonly prisma: PrismaService,
    @Inject(REDIS) private readonly redis: Redis,
  ) {}

  /** Liveness — process is up. Used by orchestrators for restart decisions. */
  @Get('live')
  live() {
    return { status: 'ok', time: new Date().toISOString() };
  }

  /** Readiness — DB + Redis are reachable. Used by LBs to decide routing. */
  @Get('ready')
  async ready() {
    const [db, cache] = await Promise.all([this.checkDb(), this.checkRedis()]);
    const ok = db.ok && cache.ok;
    const result = {
      status: ok ? 'ok' : 'degraded',
      time: new Date().toISOString(),
      checks: { db, cache },
    };
    if (!ok) throw new ServiceUnavailableException(result);
    return result;
  }

  /** Back-compat: same as /health/ready. */
  @Get()
  check() {
    return this.ready();
  }

  private async checkDb(): Promise<ComponentStatus> {
    const start = Date.now();
    try {
      await this.prisma.$queryRaw`SELECT 1`;
      return { ok: true, latencyMs: Date.now() - start };
    } catch (e) {
      return { ok: false, detail: (e as Error).message };
    }
  }

  private async checkRedis(): Promise<ComponentStatus> {
    const start = Date.now();
    try {
      const pong = await this.redis.ping();
      if (pong !== 'PONG') return { ok: false, detail: `unexpected: ${pong}` };
      return { ok: true, latencyMs: Date.now() - start };
    } catch (e) {
      return { ok: false, detail: (e as Error).message };
    }
  }
}
