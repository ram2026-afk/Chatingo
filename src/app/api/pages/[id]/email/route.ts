import { requirePageStaff } from "@/lib/auth";
import {
  countPageCustomerEmails,
  readBroadcastAttachment,
  sendPageCustomerEmail,
} from "@/lib/broadcast";
import {
  assertPageManageAccess,
  errorResponse,
} from "@/lib/store";

export const maxDuration = 300;

type Context = { params: Promise<{ id: string }> };

export async function GET(_request: Request, context: Context) {
  try {
    const session = await requirePageStaff();
    const { id } = await context.params;
    await assertPageManageAccess(
      { role: session.role, accountId: session.accountId },
      id,
    );
    return Response.json(await countPageCustomerEmails(id));
  } catch (error) {
    return errorResponse(error);
  }
}

export async function POST(request: Request, context: Context) {
  try {
    const session = await requirePageStaff();
    const { id } = await context.params;
    await assertPageManageAccess(
      { role: session.role, accountId: session.accountId },
      id,
    );
    const form = await request.formData();
    const file = form.get("attachment");
    const attachment = await readBroadcastAttachment(
      file instanceof File ? file : null,
    );
    const result = await sendPageCustomerEmail({
      pageId: id,
      subject: form.get("subject"),
      body: form.get("body"),
      attachment,
    });
    return Response.json(result);
  } catch (error) {
    return errorResponse(error);
  }
}
