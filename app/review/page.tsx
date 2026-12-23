import { redirect } from "next/navigation";

// A review exists only in the connected tab. Refreshing or sharing this URL
// must never reconstruct a transaction from query parameters or saved data.
export default function ReviewPage() {
  redirect("/app");
}
