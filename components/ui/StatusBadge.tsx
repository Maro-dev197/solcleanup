import type { AccountStatus } from "@/lib/scan";

const styles: Record<AccountStatus, { label: string; dot: string; text: string }> = {
  empty: { label: "Empty", dot: "bg-hi", text: "text-hi" },
  dust: { label: "Burn", dot: "bg-warn", text: "text-hi" },
  protected: { label: "Protected", dot: "bg-low", text: "text-mid" },
};

/** Protected rows can be manual closes, explicit burns or locked accounts. */
export function StatusBadge({ status, frozen, closable, burn }: { status: AccountStatus; frozen: boolean; closable: boolean; burn: boolean }) {
  const s = frozen
    ? { label: "Frozen", dot: "bg-frozen", text: "text-frozen" }
    : status === "protected"
      ? closable
        ? burn ? styles.dust : { ...styles.empty, label: "Close" }
        : { label: "Can't close", dot: "bg-low", text: "text-mid" }
      : styles[status];
  return (
    <span className={`inline-flex items-center gap-2 text-12 ${s.text}`}>
      <span className={`size-1.5 rounded-full ${s.dot}`} aria-hidden />
      {s.label}
    </span>
  );
}
