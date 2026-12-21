import { enroll } from "@/server/migration/enrollment";
import { bodyOf, failureResponse, headers } from "@/server/migration/http";

export async function POST(req: Request) {
  try {
    return Response.json(await enroll(await bodyOf(req, false)), { headers });
  } catch (e) {
    return failureResponse(e);
  }
}
