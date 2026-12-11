import type { Metadata } from "next";
import { BroadcastEmailForm } from "@/components/broadcast-email-form";

export const metadata: Metadata = {
  title: "Email all users",
  robots: { index: false, follow: false },
};

export default function BroadcastEmailPage() {
  return <BroadcastEmailForm />;
}
