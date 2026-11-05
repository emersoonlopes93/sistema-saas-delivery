/**
 * Erros padronizados da aplicação
 */

export class AppError extends Error {
  public readonly statusCode: number;
  public readonly code: string;

  constructor(message: string, statusCode = 400, code = 'APP_ERROR') {
    super(message);
    this.name = 'AppError';
    this.statusCode = statusCode;
    this.code = code;
    Object.setPrototypeOf(this, new.target.prototype);
  }
}

export class UnauthorizedError extends AppError {
  constructor(message = 'Não autorizado') {
    super(message, 401, 'UNAUTHORIZED');
  }
}

export class ForbiddenError extends AppError {
  constructor(message = 'Acesso negado para este recurso') {
    super(message, 403, 'FORBIDDEN');
  }
}

export class TenantNotFoundError extends AppError {
  constructor(message = 'Tenant não encontrado ou inativo') {
    super(message, 404, 'TENANT_NOT_FOUND');
  }
}

export class StoreNotFoundError extends AppError {
  constructor(message = 'Loja não encontrada ou inativa') {
    super(message, 404, 'STORE_NOT_FOUND');
  }
}
