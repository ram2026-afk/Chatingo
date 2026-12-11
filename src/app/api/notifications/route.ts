import { requirePageStaff } from "@/lib/auth";
import {
  markNotificationsRead,
  notificationFeed,
  recipientFor,
} from "@/lib/notify";
import { errorResponse, HttpError } from "@/lib/store";

export async function GET() {
  try {
    const session = await requirePageStaff();
    return Response.json(await notificationFeed(recipientFor(session)));
  } catch (error) {
    return errorResponse(error);
  }
}

export async function PATCH(request: Request) {
  try {
    const session = await requirePageStaff();
    const body = (await request.json().catch(() => null)) as {
      ids?: unknown;
      all?: unknown;
    } | null;
    if (body?.all === true) {
      await markNotificationsRead(recipientFor(session), null);
      return Response.json({ ok: true });
    }
    const ids = body?.ids;
    if (
      !Array.isArray(ids) ||
      ids.length > 100 ||
      !ids.every((id) => typeof id === "string" && /^[0-9a-f-]{16,}$/i.test(id))
    ) {
      throw new HttpError(400, "Choose notifications to mark as read.");
    }
    await markNotificationsRead(recipientFor(session), ids);
    return Response.json({ ok: true });
  } catch (error) {
    return errorResponse(error);
  }
}
