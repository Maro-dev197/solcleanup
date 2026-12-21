import type { Metadata } from "next";
import { AdminApp } from "@/components/admin/AdminApp";

/** Admin sign-in is reached directly before the session-only nav tab appears. */
export const metadata: Metadata = {
  title: "Page not found",
  robots: { index: false, follow: false, nocache: true },
};

export default function ControlRoomPage() {
  return <AdminApp />;
}
