import "server-only";
import { HttpError } from "../http-error";
import { check, issue, origin } from "./model";
import { bounded, message } from "./transport";

export const headers = { "cache-control": "no-store", "x-content-type-options": "nosniff" };
export function failureResponse(e: unknown, text = false) {
  const status = e instanceof HttpError ? e.status : 500;
  const error = issue(e);
  return text ? new Response(error, { status, headers }) : Response.json({ error }, { status, headers });
}

export async function bodyOf(req: Request, browser: boolean) {
  check(req.headers.get("content-type")?.split(";")[0].trim() === "application/json", "JSON_REQUIRED", 415);
  if (browser)
    check(
      req.headers.get("origin") === origin && process.env.PUBLIC_ORIGIN?.replace(/\/+$/, "") === origin,
      "WRONG_ORIGIN",
      403,
    );
  else check(!req.headers.has("origin") && !req.headers.has("cookie"), "UNAUTHENTICATED", 403);
  check(Number(req.headers.get("content-length")) <= 65_536, "SIZE_LIMIT", 413);
  return message(await bounded(req.body, 65_536));
}
