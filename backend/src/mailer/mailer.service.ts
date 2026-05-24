import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import * as nodemailer from 'nodemailer';

/** Hosts that are clearly placeholders — treat as "mail disabled". */
const PLACEHOLDER_HOSTS = ['smtp.example.com', 'smtp.example.org', 'localhost', '127.0.0.1'];

@Injectable()
export class MailerService {
  private readonly log = new Logger(MailerService.name);
  private transporter: nodemailer.Transporter | null = null;

  constructor(private readonly config: ConfigService) {
    const host = (config.get<string>('SMTP_HOST') ?? '').trim();
    if (!host || PLACEHOLDER_HOSTS.includes(host)) {
      this.log.warn(
        `SMTP_HOST is empty or a placeholder ("${host}") — email sending disabled. ` +
          'Emails will be logged instead.',
      );
      return;
    }
    this.transporter = nodemailer.createTransport({
      host,
      port: Number(config.get('SMTP_PORT') ?? 587),
      secure: false,
      auth: {
        user: config.get<string>('SMTP_USER'),
        pass: config.get<string>('SMTP_PASS'),
      },
    });
  }

  private async send(to: string, subject: string, text: string, html?: string): Promise<void> {
    const from = this.config.get<string>('SMTP_FROM') ?? 'eSIM App <no-reply@example.com>';
    if (!this.transporter) {
      this.log.warn(`[DEV MAIL] to=${to} subject="${subject}"\n${text}`);
      return;
    }
    // Never let a mail failure break the calling business flow. Log it; the
    // verification / reset token row stays in the DB so the user can ask for
    // a resend later.
    try {
      await this.transporter.sendMail({ from, to, subject, text, html });
    } catch (e) {
      this.log.error(`Failed to send mail to ${to}: ${(e as Error).message}`);
    }
  }

  async sendVerifyEmail(to: string, token: string): Promise<void> {
    const url = `${this.config.get<string>('APP_BASE_URL')}/auth/verify-email?token=${encodeURIComponent(token)}`;
    await this.send(
      to,
      'Email adresinizi doğrulayın',
      `Doğrulama bağlantısı: ${url}\n\nBu bağlantı 48 saat geçerlidir.`,
    );
  }

  async sendPasswordReset(to: string, token: string): Promise<void> {
    const url = `${this.config.get<string>('APP_BASE_URL')}/auth/reset-password?token=${encodeURIComponent(token)}`;
    await this.send(
      to,
      'Parola sıfırlama',
      `Parolanızı sıfırlamak için: ${url}\n\nBu bağlantı 2 saat geçerlidir.`,
    );
  }
}
