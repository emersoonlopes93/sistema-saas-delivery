import { Injectable, Logger, ServiceUnavailableException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import * as net from 'node:net';
import * as tls from 'node:tls';

export interface InvitationEmailPayload {
  to: string;
  tenantName: string;
  roleName: string;
  acceptUrl: string;
  expiresAt: string;
}

function stripHeaderBreaks(value: string): string {
  return value.replace(/[\r\n]+/g, ' ').trim();
}

function escapeHtml(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

function encodeMimeWord(value: string): string {
  const clean = stripHeaderBreaks(value);
  return `=?UTF-8?B?${Buffer.from(clean, 'utf8').toString('base64')}?=`;
}

function dotStuffBody(text: string): string {
  return text.replace(/\r?\n/g, '\r\n').replace(/^\./gm, '..');
}

const EMAIL_REGEX = /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/;

function isProductionEnv(configService: ConfigService): boolean {
  return (
    configService.get<string>('NODE_ENV') === 'production' ||
    configService.get<string>('APP_ENV') === 'production'
  );
}

async function sendSmtpMessage(options: {
  host: string;
  port: number;
  secure: boolean;
  rejectUnauthorized: boolean;
  requireTls: boolean;
  user?: string;
  pass?: string;
  from: string;
  to: string;
  subject: string;
  text: string;
  html: string;
}): Promise<void> {
  const servername = net.isIP(options.host) ? undefined : options.host;
  let socket: net.Socket = options.secure
    ? tls.connect({
      host: options.host,
      port: options.port,
      servername,
      rejectUnauthorized: options.rejectUnauthorized,
    })
    : net.connect({ host: options.host, port: options.port });

  let isEncrypted = options.secure;
  let buffer = '';
  let lineResolver: ((reply: { code: number; lines: string[] }) => void) | null = null;
  let lineRejecter: ((err: Error) => void) | null = null;
  const queuedReplies: { code: number; lines: string[] }[] = [];
  let multiline: string[] = [];

  const fail = (err: Error) => {
    if (lineRejecter) {
      const reject = lineRejecter;
      lineResolver = null;
      lineRejecter = null;
      reject(err);
    }
  };

  const attachSocketListeners = (target: net.Socket) => {
    target.setTimeout(10000);
    target.on('timeout', () => fail(new Error('SMTP connection timed out')));
    target.on('error', (err) => fail(err));
    target.on('data', (chunk) => {
      buffer += chunk.toString('utf8');
      while (true) {
        const idx = buffer.indexOf('\n');
        if (idx < 0) break;
        const rawLine = buffer.slice(0, idx).replace(/\r$/, '');
        buffer = buffer.slice(idx + 1);
        if (rawLine.length < 3) continue;
        const code = Number(rawLine.slice(0, 3));
        const separator = rawLine[3] ?? ' ';
        multiline.push(rawLine);
        if (separator === ' ') {
          const reply = { code, lines: multiline };
          multiline = [];
          if (lineResolver) {
            const resolve = lineResolver;
            lineResolver = null;
            lineRejecter = null;
            resolve(reply);
          } else {
            queuedReplies.push(reply);
          }
        }
      }
    });
  };

  attachSocketListeners(socket);

  const nextReply = (): Promise<{ code: number; lines: string[] }> => {
    if (queuedReplies.length > 0) {
      return Promise.resolve(queuedReplies.shift()!);
    }
    return new Promise((resolve, reject) => {
      lineResolver = resolve;
      lineRejecter = reject;
    });
  };

  const command = async (line: string, expectedCodes: number[]) => {
    socket.write(`${line}\r\n`);
    const reply = await nextReply();
    if (!expectedCodes.includes(reply.code)) {
      throw new Error(`SMTP unexpected code ${reply.code}`);
    }
    return reply;
  };

  try {
    await new Promise<void>((resolve, reject) => {
      const onConnect = () => {
        socket.off('error', reject);
        resolve();
      };
      socket.once(options.secure ? 'secureConnect' : 'connect', onConnect);
      socket.once('error', reject);
    });

    const greeting = await nextReply();
    if (greeting.code !== 220) {
      throw new Error(`SMTP greeting code ${greeting.code}`);
    }

    let ehloReply = await command('EHLO localhost', [250]);

    // Suporte a STARTTLS quando não há TLS direto
    const supportsStartTls = ehloReply.lines.some((line) =>
      /\bSTARTTLS\b/i.test(line),
    );
    if (!options.secure && supportsStartTls) {
      await command('STARTTLS', [220]);
      socket.removeAllListeners('data');
      socket.removeAllListeners('error');
      socket.removeAllListeners('timeout');
      buffer = '';
      multiline = [];
      queuedReplies.length = 0;

      const tlsSocket = tls.connect({
        socket,
        servername,
        rejectUnauthorized: options.rejectUnauthorized,
      });
      attachSocketListeners(tlsSocket);
      await new Promise<void>((resolve, reject) => {
        const onSecure = () => {
          tlsSocket.off('error', reject);
          resolve();
        };
        tlsSocket.once('secureConnect', onSecure);
        tlsSocket.once('error', reject);
      });
      socket = tlsSocket;
      isEncrypted = true;
      ehloReply = await command('EHLO localhost', [250]);
    }

    // Proíbe envio de credenciais sobre conexão não criptografada e exige TLS em produção
    if ((options.user || options.pass) && !isEncrypted) {
      throw new Error('SMTP authentication requires TLS or STARTTLS encryption');
    }
    if (options.requireTls && !isEncrypted) {
      throw new Error('SMTP encrypted connection (TLS/STARTTLS) is required in production');
    }

    if (options.user && options.pass) {
      await command('AUTH LOGIN', [334]);
      await command(Buffer.from(options.user, 'utf8').toString('base64'), [334]);
      await command(Buffer.from(options.pass, 'utf8').toString('base64'), [235]);
    }

    const safeFrom = stripHeaderBreaks(options.from);
    const safeTo = stripHeaderBreaks(options.to);
    await command(`MAIL FROM:<${safeFrom}>`, [250]);
    await command(`RCPT TO:<${safeTo}>`, [250, 251]);
    await command('DATA', [354]);

    const boundary = `----saas-invite-${Date.now().toString(16)}`;
    const message = [
      `From: Sistema SaaS Delivery <${safeFrom}>`,
      `To: <${safeTo}>`,
      `Subject: ${encodeMimeWord(options.subject)}`,
      'MIME-Version: 1.0',
      `Content-Type: multipart/alternative; boundary="${boundary}"`,
      '',
      `--${boundary}`,
      'Content-Type: text/plain; charset=UTF-8',
      'Content-Transfer-Encoding: 8bit',
      '',
      dotStuffBody(options.text),
      '',
      `--${boundary}`,
      'Content-Type: text/html; charset=UTF-8',
      'Content-Transfer-Encoding: 8bit',
      '',
      dotStuffBody(options.html),
      '',
      `--${boundary}--`,
      '.',
    ].join('\r\n');

    socket.write(`${message}\r\n`);
    const dataReply = await nextReply();
    if (dataReply.code !== 250) {
      throw new Error(`SMTP DATA rejected with ${dataReply.code}`);
    }

    await command('QUIT', [221]).catch(() => undefined);
  } finally {
    socket.destroy();
  }
}

@Injectable()
export class TeamMailerService {
  private readonly logger = new Logger(TeamMailerService.name);

  constructor(private readonly configService: ConfigService) { }

  buildAcceptUrl(rawToken: string): string {
    const rawBase =
      this.configService.get<string>('TEAM_INVITE_BASE_URL')?.trim() ||
      this.configService.get<string>('NEXT_PUBLIC_MERCHANT_URL')?.trim() ||
      (isProductionEnv(this.configService) ? '' : 'http://localhost:3000');

    let parsed: URL;
    try {
      parsed = new URL(rawBase);
    } catch {
      throw new ServiceUnavailableException(
        'URL base de convite (TEAM_INVITE_BASE_URL) inválida ou ausente.',
      );
    }

    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      throw new ServiceUnavailableException(
        'URL base de convite (TEAM_INVITE_BASE_URL) deve usar http ou https.',
      );
    }
    if (isProductionEnv(this.configService) && parsed.protocol !== 'https:') {
      throw new ServiceUnavailableException(
        'URL base de convite (TEAM_INVITE_BASE_URL) deve usar https em produção.',
      );
    }

    return `${rawBase.replace(/\/$/, '')}/invite?token=${encodeURIComponent(rawToken)}`;
  }

  async sendInvitationEmail(payload: InvitationEmailPayload): Promise<void> {
    const prod = isProductionEnv(this.configService);
    const host = this.configService.get<string>('SMTP_HOST')?.trim();
    if (!host) {
      throw new ServiceUnavailableException(
        'Serviço de envio de e-mail (SMTP) não configurado para envio de convites.',
      );
    }

    const rawPort = this.configService.get<string>('SMTP_PORT')?.trim() || '587';
    const port = Number(rawPort);
    if (!Number.isInteger(port) || port < 1 || port > 65535) {
      throw new ServiceUnavailableException('Porta SMTP inválida (SMTP_PORT).');
    }

    const secure = this.configService.get<string>('SMTP_SECURE') === 'true' || port === 465;
    const rawRejectUnauthorized = this.configService
      .get<string>('SMTP_TLS_REJECT_UNAUTHORIZED')
      ?.trim()
      .toLowerCase();
    if (prod && rawRejectUnauthorized === 'false') {
      throw new ServiceUnavailableException(
        'Verificação de certificado TLS SMTP não pode ser desabilitada em produção (SMTP_TLS_REJECT_UNAUTHORIZED=false).',
      );
    }
    const rejectUnauthorized = prod ? true : rawRejectUnauthorized !== 'false';
    const rawFrom = this.configService.get<string>('SMTP_FROM')?.trim();
    const from = rawFrom || (prod ? '' : 'noreply@example.invalid');
    if (!from || !EMAIL_REGEX.test(from) || (prod && from.endsWith('.invalid'))) {
      throw new ServiceUnavailableException(
        'Remetente SMTP inválido ou ausente (SMTP_FROM).',
      );
    }

    const user = this.configService.get<string>('SMTP_USER')?.trim() || undefined;
    const pass = this.configService.get<string>('SMTP_PASS')?.trim() || undefined;
    if ((user && !pass) || (!user && pass)) {
      throw new ServiceUnavailableException(
        'Configuração SMTP incompleta: SMTP_USER e SMTP_PASS devem ser informados juntos.',
      );
    }

    const cleanTenant = stripHeaderBreaks(payload.tenantName);
    const cleanRole = stripHeaderBreaks(payload.roleName);
    const subject = `Convite para acessar ${cleanTenant} no Sistema SaaS Delivery`;
    const text = [
      `Você recebeu um convite para integrar a equipe de ${cleanTenant} como ${cleanRole}.`,
      '',
      `Acesse o link abaixo para aceitar o convite (válido até ${payload.expiresAt}):`,
      payload.acceptUrl,
      '',
      'Se você não esperava este convite, ignore este e-mail com segurança.',
    ].join('\n');

    const html = [
      `<p>Você recebeu um convite para integrar a equipe de <strong>${escapeHtml(cleanTenant)}</strong> como <strong>${escapeHtml(cleanRole)}</strong>.</p>`,
      `<p><a href="${escapeHtml(payload.acceptUrl)}">Aceitar convite na equipe</a></p>`,
      `<p>Este link é de uso único e expira em ${escapeHtml(payload.expiresAt)}.</p>`,
    ].join('');

    try {
      await sendSmtpMessage({
        host,
        port,
        secure,
        rejectUnauthorized,
        requireTls: prod,
        user,
        pass,
        from,
        to: payload.to,
        subject,
        text,
        html,
      });
    } catch (error) {
      this.logger.error(
        `Falha ao enviar convite por SMTP: ${error instanceof Error ? error.message : 'erro desconhecido'}`,
      );
      throw new ServiceUnavailableException(
        'Não foi possível enviar o e-mail de convite no momento.',
      );
    }
  }
}

