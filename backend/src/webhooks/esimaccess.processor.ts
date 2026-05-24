import { Inject, Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { Job, Worker } from 'bullmq';
import { OrderStatus } from '@prisma/client';
import type { Redis } from 'ioredis';
import { EsimAccessService } from '../esimaccess/esimaccess.service';
import { FcmService } from '../notifications/fcm.service';
import { PrismaService } from '../prisma/prisma.service';
import { REDIS, Q_WEBHOOK } from '../queue/queue.module';

interface WebhookJobData {
  notifyType: string;
  notifyId: string;
  content?: Record<string, any>;
}

/**
 * Background processor for eSIM Access webhook events.
 * Branches by notifyType. Each branch is idempotent (we already deduped by
 * notifyId before enqueueing, but DB updates are also safe to repeat).
 */
@Injectable()
export class EsimAccessWebhookProcessor implements OnModuleInit, OnModuleDestroy {
  private readonly log = new Logger(EsimAccessWebhookProcessor.name);
  private worker?: Worker;

  constructor(
    @Inject(REDIS) private readonly redis: Redis,
    private readonly prisma: PrismaService,
    private readonly esimAccess: EsimAccessService,
    private readonly fcm: FcmService,
  ) {}

  onModuleInit(): void {
    this.worker = new Worker<WebhookJobData>(
      Q_WEBHOOK,
      async (job) => this.handle(job),
      { connection: this.redis, concurrency: 5 },
    );
    this.worker.on('failed', (job, err) => {
      this.log.error(`Job ${job?.id} failed: ${err.message}`);
    });
  }

  async onModuleDestroy(): Promise<void> {
    await this.worker?.close();
  }

  private async handle(job: Job<WebhookJobData>): Promise<void> {
    const { notifyType, notifyId, content = {} } = job.data;
    this.log.debug(`Handling ${notifyType} notifyId=${notifyId}`);

    switch (notifyType) {
      case 'ORDER_STATUS':
        await this.onOrderStatus(content);
        break;
      case 'ESIM_STATUS':
        await this.onEsimStatus(content);
        break;
      case 'DATA_USAGE':
        await this.onDataUsage(content);
        break;
      case 'VALIDITY_USAGE':
        await this.onValidityUsage(content);
        break;
      default:
        this.log.warn(`Unhandled notifyType=${notifyType}`);
    }

    await this.prisma.webhookEvent.update({
      where: { notifyId },
      data: { processedAt: new Date() },
    });
  }

  // ===== ORDER_STATUS: profile allocated → fetch ICCID + LPA + QR =====
  private async onOrderStatus(c: Record<string, any>): Promise<void> {
    if (c.orderStatus !== 'GOT_RESOURCE' || !c.orderNo) return;

    const order = await this.prisma.order.findFirst({
      where: {
        OR: [
          { providerOrderNo: c.orderNo },
          ...(c.transactionId ? [{ transactionId: c.transactionId as string }] : []),
        ],
      },
    });
    if (!order) {
      this.log.warn(`ORDER_STATUS for unknown order ${c.orderNo} / txn ${c.transactionId}`);
      return;
    }

    const { esimList } = await this.esimAccess.queryEsim({ orderNo: c.orderNo });
    for (const p of esimList ?? []) {
      await this.prisma.esim.upsert({
        where: { iccid: p.iccid },
        create: {
          userId: order.userId,
          orderId: order.id,
          iccid: p.iccid,
          esimTranNo: p.esimTranNo,
          activationCode: p.ac,
          qrCodeUrl: p.qrCodeUrl,
          shortUrl: p.shortUrl ?? null,
          esimStatus: p.esimStatus,
          smdpStatus: p.smdpStatus,
          totalVolume: BigInt(p.totalVolume ?? 0),
          orderUsage: BigInt(p.orderUsage ?? 0),
          totalDuration: p.totalDuration ?? null,
          durationUnit: p.durationUnit ?? null,
          expiredTime: p.expiredTime ? new Date(p.expiredTime) : null,
          apn: p.apn ?? null,
          packageListJson: p.packageList as unknown as object,
        },
        update: {
          esimStatus: p.esimStatus,
          smdpStatus: p.smdpStatus,
          activationCode: p.ac,
          qrCodeUrl: p.qrCodeUrl,
        },
      });
    }

    await this.prisma.order.update({
      where: { id: order.id },
      data: { status: OrderStatus.PROVISIONED, provisionedAt: new Date() },
    });

    await this.fcm.sendToUser(
      order.userId,
      'eSIM hazır',
      'eSIM\'iniz cihazınıza kurulmaya hazır.',
      { type: 'order_ready', orderId: order.id },
    );
  }

  // ===== ESIM_STATUS: update lifecycle =====
  private async onEsimStatus(c: Record<string, any>): Promise<void> {
    if (!c.iccid) return;
    await this.prisma.esim.updateMany({
      where: { iccid: c.iccid },
      data: {
        esimStatus: c.esimStatus,
        smdpStatus: c.smdpStatus,
        ...(c.totalVolume !== undefined ? { totalVolume: BigInt(c.totalVolume) } : {}),
        ...(c.orderUsage !== undefined ? { orderUsage: BigInt(c.orderUsage) } : {}),
        ...(c.remainVolume !== undefined ? { remainVolume: BigInt(c.remainVolume) } : {}),
      },
    });
  }

  // ===== DATA_USAGE: threshold alert =====
  private async onDataUsage(c: Record<string, any>): Promise<void> {
    if (!c.iccid) return;
    const esim = await this.prisma.esim.findUnique({
      where: { iccid: c.iccid },
      select: { id: true, userId: true },
    });

    await this.prisma.esim.updateMany({
      where: { iccid: c.iccid },
      data: {
        totalVolume: BigInt(c.totalVolume ?? 0),
        orderUsage: BigInt(c.orderUsage ?? 0),
        remainVolume: BigInt(c.remain ?? 0),
        lastUsageUpdate: c.lastUpdateTime ? new Date(c.lastUpdateTime) : new Date(),
      },
    });

    // Threshold push: provider commonly emits 0.5, 0.1 (and others). We only
    // push at <= 0.1 (low) so we don't spam at the half-way mark.
    if (esim && typeof c.remainThreshold === 'number' && c.remainThreshold <= 0.1) {
      await this.fcm.sendToUser(
        esim.userId,
        'Veriniz azaldı',
        `${Math.round(c.remainThreshold * 100)}% veri kaldı. Top-up yapmak ister misiniz?`,
        { type: 'data_low', esimId: esim.id },
      );
    }
  }

  // ===== VALIDITY_USAGE: expiry warning =====
  private async onValidityUsage(c: Record<string, any>): Promise<void> {
    if (!c.iccid) return;
    const esim = await this.prisma.esim.findUnique({
      where: { iccid: c.iccid },
      select: { id: true, userId: true },
    });
    if (c.expiredTime) {
      await this.prisma.esim.updateMany({
        where: { iccid: c.iccid },
        data: { expiredTime: new Date(c.expiredTime) },
      });
    }
    if (esim) {
      await this.fcm.sendToUser(
        esim.userId,
        'eSIM yakında sona eriyor',
        `${c.remain ?? 1} gün kaldı. Süresi dolmadan top-up yapabilirsiniz.`,
        { type: 'validity_expiring', esimId: esim.id },
      );
    }
  }
}
