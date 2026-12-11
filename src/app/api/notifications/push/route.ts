import { requirePageStaff } from "@/lib/auth";
import {
  deletePushSubscription,
  recipientFor,
  savePushSubscription,
} from "@/lib/notify";
import { errorResponse } from "@/lib/store";

export async function POST(request: Request) {
  try {
    const session = await requirePageStaff();
    const body = (await request.json().catch(() => null)) as {
      subscription?: unknown;
    } | null;
    await savePushSubscription(recipientFor(session), body?.subscription);
    return Response.json({ ok: true }, { status: 201 });
  } catch (error) {
    return errorResponse(error);
  }
}

export async function DELETE(request: Request) {
  try {
    const session = await requirePageStaff();
    const body = (await request.json().catch(() => null)) as {
      endpoint?: unknown;
    } | null;
    await deletePushSubscription(recipientFor(session), body?.endpoint);
    return Response.json({ ok: true });
  } catch (error) {
    return errorResponse(error);
  }
}
