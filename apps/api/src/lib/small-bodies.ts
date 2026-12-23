// A size limit for every request that is not a file upload. Bun.serve allows 21 MB so a visit can carry
// two camera photos, but that size has no business on a JSON request, least of all on the sign-in routes
// that anyone can reach. The largest JSON the API takes on purpose is an email design (400,000
// characters, which can pass 1 MB once escaped), so 2 MB leaves room. Uploads are multipart and each
// upload route sets its own limit.

import { bodyLimit } from "hono/body-limit";
import { createMiddleware } from "hono/factory";
import { AppError } from "./errors";

export const SMALL_BODY_MAX = 2 * 1024 * 1024;

const limit = bodyLimit({
  maxSize: SMALL_BODY_MAX,
  onError: () => {
    throw new AppError(413, "That is too much to send at once.");
  },
});

export const smallBodies = createMiddleware(async (c, next) => {
  const method = c.req.method;
  if (method === "GET" || method === "HEAD") return next();
  if ((c.req.header("content-type") ?? "").toLowerCase().startsWith("multipart/form-data")) return next();
  return limit(c, next);
});
