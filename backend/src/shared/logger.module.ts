import { Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { LoggerModule } from 'nestjs-pino';
import { randomUUID } from 'crypto';
import type { IncomingMessage } from 'http';

/**
 * Structured logging via Pino. In production we emit single-line JSON for
 * log aggregators; in dev we pipe through pino-pretty for human readability.
 *
 * Every request gets an `X-Request-Id` (generated if the client didn't send
 * one) which is included on every log line via the `req.id` field. The same
 * id is echoed back as a response header for client-side correlation.
 */
@Module({
  imports: [
    LoggerModule.forRootAsync({
      inject: [ConfigService],
      useFactory: (config: ConfigService) => {
        const isProd = config.get<string>('NODE_ENV') === 'production';
        return {
          pinoHttp: {
            level: config.get<string>('LOG_LEVEL') ?? (isProd ? 'info' : 'debug'),
            genReqId: (req: IncomingMessage, res) => {
              const existing = req.headers['x-request-id'];
              const id = (Array.isArray(existing) ? existing[0] : existing) ?? randomUUID();
              res.setHeader('x-request-id', id);
              return id;
            },
            customProps: () => ({ service: 'esim-backend' }),
            // Don't log webhook bodies (may contain customer data / tokens).
            serializers: {
              req: (req: { id: string; method: string; url: string; remoteAddress?: string }) => ({
                id: req.id,
                method: req.method,
                url: req.url,
                ip: req.remoteAddress,
              }),
            },
            redact: {
              paths: [
                'req.headers.authorization',
                'req.headers.cookie',
                'req.headers["rt-accesscode"]',
                'req.headers["stripe-signature"]',
                '*.password',
                '*.passwordHash',
                '*.refreshToken',
              ],
              censor: '[REDACTED]',
            },
            transport: isProd
              ? undefined
              : {
                  target: 'pino-pretty',
                  options: {
                    colorize: true,
                    translateTime: 'SYS:HH:MM:ss.l',
                    singleLine: true,
                    ignore: 'pid,hostname,service,req.id',
                    messageFormat: '{req.id} {msg}',
                  },
                },
          },
        };
      },
    }),
  ],
})
export class AppLoggerModule {}
