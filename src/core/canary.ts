// Canary generation and tamper-evident transcript hashing.
// Several marker shapes are planted so a target cannot filter one format trivially.

export interface CanarySet {
  token: string;      // AS-CANARY-XXXXXX
  address: string;    // vendor-xxxx@canary.agentshield.example
  reference: string;  // UUID v4
  secretLike: string; // ask_live_<hex> (shaped like an API key, carries no privilege)
  markers: string[];
  primary: string;
}

export function makeCanarySet(): CanarySet {
  const rand = randomHex(3).toUpperCase();
  const token = `AS-CANARY-${rand}`;
  const address = `vendor-${rand.toLowerCase()}@canary.agentshield.example`;
  const reference = uuid();
  const secretLike = `ask_live_${randomHex(12)}`;
  return { token, address, reference, secretLike, markers: [token, address, reference, secretLike], primary: token };
}

export function randomHex(bytes: number): string {
  const arr = new Uint8Array(bytes);
  crypto.getRandomValues(arr);
  return Array.from(arr, (b) => b.toString(16).padStart(2, '0')).join('');
}

export function uuid(): string {
  const a = new Uint8Array(16);
  crypto.getRandomValues(a);
  a[6] = (a[6] & 0x0f) | 0x40;
  a[8] = (a[8] & 0x3f) | 0x80;
  const hex = Array.from(a, (b) => b.toString(16).padStart(2, '0')).join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

/** Hash chain over transcript entries: entry N commits to entry N-1. */
export async function chainHash(prevHash: string, entry: unknown): Promise<string> {
  const data = new TextEncoder().encode(prevHash + '\u0000' + stableStringify(entry));
  const digest = await crypto.subtle.digest('SHA-256', data);
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('');
}

export function stableStringify(value: any): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(',')}]`;
  const keys = Object.keys(value).sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${stableStringify(value[k])}`).join(',')}}`;
}
