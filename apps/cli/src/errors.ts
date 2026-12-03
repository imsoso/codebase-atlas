export class AtlasError extends Error {
  readonly code: string;
  readonly status: number;

  constructor(code: string, message: string, status = 400) {
    super(message);
    this.code = code;
    this.status = status;
  }
}

export function errorInfo(error: unknown, code = 'INTERNAL_ERROR') {
  return error instanceof AtlasError ? { code: error.code, message: error.message } : {
    code,
    message: error instanceof Error ? error.message : String(error),
  };
}
