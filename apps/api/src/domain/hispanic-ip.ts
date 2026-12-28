import { isIP } from "node:net";
import { inflateRawSync } from "node:zlib";
import { IPV4_RANGES, IPV6_RANGES } from "./hispanic-ip-ranges.js";

/** [first, last, first, last, …], sorted. See scripts/rangos-ip-hispanos.mjs for the packed format. */
function unpack(packed: string): BigUint64Array {
  const bounds: bigint[] = [];
  let value = 0n, shift = 0n, previous = 0n;
  for (const byte of inflateRawSync(Buffer.from(packed, "base64"))) {
    value |= BigInt(byte & 127) << shift;
    if (byte & 128) { shift += 7n; continue; }
    previous += value;
    bounds.push(previous);
    value = 0n;
    shift = 0n;
  }
  return BigUint64Array.from(bounds);
}

const ipv4Ranges = unpack(IPV4_RANGES);
const ipv6Ranges = unpack(IPV6_RANGES);

function contains(ranges: BigUint64Array, value: bigint): boolean {
  let low = 0, high = ranges.length / 2 - 1;
  while (low <= high) {
    const middle = (low + high) >> 1;
    if (value < ranges[middle * 2]!) high = middle - 1;
    else if (value > ranges[middle * 2 + 1]!) low = middle + 1;
    else return true;
  }
  return false;
}

const ipv4Number = (ip: string) => ip.split(".").reduce((total, part) => total * 256n + BigInt(part), 0n);

/** The first 64 bits of an IPv6 address: the network, which is all the table keeps. */
function ipv6Prefix(ip: string): bigint {
  const [head = "", tail] = ip.split("%")[0]!.split("::");
  const groups = head ? head.split(":") : [];
  if (tail !== undefined) {
    const rest = tail ? tail.split(":") : [];
    // A dotted IPv4 ending takes the space of two groups.
    const width = rest.length + (rest.at(-1)?.includes(".") ? 1 : 0);
    while (groups.length < 8 - width) groups.push("0");
    groups.push(...rest);
  }
  return groups.slice(0, 4).reduce((total, group) => (total << 16n) | BigInt("0x" + group), 0n);
}

/** Whether a public IP belongs to a Spanish-speaking country. Looked up in memory: the address goes nowhere. */
export function isHispanicIp(ip: string): boolean {
  const address = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(ip)?.[1] ?? ip;
  const version = isIP(address);
  if (version === 4) return contains(ipv4Ranges, ipv4Number(address));
  if (version === 6) return contains(ipv6Ranges, ipv6Prefix(address));
  return false;
}
