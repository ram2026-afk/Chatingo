import { requirePageStaff } from "@/lib/auth";
import {
  markConversationNotificationsRead,
  markNotificationsRead,
  notificationFeed,
  recipientFor,
} from "@/lib/notify";
import { errorResponse, HttpError } from "@/lib/store";
import type { NotificationKind } from "@/lib/types";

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
    const recipient = recipientFor(session);
    const body = (await request.json().catch(() => null)) as {
      ids?: unknown;
      all?: unknown;
      conversationId?: unknown;
    } | null;
    if (body?.all === true) {
      await markNotificationsRead(recipient, null);
      return Response.json({ ok: true });
    }
    if (
      typeof body?.conversationId === "string" &&
      /^[0-9a-f-]{16,}$/i.test(body.conversationId)
    ) {
      const kinds: NotificationKind[] =
        session.role === "admin"
          ? ["visitor_message", "join_request"]
          : ["page_message", "join_accepted", "visitor_message", "join_request"];
      await markConversationNotificationsRead(
        body.conversationId,
        kinds,
        recipient,
      );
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
    await markNotificationsRead(recipient, ids);
    return Response.json({ ok: true });
  } catch (error) {
    return errorResponse(error);
  }
}
