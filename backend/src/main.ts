import { ValidationPipe } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import { json, raw } from 'express';
import { Logger as PinoLogger } from 'nestjs-pino';
import { AppModule } from './app.module';

async function bootstrap() {
  const app = await NestFactory.create(AppModule, { bufferLogs: true });

  app.useLogger(app.get(PinoLogger));
  app.enableShutdownHooks();

  // Stripe webhook needs the raw body for signature verification.
  app.use('/webhooks/stripe', raw({ type: 'application/json' }));
  app.use(json({ limit: '1mb' }));

  app.useGlobalPipes(
    new ValidationPipe({
      whitelist: true,
      transform: true,
      forbidNonWhitelisted: true,
    }),
  );

  app.enableCors({ origin: true, credentials: true });

  // OpenAPI: mounted at /docs. Auto-introspects controllers + DTO decorators.
  // Set ENABLE_SWAGGER=false in prod if you don't want it publicly reachable.
  if (process.env.ENABLE_SWAGGER !== 'false') {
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

  const port = Number(process.env.PORT ?? 3000);
  await app.listen(port);
  const log = app.get(PinoLogger);
  log.log({ port }, `[esim-backend] listening on :${port}`);
}

bootstrap();
