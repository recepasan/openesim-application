import { Inject, Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { Job, Worker } from 'bullmq';
import { OrderStatus, Provider } from '@prisma/client';
import type { Redis } from 'ioredis';
import { EsimAccessService } from '../esimaccess/esimaccess.service';
import type { EsimProfile } from '../esimaccess/esimaccess.types';
import { FcmService } from '../notifications/fcm.service';
import { PrismaService } from '../prisma/prisma.service';
import { REDIS, Q_WEBHOOK } from '../queue/queue.module';

interface WebhookJobData {
  notifyId: string;
}

interface StoredWebhookPayload {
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
    const row = await this.prisma.webhookEvent.findUnique({
      where: { notifyId: job.data.notifyId },
    });
    if (!row || row.source !== 'esimaccess') {
      throw new Error(`eSIM Access webhook ${job.data.notifyId} not found`);
    }
    if (row.processedAt) return;

    const payload = row.payload as unknown as StoredWebhookPayload;
    const { notifyType, notifyId, content = {} } = payload;
    this.log.debug(`Handling ${notifyType} notifyId=${notifyId}`);

    try {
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
        data: { processedAt: new Date(), error: null },
      });
    } catch (error) {
      await this.prisma.webhookEvent.update({
        where: { notifyId },
        data: { error: (error as Error).message.slice(0, 2000) },
      });
      throw error;
    }
  }

  // ===== ORDER_STATUS: profile allocated → fetch ICCID + LPA + QR =====
  private async onOrderStatus(c: Record<string, any>): Promise<void> {
    if (c.orderStatus !== 'GOT_RESOURCE' || typeof c.orderNo !== 'string' || !c.orderNo) return;
    if (c.transactionId != null && typeof c.transactionId !== 'string') {
      throw new Error('Invalid transaction identifier');
    }

    // Wait for the provider reference persisted by the payment worker. An
    // early callback is retried by the queue. Never match conflicting IDs.
    const order = await this.prisma.order.findFirst({
      where: {
        provider: Provider.ESIMACCESS,
        providerOrderNo: c.orderNo,
        ...(c.transactionId ? { transactionId: c.transactionId } : {}),
      },
      include: { items: { select: { count: true } } },
    });
    if (!order) throw new Error('ORDER_STATUS does not match a known provider order');
    if (order.status !== OrderStatus.PAID) return;
    await this.materializeOrder(order, c.orderNo);
  }

  async reconcilePaidOrder(orderId: string): Promise<boolean> {
    const order = await this.prisma.order.findFirst({
      where: { id: orderId, provider: Provider.ESIMACCESS },
      include: { items: { select: { count: true } } },
    });
    if (!order || order.status !== OrderStatus.PAID || !order.providerOrderNo) return false;
    return this.materializeOrder(order, order.providerOrderNo);
  }

  private async materializeOrder(
    order: { id: string; userId: string; transactionId: string; items: { count: number }[] },
    providerOrderNo: string,
  ): Promise<boolean> {
    const expected = order.items.reduce((sum, item) => sum + item.count, 0);
    const profiles: EsimProfile[] = [];
    for (let pageNum = 1; profiles.length < expected; pageNum++) {
      const { esimList, pager } = await this.esimAccess.queryEsim({
        orderNo: providerOrderNo,
        pager: { pageNum, pageSize: 20 },
      });
      if (!esimList?.length) break;
      profiles.push(...esimList);
      if (!pager || profiles.length >= pager.total) break;
    }
    if (!expected || profiles.length !== expected ||
        new Set(profiles.map((p) => p.iccid)).size !== expected) {
      throw new Error('Provider has not returned the expected number of distinct eSIMs');
    }
    for (const p of profiles) {
      if (!p.iccid || !p.ac || p.orderNo !== providerOrderNo ||
          (p.transactionId && p.transactionId !== order.transactionId)) {
        throw new Error('Incomplete or mismatched eSIM profile');
      }
    }

    // A concurrent webhook and reconciliation poll can both reach this point.
    // Only one may publish profiles and notify the owner.
    const completed = await this.prisma.$transaction(async (tx) => {
      const claim = await tx.order.updateMany({
        where: {
          id: order.id, userId: order.userId, provider: Provider.ESIMACCESS,
          status: OrderStatus.PAID, providerOrderNo,
        },
        data: { status: OrderStatus.PROVISIONED, provisionedAt: new Date() },
      });
      if (!claim.count) return false;
      for (const p of profiles) {
        // Preserve profiles saved by an earlier partial delivery of this order.
        // An ICCID belonging to any other order must fail the transaction.
        await tx.esim.upsert({
          where: {
            iccid: p.iccid, orderId: order.id, userId: order.userId,
            provider: Provider.ESIMACCESS,
          },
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
          update: { activationCode: p.ac, qrCodeUrl: p.qrCodeUrl },
        });
      }
      return true;
    });
    if (!completed) return false;

    await this.fcm.sendToUser(
      order.userId,
      'eSIM hazır',
      'eSIM\'iniz cihazınıza kurulmaya hazır.',
      { type: 'order_ready', orderId: order.id },
    );
    return true;
  }

  // ===== ESIM_STATUS: update lifecycle =====
  private async onEsimStatus(c: Record<string, any>): Promise<void> {
    if (!c.iccid) return;
    await this.prisma.esim.updateMany({
      where: { iccid: c.iccid, provider: Provider.ESIMACCESS },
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
      where: { iccid: c.iccid, provider: Provider.ESIMACCESS },
      select: { id: true, userId: true },
    });

    await this.prisma.esim.updateMany({
      where: { iccid: c.iccid, provider: Provider.ESIMACCESS },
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
      where: { iccid: c.iccid, provider: Provider.ESIMACCESS },
      select: { id: true, userId: true },
    });
    if (c.expiredTime) {
      await this.prisma.esim.updateMany({
        where: { iccid: c.iccid, provider: Provider.ESIMACCESS },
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
