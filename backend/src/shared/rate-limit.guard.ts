import {
  CanActivate,
  ExecutionContext,
  HttpException,
  Inject,
  Injectable,
  Logger,
} from '@nestjs/common';
import type { Request } from 'express';
import type { Redis } from 'ioredis';
import { REDIS } from '../queue/queue.module';

/** Distributed fixed-window limit for public API routes. */
@Injectable()
export class RateLimitGuard implements CanActivate {
  private readonly log = new Logger(RateLimitGuard.name);

  constructor(@Inject(REDIS) private readonly redis: Redis) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest<Request>();
    const path = request.path;
    if (path.startsWith('/webhooks/') || path.startsWith('/health')) return true;

    const forwarded = request.headers['x-forwarded-for'];
    const ip =
      (typeof forwarded === 'string' ? forwarded.split(',')[0]?.trim() : undefined) ||
      request.ip ||
      'unknown';
    const windowSeconds = 60;
    const bucket = Math.floor(Date.now() / (windowSeconds * 1000));
    const key = `rate:${bucket}:${ip}`;

    try {
      const count = await this.redis.incr(key);
      if (count === 1) await this.redis.expire(key, windowSeconds + 5);
      if (count > 120) {
        throw new HttpException('Too many requests', 429);
      }
    } catch (error) {
      if (error instanceof HttpException) throw error;
      // Redis is also part of readiness; avoid converting a cache incident
      // into an immediate hard outage for every in-flight request.
      this.log.warn(`Rate limiter unavailable: ${(error as Error).message}`);
    }
    return true;
  }
}
