import dns from "node:dns/promises";
import http from "node:http";
import https from "node:https";
import { isPrivateOrReservedIp, type LookupAddress } from "./resolver.js";

export interface LinkPreview {
  url: string;
  title: string;
  description?: string;
  image?: string;
  siteName?: string;
}

const MAX_REDIRECTS = 5;
const TIMEOUT_MS = 5000;
const MAX_BODY_BYTES = 256 * 1024;
const CACHE_LIMIT = 500;

const previewCache = new Map<string, LinkPreview>();

function decodeHtmlEntities(text: string): string {
  return text
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n)))
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCharCode(parseInt(h, 16)))
    .trim();
}

function extractMeta(html: string, keys: string[]): string | undefined {
  for (const key of keys) {
    const escaped = key.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const re1 = new RegExp(
      `<meta[^>]+(?:property|name)=["']${escaped}["'][^>]+content=["']([^"']+)["']`,
      "i",
    );
    const m1 = html.match(re1);
    if (m1?.[1]) return decodeHtmlEntities(m1[1]);

    const re2 = new RegExp(
      `<meta[^>]+content=["']([^"']+)["'][^>]+(?:property|name)=["']${escaped}["']`,
      "i",
    );
    const m2 = html.match(re2);
    if (m2?.[1]) return decodeHtmlEntities(m2[1]);
  }
  return undefined;
}

function extractTitleTag(html: string): string | undefined {
  const m = html.match(/<title[^>]*>([^<]+)<\/title>/i);
  return m?.[1] ? decodeHtmlEntities(m[1]) : undefined;
}

async function resolvePublicAddress(hostname: string): Promise<LookupAddress> {
  const addresses = await dns.lookup(hostname, { all: true });
  if (addresses.length === 0) throw new Error("DNS resolution returned no addresses");
  for (const entry of addresses) {
    if (isPrivateOrReservedIp(entry.address)) {
      throw new Error("Blocked private or reserved IP");
    }
  }
  return addresses[0] as LookupAddress;
}

