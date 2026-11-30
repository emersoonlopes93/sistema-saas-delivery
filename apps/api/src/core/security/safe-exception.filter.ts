import { ArgumentsHost, Catch, ExceptionFilter, HttpException, HttpStatus, Logger } from '@nestjs/common';
import type { Request, Response } from 'express';
import { getRequestContext } from '../observability/request-context.js';
import { unhandledErrorsTotal } from '../observability/metrics.js';

/**
 * Last-resort filter. HttpExceptions keep their exact existing body (clients and tests rely on it);
 * anything else becomes a generic 500 carrying only the request id. Stack traces and driver/provider
 * messages are logged (redacted by the logger), never returned.
 */
@Catch()
export class SafeExceptionFilter implements ExceptionFilter {
  private readonly logger = new Logger('UnhandledException');

  catch(exception: unknown, host: ArgumentsHost): void {
    const res = host.switchToHttp().getResponse<Response>();
    const req = host.switchToHttp().getRequest<Request>();
    if (res.headersSent) return;

    if (exception instanceof HttpException) {
      const status = exception.getStatus();
      if (status >= 500) {
        unhandledErrorsTotal.inc();
        this.logger.error(`${req.method} http_${status}: ${exception.name}: ${exception.message}`);
        res.status(status).json({
          statusCode: status,
          message: 'Erro interno do servidor.',
          requestId: getRequestContext()?.requestId,
        });
        return;
      }
      res.status(status).json(exception.getResponse());
      return;
    }

    const status = httpStatusFromParserError(exception);
    if (status) {
      res.status(status).json({ statusCode: status, message: status === 413 ? 'Payload muito grande.' : 'Requisição inválida.' });
      return;
    }

    unhandledErrorsTotal.inc();
    const error = exception instanceof Error ? exception : new Error('non-error thrown');
    this.logger.error(`${req.method} unhandled: ${error.name}: ${error.message}`);
    res.status(HttpStatus.INTERNAL_SERVER_ERROR).json({
      statusCode: 500,
      message: 'Erro interno do servidor.',
      requestId: getRequestContext()?.requestId,
    });
  }
}

/** body-parser errors carry `status`/`type`; map only the client-error ones. */
export function httpStatusFromParserError(error: unknown): number | null {
  if (!error || typeof error !== 'object') return null;
  const status = (error as { status?: unknown; statusCode?: unknown }).status ?? (error as { statusCode?: unknown }).statusCode;
  return typeof status === 'number' && status >= 400 && status < 500 ? status : null;
}

/** Express-level error handler for failures raised before Nest routing (JSON parse, payload too large). */
export function parserErrorHandler(err: unknown, _req: Request, res: Response, next: (e?: unknown) => void): void {
  if (res.headersSent) return next(err);
  const status = httpStatusFromParserError(err);
  if (status) {
    res.status(status).json({ statusCode: status, message: status === 413 ? 'Payload muito grande.' : 'Requisição inválida.' });
    return;
  }
  unhandledErrorsTotal.inc();
  res.status(500).json({ statusCode: 500, message: 'Erro interno do servidor.', requestId: getRequestContext()?.requestId });
}
