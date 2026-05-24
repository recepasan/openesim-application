import { Inject, Injectable, NotFoundException } from '@nestjs/common';
import type { Redis } from 'ioredis';
import { EsimAccessService } from '../esimaccess/esimaccess.service';
import { PrismaService } from '../prisma/prisma.service';
import { REDIS } from '../queue/queue.module';
import { bigIntToString } from '../shared/bigint';

const USAGE_CACHE_SECONDS = 300; // 5 min — provider says data is delayed 1-3h anyway

@Injectable()
export class EsimService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly esimAccess: EsimAccessService,
    @Inject(REDIS) private readonly redis: Redis,
  ) {}

  async listForUser(userId: string) {
    const rows = await this.prisma.esim.findMany({
      where: { userId },
      orderBy: { createdAt: 'desc' },
    });
    return bigIntToString(rows);
  }

  async getOne(userId: string, esimId: string) {
    const row = await this.prisma.esim.findFirst({
      where: { id: esimId, userId },
      include: { topUps: { orderBy: { createdAt: 'desc' } } },
    });
    if (!row) throw new NotFoundException('eSIM not found');
    return bigIntToString(row);
  }

  /**
   * Live usage query. Uses our own ICCID cache for 5min to avoid burning
   * provider quota when users open the screen repeatedly.
   */
  async getUsage(userId: string, esimId: string) {
    const row = await this.prisma.esim.findFirst({
      where: { id: esimId, userId },
      select: { iccid: true },
    });
    if (!row) throw new NotFoundException('eSIM not found');

    const key = `usage:${row.iccid}`;
    const cached = await this.redis.get(key);
    if (cached) return JSON.parse(cached);

    const items = await this.esimAccess.queryUsage([row.iccid]);
    const item = items[0];
    if (!item) return null;

    const payload = {
      iccid: item.iccid,
      totalVolume: String(item.totalVolume ?? 0),
      orderUsage: String(item.orderUsage ?? 0),
      remain: String(item.remain ?? 0),
      expiredTime: item.expiredTime ?? null,
      lastUpdateTime: item.lastUpdateTime ?? null,
    };

    // Update our own snapshot so the next list call reflects current numbers.
    await this.prisma.esim.updateMany({
      where: { iccid: row.iccid },
      data: {
        totalVolume: BigInt(item.totalVolume ?? 0),
        orderUsage: BigInt(item.orderUsage ?? 0),
        remainVolume: BigInt(item.remain ?? 0),
        lastUsageUpdate: item.lastUpdateTime ? new Date(item.lastUpdateTime) : new Date(),
      },
    });

    await this.redis.set(key, JSON.stringify(payload), 'EX', USAGE_CACHE_SECONDS);
    return payload;
  }
}
