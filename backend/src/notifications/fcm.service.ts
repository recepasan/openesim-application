import { Injectable, Logger, OnModuleInit } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import * as admin from 'firebase-admin';
import * as fs from 'fs';
import { PrismaService } from '../prisma/prisma.service';

/**
 * FCM client wrapper.
 *
 * - Credentials: FCM_SERVICE_ACCOUNT_JSON (inline JSON) or FCM_SERVICE_ACCOUNT_PATH (file).
 * - If neither is set, push calls are logged but not sent (dev mode).
 * - Stale token cleanup: when FCM returns "registration-token-not-registered"
 *   or "invalid-argument", we delete that Device row so we don't keep retrying.
 */
@Injectable()
export class FcmService implements OnModuleInit {
  private readonly log = new Logger(FcmService.name);
  private app: admin.app.App | null = null;

  constructor(
    private readonly config: ConfigService,
    private readonly prisma: PrismaService,
  ) {}

  onModuleInit(): void {
    const inline = this.config.get<string>('FCM_SERVICE_ACCOUNT_JSON');
    const path = this.config.get<string>('FCM_SERVICE_ACCOUNT_PATH');

    let creds: admin.ServiceAccount | null = null;
    if (inline) {
      try { creds = JSON.parse(inline); } catch { this.log.error('FCM_SERVICE_ACCOUNT_JSON is not valid JSON'); }
    } else if (path && fs.existsSync(path)) {
      try { creds = JSON.parse(fs.readFileSync(path, 'utf-8')); } catch { this.log.error(`Could not read ${path}`); }
    }

    if (!creds) {
      this.log.warn('FCM credentials not configured — push notifications disabled.');
      return;
    }
    this.app = admin.initializeApp({ credential: admin.credential.cert(creds) }, 'esim-fcm');
  }

  async registerDevice(userId: string, fcmToken: string, platform: string): Promise<void> {
    await this.prisma.device.upsert({
      where: { fcmToken },
      create: { userId, fcmToken, platform },
      update: { userId, platform },
    });
  }

  async sendToUser(
    userId: string,
    title: string,
    body: string,
    data: Record<string, string> = {},
  ): Promise<void> {
    const devices = await this.prisma.device.findMany({ where: { userId } });
    if (devices.length === 0) return;

    if (!this.app) {
      this.log.debug(`[DEV PUSH] userId=${userId} title="${title}" body="${body}" data=${JSON.stringify(data)}`);
      return;
    }

    const messaging = this.app.messaging();
    const tokens = devices.map((d) => d.fcmToken);
    const res = await messaging.sendEachForMulticast({
      tokens,
      notification: { title, body },
      data,
    });

    // Prune stale tokens
    const stale: string[] = [];
    res.responses.forEach((r, i) => {
      if (!r.success) {
        const code = r.error?.code ?? '';
        if (
          code === 'messaging/registration-token-not-registered' ||
          code === 'messaging/invalid-argument' ||
          code === 'messaging/invalid-registration-token'
        ) {
          stale.push(tokens[i]);
        } else {
          this.log.warn(`FCM send failure token=${tokens[i].slice(0, 8)}…: ${code}`);
        }
      }
    });
    if (stale.length) {
      await this.prisma.device.deleteMany({ where: { fcmToken: { in: stale } } });
    }
  }
}
