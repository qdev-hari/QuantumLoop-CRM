import type { ContentfulStatusCode } from "hono/utils/http-status";

export type ErrorCode =
  | "bad_request"
  | "unauthorized"
  | "forbidden"
  | "not_found"
  | "conflict"
  | "too_large"
  | "rate_limited"
  | "server_error";

const CODES: Record<number, ErrorCode> = {
  400: "bad_request",
  401: "unauthorized",
  403: "forbidden",
  404: "not_found",
  409: "conflict",
  413: "too_large",
  422: "bad_request",
  429: "rate_limited",
};

/** Thrown anywhere in a request; turned into { error: { code, message, fields? } } by app.onError. */
export class AppError extends Error {
  constructor(
    public status: ContentfulStatusCode,
    message: string,
    public fields?: Record<string, string>,
    public extra?: Record<string, unknown>,
  ) {
    super(message);
  }
  get code(): ErrorCode {
    return CODES[this.status] ?? "server_error";
  }
}

export const badRequest = (message: string, fields?: Record<string, string>) =>
  new AppError(400, message, fields);
export const forbidden = (message = "You do not have access to that.") => new AppError(403, message);
export const notFound = (message = "Not found.") => new AppError(404, message);
export const conflict = (message: string, extra?: Record<string, unknown>) =>
  new AppError(409, message, undefined, extra);

/** Assert a row exists, else 404. */
export function found<T>(row: T | undefined | null, message?: string): T {
  if (row === undefined || row === null) throw notFound(message);
  return row;
}