async function safeHttpGet(
  url: URL,
  pinned: LookupAddress,
): Promise<{ statusCode: number; location?: string; body: string }> {
  return new Promise((resolve, reject) => {
    const requester = url.protocol === "http:" ? http : https;
    const req = requester.request(
      {
        hostname: url.hostname,
        port: url.port ? Number(url.port) : url.protocol === "http:" ? 80 : 443,
        path: `${url.pathname}${url.search}`,
        method: "GET",
        headers: {
          "User-Agent": "WhatsApp/2.23.20.0",
          Accept: "text/html,application/json;q=0.9,*/*;q=0.8",
          Host: url.host,
        },
        lookup: (_host, opts, cb) => {
          if (opts && typeof opts === "object" && "all" in opts && opts.all) {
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
        let settled = false;
        const chunks: Buffer[] = [];
        const finish = () => {
          if (settled) return;
          settled = true;
          resolve({
            statusCode,
            ...(location ? { location } : {}),
            body: Buffer.concat(chunks).toString("utf8"),
          });
        };
        res.on("data", (chunk: Buffer) => {
          bytes += chunk.length;
          if (bytes <= MAX_BODY_BYTES) {
            chunks.push(chunk);
          } else {
            finish();
            req.destroy();
          }
        });
        res.on("end", finish);
        res.on("close", finish);
        res.on("error", (err) => {
          if (!settled) {
            settled = true;
            reject(err);
          }
        });
      },
    );
    req.setTimeout(TIMEOUT_MS, () => req.destroy(new Error("Request timed out")));
    req.on("error", reject);
    req.end();
  });
}

async function fetchSafeWithRedirects(startUrl: string): Promise<{ finalUrl: string; body: string }> {
  let current = new URL(startUrl);
  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    if (current.protocol !== "https:" && current.protocol !== "http:") {
      throw new Error("Only HTTP(S) URLs are allowed");
    }
    const pinned = await resolvePublicAddress(current.hostname);
    const res = await safeHttpGet(current, pinned);
    if (res.statusCode >= 300 && res.statusCode < 400 && res.location) {
      current = new URL(res.location, current);
      continue;
    }
    return { finalUrl: current.toString(), body: res.body };
  }
  throw new Error("Too many redirects");
}

async function tryOembed(endpoint: string, targetUrl: string): Promise<Partial<LinkPreview> | null> {
  try {
    const res = await fetch(`${endpoint}?url=${encodeURIComponent(targetUrl)}&format=json`, {
      signal: AbortSignal.timeout(4000),
      headers: { Accept: "application/json" },
    });
    if (!res.ok) return null;
    const data = (await res.json()) as {
      title?: string;
      author_name?: string;
      thumbnail_url?: string;
      provider_name?: string;
    };
    if (!data.title && !data.thumbnail_url) return null;
    return {
      ...(data.title ? { title: data.title } : {}),
      ...(data.author_name ? { description: `by ${data.author_name}` } : {}),
      ...(data.thumbnail_url && data.thumbnail_url.startsWith("https://")
        ? { image: data.thumbnail_url }
        : {}),
      ...(data.provider_name ? { siteName: data.provider_name } : {}),
    };
  } catch {
    return null;
  }
}

/** Fetch title, thumbnail, and description for an HTTPS link (oEmbed for TikTok/YouTube, OG tags otherwise). */
export async function fetchLinkPreview(rawUrl: string): Promise<LinkPreview> {
  const parsed = new URL(rawUrl);
  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
    throw new Error("Only HTTP(S) URLs are supported");
  }

  const cached = previewCache.get(rawUrl);
  if (cached) return cached;

  const host = parsed.hostname.toLowerCase();
  let finalUrl = rawUrl;
  let html = "";

  try {
    const fetched = await fetchSafeWithRedirects(rawUrl);
    finalUrl = fetched.finalUrl;
    html = fetched.body;
  } catch {
    // Still try oEmbed if direct HTML fetch failed/blocked
  }

  const finalHost = new URL(finalUrl).hostname.toLowerCase();
  let preview: LinkPreview = {
    url: finalUrl,
    title: finalHost.replace(/^www\./, ""),
    siteName: finalHost.replace(/^www\./, ""),
  };

  if (host.includes("tiktok.com") || finalHost.includes("tiktok.com")) {
    const oembed = await tryOembed("https://www.tiktok.com/oembed", finalUrl);
    if (oembed) {
      preview = { ...preview, ...oembed };
    }
  } else if (
    host === "youtu.be" ||
    host.endsWith("youtube.com") ||
    finalHost === "youtu.be" ||
    finalHost.endsWith("youtube.com")
  ) {
    const oembed = await tryOembed("https://www.youtube.com/oembed", finalUrl);
    if (oembed) {
      preview = { ...preview, ...oembed };
    }
  }

  if (html) {
    const ogTitle = extractMeta(html, ["og:title", "twitter:title"]) ?? extractTitleTag(html);
    const ogImage = extractMeta(html, ["og:image", "twitter:image"]);
    const ogDesc = extractMeta(html, ["og:description", "description", "twitter:description"]);
    const ogSite = extractMeta(html, ["og:site_name"]);
    if (ogTitle && preview.title === finalHost.replace(/^www\./, "")) {
      preview.title = ogTitle.slice(0, 200);
    }
    if (!preview.image && ogImage) {
      try {
        const resolvedImg = new URL(ogImage, finalUrl);
        if (resolvedImg.protocol === "https:") preview.image = resolvedImg.toString();
      } catch {
        // Ignore invalid image URL
      }
    }
    if (!preview.description && ogDesc) preview.description = ogDesc.slice(0, 300);
    if (!preview.siteName && ogSite) preview.siteName = ogSite.slice(0, 60);
  }

  if (previewCache.size >= CACHE_LIMIT) previewCache.clear();
  previewCache.set(rawUrl, preview);
  return preview;
}
