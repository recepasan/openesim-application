import { Injectable, Logger, OnApplicationBootstrap } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { EsimAccessService } from './esimaccess.service';

/**
 * On boot, register our public webhook URL with eSIM Access so they push us
 * ORDER_STATUS, ESIM_STATUS, DATA_USAGE, etc.
 *
 * - The provider sends a CHECK_HEALTH event when the URL is (re)saved; that's
 *   our signal the endpoint is reachable.
 * - We do NOT fail boot if registration fails — the API still works for
 *   reads/orders, and an operator may register the URL manually via console.
 * - Skipped entirely when APP_BASE_URL points to localhost (dev) unless
 *   ESIMACCESS_REGISTER_WEBHOOK=true is explicitly set, so local restarts
 *   don't spam the provider.
 */
@Injectable()
export class WebhookBootstrap implements OnApplicationBootstrap {
  private readonly log = new Logger(WebhookBootstrap.name);

  constructor(
    private readonly config: ConfigService,
    private readonly esimAccess: EsimAccessService,
  ) {}

  async onApplicationBootstrap(): Promise<void> {
    // Opt-in only. The provider triggers a CHECK_HEALTH test on every save,
    // which can fail transiently. The webhook URL is normally registered once
    // via the eSIM Access dashboard and lives across deploys. Set
    // ESIMACCESS_REGISTER_WEBHOOK=true only when you actually want to (re)
    // register from the running backend.
    const enabled = this.config.get<string>('ESIMACCESS_REGISTER_WEBHOOK') === 'true';
    if (!enabled) {
      this.log.log('Webhook auto-registration disabled (ESIMACCESS_REGISTER_WEBHOOK!=true).');
      return;
    }
    const base = this.config.get<string>('APP_BASE_URL') ?? '';
    if (!base) {
      this.log.warn('APP_BASE_URL not set — skipping webhook registration.');
      return;
    }
    const url = `${base.replace(/\/$/, '')}/webhooks/esimaccess`;
    try {
      await this.esimAccess.setWebhook(url);
      this.log.log(`Registered eSIM Access webhook URL: ${url}`);
    } catch (e) {
      this.log.warn(`Webhook registration failed (${url}): ${(e as Error).message}`);
    }
  }
}
