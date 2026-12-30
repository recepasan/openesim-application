import { ValidationPipe } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { NestFactory } from '@nestjs/core';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import { json, raw } from 'express';
import { Logger as PinoLogger } from 'nestjs-pino';
import { AppModule } from './app.module';

export async function createApp() {
  const app = await NestFactory.create(AppModule, { bufferLogs: true });
  const config = app.get(ConfigService);

  app.useLogger(app.get(PinoLogger));
  app.enableShutdownHooks();

  app.use('/webhooks/stripe', raw({ type: 'application/json' }));
  app.use(json({ limit: '1mb' }));
  app.useGlobalPipes(
    new ValidationPipe({
      whitelist: true,
      transform: true,
      forbidNonWhitelisted: true,
    }),
  );

  const corsOrigins = (config.get<string>('CORS_ORIGINS') ?? '')
    .split(',')
    .map((origin) => origin.trim())
    .filter(Boolean);
  if (corsOrigins.length) {
    app.enableCors({ origin: corsOrigins, credentials: true });
  }

  if (config.get<string>('ENABLE_SWAGGER') === 'true') {
    const docCfg = new DocumentBuilder()
      .setTitle('eSIM B2C API')
      .setDescription('eSIM Access reseller backend — orders, eSIMs, top-ups, webhooks.')
      .setVersion('0.1.0')
      .addBearerAuth({ type: 'http', scheme: 'bearer', bearerFormat: 'JWT' })
      .build();
    const doc = SwaggerModule.createDocument(app, docCfg);
    SwaggerModule.setup('docs', app, doc, {
      swaggerOptions: { persistAuthorization: true },
    });
  }

  return app;
}

async function bootstrap() {
  const app = await createApp();
  const port = app.get(ConfigService).get<number>('PORT') ?? 3000;
  await app.listen(port);
  app.get(PinoLogger).log({ port }, `[esim-backend] listening on :${port}`);
}

if (require.main === module) void bootstrap();
