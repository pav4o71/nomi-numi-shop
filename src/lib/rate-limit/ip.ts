/**
 * Client-IP normalisation for rate-limit keys. Server-only.
 * IPv4 is used as-is; IPv4-mapped IPv6 collapses to its IPv4; other IPv6
 * collapses to its /64 so one subscriber is one bucket.
 */

import { isIP } from "node:net";

const INVALID = "Invalid IP address for rate-limit key";

function expandIpv6(address: string): string[] {
  let addr = address.toLowerCase();
  // Embedded dotted IPv4 tail -> two hex groups.
  const lastColon = addr.lastIndexOf(":");
  const tail = addr.slice(lastColon + 1);
  if (tail.includes(".")) {
    const octets = tail.split(".").map(Number);
    const hi = ((octets[0]! << 8) | octets[1]!).toString(16);
    const lo = ((octets[2]! << 8) | octets[3]!).toString(16);
    addr = `${addr.slice(0, lastColon + 1)}${hi}:${lo}`;
  }
  const halves = addr.split("::");
  if (halves.length > 2) throw new Error(INVALID);
  const head = halves[0] ? halves[0].split(":") : [];
  const rest = halves.length === 2 && halves[1] ? halves[1].split(":") : [];
  const missing = halves.length === 2 ? 8 - head.length - rest.length : 0;
  if (missing < 0 || (halves.length === 1 && head.length !== 8)) throw new Error(INVALID);
  const groups = [...head, ...Array<string>(missing).fill("0"), ...rest];
  if (groups.length !== 8) throw new Error(INVALID);
  return groups.map((g) => g.padStart(4, "0"));
}

export function normalizeIpKey(raw: string): string {
  const trimmed = raw.trim();
  const zone = trimmed.indexOf("%");
  const value = zone === -1 ? trimmed : trimmed.slice(0, zone);
  const version = isIP(value);
  if (version === 0) throw new Error(INVALID);
  if (version === 4) return value;

  const g = expandIpv6(value);
  const mapped = g.slice(0, 5).every((x) => x === "0000") && g[5] === "ffff";
  if (mapped) {
    const hi = parseInt(g[6]!, 16);
    const lo = parseInt(g[7]!, 16);
    return `${hi >> 8}.${hi & 255}.${lo >> 8}.${lo & 255}`;
  }
  return `${g[0]}:${g[1]}:${g[2]}:${g[3]}::/64`;
}
