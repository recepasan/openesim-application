import { z } from 'zod';

const booleanString = z.enum(['true', 'false']).optional();

const envSchema = z
  .object({
    NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
    PORT: z.coerce.number().int().min(1).max(65535).default(3000),
    APP_BASE_URL: z.string().url().optional(),
    DATABASE_URL: z.string().min(1).optional(),
    REDIS_URL: z.string().min(1).default('redis://localhost:6379'),
    JWT_ACCESS_SECRET: z.string().min(32).optional(),
    JWT_REFRESH_SECRET: z.string().min(32).optional(),
    ESIMACCESS_BASE_URL: z.string().url().default('https://api.esimaccess.com'),
    ESIMACCESS_ACCESS_CODE: z.string().min(1).optional(),
    ESIMACCESS_WEBHOOK_IP_ALLOWLIST: z.string().min(1).optional(),
    ESIMCARD_BASE_URL: z
      .string()
      .url()
      .default('https://portal.esimcard.com/api/developer/reseller'),
    ESIMCARD_API_TOKEN: z.string().min(1).optional(),
    STRIPE_SECRET_KEY: z.string().regex(/^(?:sk|rk)_(test|live)_/).optional(),
    STRIPE_WEBHOOK_SECRET: z.string().regex(/^whsec_/).optional(),
    SMTP_HOST: z.string().min(1).optional(),
    SMTP_PORT: z.coerce.number().int().min(1).max(65535).default(587),
    SMTP_USER: z.string().min(1).optional(),
    SMTP_PASS: z.string().min(1).optional(),
    SMTP_FROM: z.string().min(1).optional(),
    PRICE_MARGIN: z.coerce.number().positive().max(100).default(1.5),
    PRICE_FLAT_USD: z.coerce.number().min(0).max(10_000).default(0),
    ENABLE_SWAGGER: booleanString,
    CORS_ORIGINS: z.string().optional(),
  })
  .passthrough()
  .superRefine((env, ctx) => {
    if (env.NODE_ENV !== 'production') return;

    const required: Array<keyof typeof env> = [
      'APP_BASE_URL',
      'DATABASE_URL',
      'JWT_ACCESS_SECRET',
      'JWT_REFRESH_SECRET',
      'ESIMACCESS_ACCESS_CODE',
      'ESIMACCESS_WEBHOOK_IP_ALLOWLIST',
      'ESIMCARD_API_TOKEN',
      'STRIPE_SECRET_KEY',
      'STRIPE_WEBHOOK_SECRET',
      'SMTP_HOST',
      'SMTP_USER',
      'SMTP_PASS',
      'SMTP_FROM',
    ];
    for (const key of required) {
      if (!env[key]) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: [key],
          message: `${String(key)} is required in production`,
        });
      }
    }

    if (env.APP_BASE_URL && !env.APP_BASE_URL.startsWith('https://')) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['APP_BASE_URL'],
        message: 'APP_BASE_URL must use HTTPS in production',
      });
    }
    if (
      env.SMTP_HOST &&
      ['smtp.example.com', 'smtp.example.org', 'localhost', '127.0.0.1'].includes(env.SMTP_HOST)
    ) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['SMTP_HOST'],
        message: 'SMTP_HOST must not be a placeholder in production',
      });
    }
  });

export function validateEnv(raw: Record<string, unknown>): Record<string, unknown> {
  const parsed = envSchema.safeParse(raw);
  if (!parsed.success) {
    const details = parsed.error.issues
      .map((issue) => `${issue.path.join('.')}: ${issue.message}`)
      .join('; ');
    throw new Error(`Invalid environment configuration: ${details}`);
  }
  return parsed.data;
}
