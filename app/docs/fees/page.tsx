import { redirect } from "next/navigation";

// A shared or refreshed link opens the public schedule without a pending claim.
export default function FeesPage() {
  redirect("/docs#fees");
}
