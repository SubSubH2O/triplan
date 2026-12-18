import dns from "node:dns/promises";
import https from "node:https";
import net from "node:net";

const ALLOWED_HOSTS = new Set([
  "maps.app.goo.gl",
  "goo.gl",
  "share.google",
  "www.google.com",
  "google.com",
  "maps.google.com",
]);

const SHORTENER_HOSTS = new Set(["maps.app.goo.gl", "goo.gl", "share.google"]);

const MAX_REDIRECTS = 5;
const HOP_TIMEOUT_MS = 5000;
const MAX_BODY_BYTES = 64 * 1024;

export class ResolverError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ResolverError";
  }
}

export interface LookupAddress {
  address: string;
  family: number;
}

export interface HopResponse {
  statusCode: number;
  location?: string;
}

export interface ResolverDeps {
  lookup?: (hostname: string) => Promise<LookupAddress[]>;
  requestHop?: (url: URL, pinned: LookupAddress) => Promise<HopResponse>;
}

function ipv4ToInt(ip: string): number {
  const parts = ip.split(".").map(Number);
  return (((parts[0] ?? 0) << 24) | ((parts[1] ?? 0) << 16) | ((parts[2] ?? 0) << 8) | (parts[3] ?? 0)) >>> 0;
}

function isPrivateIpv4(ip: string): boolean {
  const n = ipv4ToInt(ip);
  const inRange = (start: string, maskBits: number) => {
    const mask = maskBits === 0 ? 0 : (~0 << (32 - maskBits)) >>> 0;
    return (n & mask) === (ipv4ToInt(start) & mask);
  };
  return (
    inRange("0.0.0.0", 8) ||
    inRange("10.0.0.0", 8) ||
    inRange("100.64.0.0", 10) ||
    inRange("127.0.0.0", 8) ||
    inRange("169.254.0.0", 16) ||
    inRange("172.16.0.0", 12) ||
    inRange("192.0.0.0", 24) ||
    inRange("192.168.0.0", 16) ||
    inRange("198.18.0.0", 15) ||
    inRange("224.0.0.0", 4) ||
    inRange("240.0.0.0", 4)
  );
}

/** Return true if an IPv4 or IPv6 address is loopback, private, link-local, or reserved. */
export function isPrivateOrReservedIp(ip: string): boolean {
  const version = net.isIP(ip);
  if (version === 4) return isPrivateIpv4(ip);
  if (version !== 6) return true;

  const lower = ip.toLowerCase();
  if (lower === "::1" || lower === "::") return true;

  // Handle IPv4-mapped IPv6 (e.g. ::ffff:127.0.0.1)
  const v4Mapped = lower.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/);
  if (v4Mapped?.[1]) return isPrivateIpv4(v4Mapped[1]);

  // Unique local (fc00::/7) and link-local (fe80::/10)
  if (lower.startsWith("fc") || lower.startsWith("fd")) return true;
  if (lower.startsWith("fe8") || lower.startsWith("fe9") || lower.startsWith("fea") || lower.startsWith("feb")) {
    return true;
  }

  return false;
}

/** Validate scheme, port, credentials, exact host allowlist, and blocked redirect paths. */
export function validateMapsUrl(rawUrl: string): URL {
  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    throw new ResolverError("Invalid URL");
  }

  if (url.protocol !== "https:") {
    throw new ResolverError("Only HTTPS URLs are allowed");
  }
  if (url.port !== "" && url.port !== "443") {
    throw new ResolverError("Non-standard ports are not allowed");
  }
  if (url.username !== "" || url.password !== "") {
    throw new ResolverError("URL credentials are not allowed");
  }

  const host = url.hostname.toLowerCase();
  if (!ALLOWED_HOSTS.has(host)) {
    if (host === "consent.google.com") {
      throw new ResolverError("Google consent page blocked the link; please paste the full Google Maps URL");
    }
    throw new ResolverError(`Host not allowed: ${host}`);
  }

  if (url.pathname === "/url") {
    throw new ResolverError("Google /url redirect endpoints are not allowed");
  }

  return url;
}

async function defaultLookup(hostname: string): Promise<LookupAddress[]> {
  return dns.lookup(hostname, { all: true });
}

function defaultRequestHop(url: URL, pinned: LookupAddress): Promise<HopResponse> {
  return new Promise((resolve, reject) => {
    const req = https.request(
      url,
      {
        method: "GET",
        timeout: HOP_TIMEOUT_MS,
        headers: {
          "User-Agent":
            "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 Chrome/120.0.0.0 Safari/537.36",
        },
        lookup: (_hostname, opts, cb) => {
          if (opts && (opts as { all?: boolean }).all) {
            (cb as unknown as (err: null, addrs: LookupAddress[]) => void)(null, [pinned]);
          } else {
            cb(null, pinned.address, pinned.family);
          }
        },
      },
      (res) => {
        const statusCode = res.statusCode ?? 0;
        const location = typeof res.headers.location === "string" ? res.headers.location : undefined;

        let bytes = 0;
        res.on("data", (chunk: Buffer) => {
          bytes += chunk.length;
          if (bytes > MAX_BODY_BYTES) {
            req.destroy(new ResolverError("Response body exceeded size limit"));
          }
        });
        res.on("end", () => {
          resolve(location !== undefined ? { statusCode, location } : { statusCode });
        });
        res.on("error", (err) => reject(err));

        if (statusCode >= 300 && statusCode < 400) {
          res.destroy();
          resolve(location !== undefined ? { statusCode, location } : { statusCode });
        }
      },
    );

    req.on("timeout", () => {
      req.destroy(new ResolverError("Request timed out"));
    });
    req.on("error", (err) => {
      reject(err instanceof ResolverError ? err : new ResolverError(err.message));
    });
    req.end();
  });
}

/** Resolve a Google Maps short link safely with per-hop validation, IP pinning, and caps. */
export async function resolveMapsUrl(rawUrl: string, deps: ResolverDeps = {}): Promise<string> {
  const lookup = deps.lookup ?? defaultLookup;
  const requestHop = deps.requestHop ?? defaultRequestHop;

  let current = validateMapsUrl(rawUrl);

  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    const isShortener =
      SHORTENER_HOSTS.has(current.hostname.toLowerCase()) || current.pathname === "/share.google";
    if (!isShortener) {
      return current.toString();
    }
    if (hop === MAX_REDIRECTS) {
      throw new ResolverError("Too many redirects");
    }

    const addresses = await lookup(current.hostname);
    if (addresses.length === 0) {
      throw new ResolverError("DNS lookup returned no addresses");
    }
    for (const addr of addresses) {
      if (isPrivateOrReservedIp(addr.address)) {
        throw new ResolverError("Blocked private or reserved IP address");
      }
    }

    const pinned = addresses[0];
    if (!pinned) {
      throw new ResolverError("No valid IP address found");
    }

    const res = await requestHop(current, pinned);
    if (res.statusCode >= 300 && res.statusCode < 400 && res.location) {
      const nextUrl = new URL(res.location, current).toString();
      current = validateMapsUrl(nextUrl);
      continue;
    }

    throw new ResolverError("Short link did not redirect to a Google Maps URL");
  }

  throw new ResolverError("Too many redirects");
}
