import "server-only";
import { HttpError } from "../http-error";

export function check(ok: unknown, code: string, status = 422): asserts ok {
  if (!ok) throw new HttpError(status, code);
}
