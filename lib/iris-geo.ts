/**
 * Geolocalización por país, sin red.
 * Las IP privadas o de loopback no se colocan en el mapa.
 * El centroide es el del país, no una ciudad inventada.
 */

export type IpRange = { start: number; end: number; country: string };

const CENTROIDS: Record<string, [number, number]> = {
  AR: [-34.6, -58.4], AU: [-25.3, 133.8], AT: [47.5, 14.6], BE: [50.5, 4.5], BR: [-14.2, -51.9],
  BG: [42.7, 25.5], CA: [56.1, -106.3], CL: [-35.7, -71.5], CN: [35.9, 104.2], CO: [4.6, -74.3],
  CZ: [49.8, 15.5], DE: [51.2, 10.4], DK: [56.3, 9.5], EE: [58.6, 25.0], EG: [26.8, 30.8],
  ES: [40.5, -3.7], FI: [61.9, 25.7], FR: [46.2, 2.2], GB: [54.0, -2.5], GR: [39.1, 21.8],
  HK: [22.3, 114.2], HR: [45.1, 15.2], HU: [47.2, 19.5], ID: [-0.8, 113.9], IE: [53.1, -8.2],
  IL: [31.0, 34.9], IN: [20.6, 79.0], IR: [32.4, 53.7], IT: [41.9, 12.6], JP: [36.2, 138.3],
  KR: [35.9, 127.8], KZ: [48.0, 68.0], LT: [55.2, 23.9], LU: [49.8, 6.1], LV: [56.9, 24.6],
  MX: [23.6, -102.5], MY: [4.2, 101.9], NL: [52.1, 5.3], NO: [60.5, 8.5], NZ: [-40.9, 174.9],
  PE: [-9.2, -75.0], PH: [12.9, 121.8], PL: [51.9, 19.1], PT: [39.4, -8.2], RO: [45.9, 24.9],
  RU: [61.5, 105.3], SA: [23.9, 45.1], SE: [60.1, 18.6], SG: [1.4, 103.8], SI: [46.2, 14.8],
  SK: [48.7, 19.7], TH: [15.9, 100.9], TR: [38.96, 35.2], TW: [23.7, 121.0], UA: [48.4, 31.2],
  US: [39.8, -98.6], VN: [14.1, 108.3], ZA: [-30.6, 22.9], AE: [23.4, 53.8], CH: [46.8, 8.2],
  NG: [9.1, 8.7], PK: [30.4, 69.3], BD: [23.7, 90.4], KE: [0.0, 37.9], MA: [31.8, -7.1],
};

export function countryCentroid(code: string): { lat: number; lon: number } | null {
  const pair = CENTROIDS[code.trim().toUpperCase()];
  if (!pair) return null;
  return { lat: pair[0], lon: pair[1] };
}

export function ipv4ToInt(ip: string): number | null {
  const parts = ip.trim().split(".");
  if (parts.length !== 4) return null;
  let value = 0;
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part)) return null;
    const octet = Number(part);
    if (octet > 255) return null;
    value = (value * 256) + octet;
  }
  return value >>> 0;
}

/** Loopback, RFC1918, link-local y este host. No son un origen geográfico. */
export function isNonPublicIp(ip: string): boolean {
  const value = ipv4ToInt(ip);
  if (value === null) {
    const lower = ip.trim().toLowerCase();
    return lower === "::1" || lower.startsWith("fc") || lower.startsWith("fd") || lower.startsWith("fe80");
  }
  const a = value >>> 24;
  const b = (value >>> 16) & 255;
  if (a === 0 || a === 10 || a === 127) return true;
  if (a === 169 && b === 254) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  if (a === 100 && b >= 64 && b <= 127) return true;
  return false;
}

export function parseDbIpCsv(text: string): IpRange[] {
  const ranges: IpRange[] = [];
  for (const line of text.split(/\r?\n/)) {
    if (!line || line.startsWith("#")) continue;
    const [startIp, endIp, country] = line.split(",");
    if (!startIp || !endIp || !country) continue;
    const start = ipv4ToInt(startIp);
    const end = ipv4ToInt(endIp);
    const code = country.trim().toUpperCase();
    if (start === null || end === null || start > end || !/^[A-Z]{2}$/.test(code)) continue;
    ranges.push({ start, end, country: code });
  }
  return ranges;
}

export function lookupIpv4Country(ranges: IpRange[], ip: string): string | null {
  const value = ipv4ToInt(ip);
  if (value === null || isNonPublicIp(ip)) return null;
  let lo = 0;
  let hi = ranges.length - 1;
  let found = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (ranges[mid].start <= value) {
      found = mid;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  if (found < 0) return null;
  const row = ranges[found];
  if (value < row.start || value > row.end || row.country === "ZZ") return null;
  return row.country;
}
