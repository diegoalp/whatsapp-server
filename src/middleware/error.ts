import { NextFunction, Request, Response } from 'express';
import { ZodError } from 'zod';
import { logger } from '../utils/logger';

export class AppError extends Error {
  public readonly statusCode: number;
  public readonly code: string;
  public readonly details?: unknown;

  constructor(statusCode: number, message: string, code = 'ERROR', details?: unknown) {
    super(message);
    this.statusCode = statusCode;
    this.code = code;
    this.details = details;
  }
}

export function asyncHandler(
  fn: (req: Request, res: Response, next: NextFunction) => Promise<unknown>,
) {
  return (req: Request, res: Response, next: NextFunction): void => {
    Promise.resolve(fn(req, res, next)).catch(next);
  };
}

export function errorHandler(err: unknown, req: Request, res: Response, _next: NextFunction): void {
  if (err instanceof AppError) {
    res.status(err.statusCode).json({
      error: {
        code: err.code,
        message: err.message,
        ...(err.details !== undefined ? { details: err.details } : {}),
      },
    });
    return;
  }

  if (err instanceof ZodError) {
    res.status(400).json({
      error: {
        code: 'VALIDATION_ERROR',
        message: 'Dados inválidos na requisição',
        details: err.issues.map((issue) => ({
          field: issue.path.join('.'),
          message: issue.message,
        })),
      },
    });
    return;
  }

  // PostgreSQL / MySQL unique violation or invalid UUID
  if (err && typeof err === 'object' && 'code' in err) {
    const dbCode = String((err as { code?: unknown }).code);
    if (dbCode === '23505' || dbCode === 'ER_DUP_ENTRY') {
      res.status(409).json({
        error: {
          code: 'DUPLICATE_RESOURCE',
          message: 'Já existe um registro com esses dados',
        },
      });
      return;
    }
    if (dbCode === '22P02') {
      res.status(400).json({
        error: {
          code: 'INVALID_IDENTIFIER',
          message: 'Identificador inválido',
        },
      });
      return;
    }
  }

  const message = err instanceof Error ? err.message : 'Erro interno do servidor';
  logger.error('Erro não tratado', {
    method: req.method,
    path: req.originalUrl,
    error: message,
  });

  res.status(500).json({
    error: {
      code: 'INTERNAL_SERVER_ERROR',
      message: 'Erro interno do servidor',
    },
  });
}
