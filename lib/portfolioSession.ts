// Only confirmed public signatures, for this tab. The fee index can lag
// behind a new claim or miss a fee-free operation entirely.
const recent = new Map<string, Set<string>>();

export function rememberActivity(wallet: string, signature: string) {
  const set = recent.get(wallet) ?? new Set<string>();
  set.add(signature);
  recent.set(wallet, set);
}

export function recentActivity(wallet: string) {
  return Array.from(recent.get(wallet) ?? []).reverse();
}
