import { describe, expect, it } from "vitest";
import { isPrivateOrReservedIp, resolveMapsUrl, ResolverError, validateMapsUrl } from "../src/server/resolver.js";

const PUBLIC_IP = [{ address: "142.250.199.46", family: 4 }];

describe("isPrivateOrReservedIp", () => {
  it("blocks private, loopback, and link-local IPs", () => {
    expect(isPrivateOrReservedIp("127.0.0.1")).toBe(true);
    expect(isPrivateOrReservedIp("10.0.0.1")).toBe(true);
    expect(isPrivateOrReservedIp("172.16.0.1")).toBe(true);
    expect(isPrivateOrReservedIp("192.168.1.1")).toBe(true);
    expect(isPrivateOrReservedIp("169.254.169.254")).toBe(true);
    expect(isPrivateOrReservedIp("::1")).toBe(true);
    expect(isPrivateOrReservedIp("fe80::1")).toBe(true);
    expect(isPrivateOrReservedIp("::ffff:127.0.0.1")).toBe(true);
  });

  it("allows public IPs", () => {
    expect(isPrivateOrReservedIp("142.250.199.46")).toBe(false);
    expect(isPrivateOrReservedIp("8.8.8.8")).toBe(false);
    expect(isPrivateOrReservedIp("2404:6800:4003:c00::64")).toBe(false);
  });
});

describe("validateMapsUrl", () => {
  it("rejects non-https, non-standard ports, credentials, and non-allowlisted hosts", () => {
    expect(() => validateMapsUrl("http://maps.app.goo.gl/abc")).toThrow(ResolverError);
    expect(() => validateMapsUrl("https://maps.app.goo.gl:8443/abc")).toThrow(ResolverError);
    expect(() => validateMapsUrl("https://user:pass@maps.app.goo.gl/abc")).toThrow(ResolverError);
    expect(() => validateMapsUrl("https://evilgoogle.com/maps")).toThrow(ResolverError);
    expect(() => validateMapsUrl("https://google.com.evil.tld/maps")).toThrow(ResolverError);
    expect(() => validateMapsUrl("https://www.google.com/url?q=http://169.254.169.254/")).toThrow(
      ResolverError,
    );
  });
});

describe("resolveMapsUrl", () => {
  it("returns long Google Maps URLs directly without fetching", async () => {
    const longUrl = "https://www.google.com/maps/place/Main+Place+Mall/@3.0,101.5,13z";
    const resolved = await resolveMapsUrl(longUrl, {
      lookup: async () => {
        throw new Error("should not lookup");
      },
    });
    expect(resolved).toBe(longUrl);
  });

  it("follows short link redirects to allowlisted Google Maps URL", async () => {
    const target = "https://www.google.com/maps/place/Main+Place+Mall/@3.0,101.5,13z";
    const resolved = await resolveMapsUrl("https://maps.app.goo.gl/51cQwRK2iLuKLH4Z8", {
      lookup: async () => PUBLIC_IP,
      requestHop: async () => ({ statusCode: 302, location: target }),
    });
    expect(resolved).toBe(target);
  });

  it("blocks redirect to private IP or non-allowlisted host", async () => {
    await expect(
      resolveMapsUrl("https://maps.app.goo.gl/abc", {
        lookup: async () => [{ address: "169.254.169.254", family: 4 }],
        requestHop: async () => ({ statusCode: 302, location: "https://www.google.com/maps" }),
      }),
    ).rejects.toThrow("Blocked private or reserved IP");

    await expect(
      resolveMapsUrl("https://maps.app.goo.gl/abc", {
        lookup: async () => PUBLIC_IP,
        requestHop: async () => ({ statusCode: 302, location: "https://evil.com/steal" }),
      }),
    ).rejects.toThrow("Host not allowed");
  });

  it("enforces redirect cap", async () => {
    await expect(
      resolveMapsUrl("https://maps.app.goo.gl/loop", {
        lookup: async () => PUBLIC_IP,
        requestHop: async () => ({ statusCode: 302, location: "https://maps.app.goo.gl/loop" }),
      }),
    ).rejects.toThrow("Too many redirects");
  });
});
