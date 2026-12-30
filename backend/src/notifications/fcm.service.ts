import { Injectable, Logger, OnModuleInit } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { App, cert, initializeApp, ServiceAccount } from 'firebase-admin/app';
import { getMessaging } from 'firebase-admin/messaging';
import * as fs from 'node:fs';
import { PrismaService } from '../prisma/prisma.service';

@Injectable()
export class FcmService implements OnModuleInit {
  private readonly log = new Logger(FcmService.name);
  private app: App | null = null;

  constructor(
    private readonly config: ConfigService,
    private readonly prisma: PrismaService,
  ) {}

  onModuleInit(): void {
    const inline = this.config.get<string>('FCM_SERVICE_ACCOUNT_JSON');
    const path = this.config.get<string>('FCM_SERVICE_ACCOUNT_PATH');

    let credentials: ServiceAccount | null = null;
    if (inline) {
      try {
        credentials = JSON.parse(inline) as ServiceAccount;
      } catch {
        this.log.error('FCM_SERVICE_ACCOUNT_JSON is not valid JSON');
      }
    } else if (path && fs.existsSync(path)) {
      try {
        credentials = JSON.parse(fs.readFileSync(path, 'utf-8')) as ServiceAccount;
      } catch {
        this.log.error(`Could not read ${path}`);
      }
    }

    if (!credentials) {
      this.log.warn('FCM credentials not configured — push notifications disabled.');
      return;
    }
    this.app = initializeApp({ credential: cert(credentials) }, 'esim-fcm');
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
      this.log.debug(
        `[DEV PUSH] userId=${userId} title="${title}" body="${body}" data=${JSON.stringify(data)}`,
      );
      return;
    }

    const tokens = devices.map((device) => device.fcmToken);
    const response = await getMessaging(this.app).sendEachForMulticast({
      tokens,
      notification: { title, body },
      data,
    });

    const stale: string[] = [];
    response.responses.forEach((result, index) => {
      if (result.success) return;
      const code = result.error?.code ?? '';
      if (
        code === 'messaging/registration-token-not-registered' ||
        code === 'messaging/invalid-argument' ||
        code === 'messaging/invalid-registration-token'
      ) {
        stale.push(tokens[index]);
      } else {
        this.log.warn(`FCM send failure token=${tokens[index].slice(0, 8)}…: ${code}`);
      }
    });
    if (stale.length) {
      await this.prisma.device.deleteMany({ where: { fcmToken: { in: stale } } });
    }
  }
}
