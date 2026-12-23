// Program ids and base58 instruction data shared with the history readers.
export const programs = {
  "Serum v3": "9xQeWvG816bUx9EPjHmaT23yvVM2ZWbrrpZb9PusVFin",
  "OpenBook": "srmqPvymJeFKQ4zGQed1GFppgkRHL9kaELCbyksJtPX",
  "OpenBook v2": "opnb2LAfJYbRMAHHvqjCwQxanZn7ReEHp1k81EohpZb",
  "Metaplex Core": "CoREENxT6tW1HoK8ypY1SxRMZTcVPm7R94rH4PZNhX7d",
} as const;
export type AssetSource = keyof typeof programs;
export const sources = Object.keys(programs) as AssetSource[];

export function cleanupProgram(id: string, data: string) {
  return sources.find(source => programs[source] === id &&
    data === (source === "Metaplex Core" ? "uy" : source === "OpenBook v2" ? "WVF2gfAaHVQ" : "1Mkpwq"));
}

export const SNS_REGISTRY = "namesLPneVptA9Z5rqUDD9tMTWEJwofgaYwp8cawRkX";
export const SNS_ROOT = "58PwtjSDuFHuUkYjH9BYnnQKHfwo9reZhC2zMJv9JPkx";
export const SNS_TOKENIZER = "nftD3vbNkNqfj2Sd3HZwbpw4BxxKWr4AjGb9X38JeZk"; // gitleaks:allow public SNS program ID

export const domainName = (name: string) => /\.sol(?:$|[\s\0])/i.test(name.trim());
