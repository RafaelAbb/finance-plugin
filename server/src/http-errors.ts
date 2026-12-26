import type { ErrorRequestHandler } from "express";
import { log } from "./log.js";

/**
 * The last handler of every app here. Express's own prints the whole error, and a body that could
 * not be parsed is part of that error: a household's payees and amounts would land in the server's
 * log. Here the log gets the kind of problem only, and the caller a short answer with no stack.
 */
export const quietErrors: ErrorRequestHandler = (err: { status?: unknown; statusCode?: unknown; type?: unknown }, req, res, next) => {
  const s = Number(err?.status ?? err?.statusCode);
  const status = s >= 400 && s < 600 ? s : 500;
  const type = typeof err?.type === "string" && /^[a-z.]{1,40}$/.test(err.type) ? err.type : status < 500 ? "bad request" : "error";
  log(`request failed: ${req.method} ${status} (${type})`);
  if (res.headersSent) return next(err);
  res.set("cache-control", "no-store").status(status).json({
    error:
      status === 413 ? "The request is too large."
      : type === "entity.parse.failed" ? "The request body is not valid JSON."
      : status < 500 ? "The request could not be read."
      : "Something went wrong on the server.",
  });
};
