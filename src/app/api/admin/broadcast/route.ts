import { requireAdmin } from "@/lib/auth";
import {
  countBroadcastRecipients,
  readBroadcastAttachment,
  sendBroadcastEmail,
} from "@/lib/broadcast";
import { errorResponse } from "@/lib/store";

export const maxDuration = 300;

export async function GET() {
  try {
    await requireAdmin();
    return Response.json(await countBroadcastRecipients());
  } catch (error) {
    return errorResponse(error);
  }
}

export async function POST(request: Request) {
  try {
    await requireAdmin();
    const form = await request.formData();
    const file = form.get("attachment");
    const attachment = await readBroadcastAttachment(
      file instanceof File ? file : null,
    );
    const result = await sendBroadcastEmail({
      subject: form.get("subject"),
      body: form.get("body"),
      attachment,
    });
    return Response.json(result);
  } catch (error) {
    return errorResponse(error);
  }
}
