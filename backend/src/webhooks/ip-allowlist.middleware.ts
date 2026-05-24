import { ForbiddenException, Injectable, Logger, NestMiddleware } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { NextFunction, Request, Response } from 'express';

/**
 * IP allowlist for the eSIM Access webhook endpoint.
 *
 *   ESIMACCESS_WEBHOOK_IP_ALLOWLIST  comma-separated list of allowed IPs.
 *
 * Behavior by NODE_ENV:
 *   - production: list MUST be set. We fail-closed (block everything if empty)
 *     and refuse to silently accept unauthenticated webhooks.
 *   - dev/test:   if the list is empty we warn and allow, because local
 *     development typically uses ngrok and the IP is unpredictable.
 */
@Injectable()
export class EsimAccessIpAllowlistMiddleware implements NestMiddleware {
  private readonly log = new Logger(EsimAccessIpAllowlistMiddleware.name);
  private readonly allow: Set<string>;
  private readonly isProd: boolean;

  constructor(config: ConfigService) {
    const raw = config.get<string>('ESIMACCESS_WEBHOOK_IP_ALLOWLIST') ?? '';
    this.allow = new Set(raw.split(',').map((s) => s.trim()).filter(Boolean));
    this.isProd = config.get<string>('NODE_ENV') === 'production';

    if (this.isProd && this.allow.size === 0) {
      // Log loudly on startup so it gets noticed in deployment logs.
      this.log.error(
        'ESIMACCESS_WEBHOOK_IP_ALLOWLIST is empty in production — ALL provider webhooks will be blocked. Set the env var to the provider IPs.',
      );
    }
  }

  use(req: Request, _res: Response, next: NextFunction): void {
    if (this.allow.size === 0) {
      if (this.isProd) {
        // Fail-closed: no list means no traffic.
        throw new ForbiddenException('Webhook source not allow-listed');
      }
      this.log.warn('ESIMACCESS_WEBHOOK_IP_ALLOWLIST is empty — not enforcing (non-prod).');
      return next();
    }

    const ip = (
      (req.headers['x-forwarded-for'] as string | undefined)?.split(',')[0]?.trim() ??
      req.ip ??
      req.socket.remoteAddress ??
      ''
    ).replace(/^::ffff:/, '');

    if (!this.allow.has(ip)) {
      this.log.warn(`Blocked webhook from non-allowlisted IP: ${ip}`);
      throw new ForbiddenException('IP not allowed');
    }
    next();
  }
}
