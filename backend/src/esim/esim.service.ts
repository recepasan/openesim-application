import { Inject, Injectable, NotFoundException } from '@nestjs/common';
import { Provider } from '@prisma/client';
import type { Redis } from 'ioredis';
import { EsimAccessService } from '../esimaccess/esimaccess.service';
import { EsimcardService } from '../esimcard/esimcard.service';
import { PrismaService } from '../prisma/prisma.service';
import { REDIS } from '../queue/queue.module';
import { bigIntToString } from '../shared/bigint';

const USAGE_CACHE_SECONDS = 300; // 5 min — provider says data is delayed 1-3h anyway

@Injectable()
export class EsimService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly esimAccess: EsimAccessService,
    private readonly esimcard: EsimcardService,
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
      select: {
        id: true,
        iccid: true,
        provider: true,
        providerEsimId: true,
        esimTranNo: true,
        expiredTime: true,
        lastUsageUpdate: true,
        totalVolume: true,
        orderUsage: true,
      },
    });
    if (!row) throw new NotFoundException('eSIM not found');

    const providerRef = row.providerEsimId ?? row.iccid;
    const key = `usage:${row.provider}:${providerRef}`;
    const cached = await this.redis.get(key);
    if (cached) return JSON.parse(cached);

    if (row.provider === Provider.ESIMCARD) {
      if (!row.providerEsimId) {
        throw new Error(`eSIMCard profile ${row.id} has no provider id`);
      }
      const usage = await this.esimcard.getUsage(row.providerEsimId);
      const totalVolume = quantityToBytes(
        usage.initial_data_quantity,
        usage.initial_data_unit,
      );
      const remain = quantityToBytes(
        usage.rem_data_quantity,
        usage.rem_data_unit,
      );
      const orderUsage = totalVolume > remain ? totalVolume - remain : BigInt(0);
      const payload = {
        iccid: row.iccid,
        totalVolume: String(totalVolume),
        orderUsage: String(orderUsage),
        remain: String(remain),
        unlimited:
          String(usage.initial_data_quantity).toLowerCase() === 'unlimited',
        expiredTime: null,
        lastUpdateTime: new Date().toISOString(),
      };
      await this.prisma.esim.update({
        where: { id: row.id },
        data: {
          totalVolume,
          orderUsage,
          remainVolume: remain,
          lastUsageUpdate: new Date(),
        },
      });
      await this.redis.set(key, JSON.stringify(payload), 'EX', USAGE_CACHE_SECONDS);
      return payload;
    }

    const items = await this.esimAccess.queryUsage([row.esimTranNo]);
    const item = items.find((entry) => entry.esimTranNo === row.esimTranNo);
    if (!item) return null;
    const timestamp = item.lastUpdateTime ? new Date(item.lastUpdateTime) : new Date();
    if (!Number.isFinite(timestamp.getTime()) || !Number.isSafeInteger(item.totalData) ||
        !Number.isSafeInteger(item.dataUsage) || item.totalData < 0 || item.dataUsage < 0) {
      throw new Error('Invalid eSIM Access usage response');
    }
    // Usage reports can lag behind a newly applied top-up.
    const stale = row.lastUsageUpdate && timestamp < row.lastUsageUpdate;
    const total = stale ? row.totalVolume : BigInt(item.totalData);
    const used = stale ? row.orderUsage : BigInt(item.dataUsage);
    const remaining = total > used ? total - used : 0n;
    const payload = {
      iccid: row.iccid,
      totalVolume: String(total),
      orderUsage: String(used),
      remain: String(remaining),
      expiredTime: row.expiredTime?.toISOString() ?? null,
      lastUpdateTime: (stale ? row.lastUsageUpdate : timestamp)?.toISOString(),
    };
    if (stale) return payload;

    const updated = await this.prisma.esim.updateMany({
      where: {
        id: row.id,
        OR: [{ lastUsageUpdate: null }, { lastUsageUpdate: { lte: timestamp } }],
      },
      data: {
        totalVolume: total,
        orderUsage: used,
        remainVolume: remaining,
        lastUsageUpdate: timestamp,
      },
    });
    if (!updated.count) return null;

    await this.redis.set(key, JSON.stringify(payload), 'EX', USAGE_CACHE_SECONDS);
    return payload;
  }
}

function quantityToBytes(quantity: number | string, unit: string): bigint {
  if (String(quantity).toLowerCase() === 'unlimited') return BigInt(0);
  const value = Number(quantity);
  if (!Number.isFinite(value) || value < 0) return BigInt(0);
  const normalizedUnit = unit.trim().toUpperCase();
  const multiplier =
    normalizedUnit === 'TB'
      ? 1024 ** 4
      : normalizedUnit === 'GB'
        ? 1024 ** 3
        : normalizedUnit === 'MB'
          ? 1024 ** 2
          : normalizedUnit === 'KB'
            ? 1024
            : 1;
  return BigInt(Math.round(value * multiplier));
}
