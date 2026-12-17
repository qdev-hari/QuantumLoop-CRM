import type { AppType } from "@crm/api/src/app";
import { type ClientResponse, hc } from "hono/client";
import { reached, unreachable } from "./online";

const NO_CONNECTION = "No connection. Check your internet and try again.";
const NOT_SAVED = "You're offline, so nothing was sent or saved. Try again when you're back online.";
const MAYBE_SAVED = "The connection failed, so this may not have been saved. Check before trying again.";

/** fetch, saying plainly what a lost connection means for what was being done. */
export async function send(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  const reading = (init?.method ?? "GET").toUpperCase() === "GET";
  const offline = !navigator.onLine; // before sending: then it cannot have arrived
  try {
    const res = await fetch(input, init);
    reached();
    return res;
  } catch {
    unreachable();
    throw new ApiError(0, reading ? NO_CONNECTION : offline ? NOT_SAVED : MAYBE_SAVED, "network");
  }
}

/** Typed API client generated from the server's routes (PLAN 6). Never hand-write request types. */
export const api = hc<AppType>("/api", {
  init: { credentials: "same-origin" },
  fetch: send,
});

export class ApiError extends Error {
  constructor(
    public status: number,
    message: string,
    public code: string,
    public fields?: Record<string, string>,
    public extra: Record<string, unknown> = {},
  ) {
    super(message);
  }
}

let onUnauthorized: (() => void) | null = null;
export function setUnauthorizedHandler(fn: () => void) {
  onUnauthorized = fn;
}

type AnyResponse = { ok: boolean; status: number; json(): Promise<any> };
/** The success body of a typed client response (Hono's ClientResponse<T>), or any for raw fetch. */
type Json<R> = R extends ClientResponse<infer T, infer _S, infer _F> ? T : R extends Response ? any : never;

/** Await a client call and return its JSON, throwing ApiError for any non-2xx response. */
export async function call<R extends AnyResponse>(request: Promise<R> | R): Promise<Json<R>> {
  const res = await request;
  if (res.ok) {
    if (res.status === 204) return undefined as Json<R>;
    try {
      return (await res.json()) as Json<R>;
    } catch {
      throw new ApiError(0, "The connection dropped. Refresh the page to see what was saved.", "network");
    }
  }
  let body: {
    error?: { code?: string; message?: string; fields?: Record<string, string> } & Record<string, unknown>;
  } = {};
  try {
    body = (await res.json()) as typeof body;
  } catch {
    // not JSON
  }
  if (res.status === 401) onUnauthorized?.();
  const err = body.error ?? {};
  const { code, message, fields, ...extra } = err;
  throw new ApiError(
    res.status,
    message ?? (res.status === 413 ? "That upload is too large." : "Something went wrong. Please try again."),
    code ?? "error",
    fields,
    extra,
  );
}

/** Upload FormData to an API path (multipart is not typed by the RPC client). */
export async function upload<T>(path: string, form: FormData, method = "POST"): Promise<T> {
  return call(send(`/api${path}`, { method, body: form, credentials: "same-origin" })) as Promise<T>;
}

export function errorMessage(err: unknown): string {
  if (err instanceof ApiError) return err.message;
  if (err instanceof Error) return err.message;
  return "Something went wrong. Please try again.";
}
