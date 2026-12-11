import { requirePageStaff } from "@/lib/auth";
import { recipientFor, setEmailEnabled } from "@/lib/notify";
import { errorResponse, HttpError } from "@/lib/store";

export async function PATCH(request: Request) {
  try {
    const session = await requirePageStaff();
    const body = (await request.json().catch(() => null)) as {
      emailEnabled?: unknown;
    } | null;
    if (typeof body?.emailEnabled !== "boolean") {
      throw new HttpError(400, "Choose whether to get emails.");
    }
    await setEmailEnabled(recipientFor(session), body.emailEnabled);
    return Response.json({ emailEnabled: body.emailEnabled });
  } catch (error) {
    return errorResponse(error);
  }
}
