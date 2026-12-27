import { describe, expect, it } from "vitest";
import {
  buildExportPlan,
  buildExportPrompt,
  buildMergedReplaceOp,
  computePlanDiff,
  parseImportedPlan,
} from "../src/client/plan-transfer.js";
import type { Stop, Trip } from "../src/shared/types.js";

function makeStop(id: string, overrides: Partial<Stop> = {}): Stop {
  return {
    id,
    name: `Stop ${id}`,
    description: "",
    note: "",
    lat: 35.6895,
    lng: 139.6917,
    approximate: false,
    day: 1,
    ...overrides,
  };
}

function makeTrip(overrides: Partial<Trip> = {}): Trip {
  return {
    id: "trip-tokyo",
    seq: 10,
    title: "Tokyo Trip",
    startDate: "2026-04-01",
    dayCount: 2,
    dayTitles: { 1: "Asakusa", 2: "Shibuya" },
    dayNotes: { 1: "Wear walking shoes" },
    stops: [
      makeStop("s1", {
        name: "Senso-ji",
        tag: "sight",
        day: 1,
        lat: 35.714765,
        lng: 139.796655,
        sourceUrl: "https://maps.app.goo.gl/abc",
        previewImage: "https://example.com/sensoji.jpg",
      }),
      makeStop("s2", { name: "Ichiran", tag: "food", day: 1, time: "12:30", note: "Low spice" }),
      makeStop("s3", { name: "Shibuya Sky", tag: "sight", day: 2 }),
      makeStop("s4", { name: "Ueno Zoo", tag: "sight", day: 0 }),
      makeStop("wb1", { name: "Saved Reel", day: 1, whiteboard: true, lat: null, lng: null }),
    ],
    ...overrides,
  };
}

describe("plan-transfer", () => {
  it("exports compact trip JSON excluding whiteboard items and rounds coords", () => {
    const trip = makeTrip();
    const exported = buildExportPlan(trip);

    expect(exported.format).toBe("triplan-v1");
    expect(exported.baseSeq).toBe(10);
    expect(exported.title).toBe("Tokyo Trip");
    expect(exported.days).toHaveLength(2);
    expect(exported.days?.[0]?.stops.map((s) => s.id)).toEqual(["s1", "s2"]);
    expect(exported.days?.[0]?.stops[0]?.coords).toEqual([35.7148, 139.7967]);
    expect(exported.ideas?.map((s) => s.id)).toEqual(["s4"]);

    const prompt = buildExportPrompt(trip);
    expect(prompt).toContain("```json");
    expect(prompt).toContain('"Senso-ji"');
    expect(prompt).toContain('"backup": true');
    expect(prompt).toContain("unassigned spots not yet on a day");
    expect(prompt).not.toContain("Saved Reel");
  });

  it("includes saved links with linkUrl as read-only context", () => {
    const trip = makeTrip({
      stops: [
        ...makeTrip().stops,
        makeStop("lnk1", {
          name: "Kyoto Ramen Reel",
          day: 2,
          whiteboard: true,
          lat: null,
          lng: null,
          linkUrl: "https://instagram.com/reel/abc",
        }),
        makeStop("lnk2", {
          name: "General Vlog",
          day: -1,
          whiteboard: true,
          lat: null,
          lng: null,
          linkUrl: "https://youtube.com/watch?v=xyz",
        }),
      ],
    });
    const exported = buildExportPlan(trip);
    expect(exported.links).toEqual([
      { title: "Kyoto Ramen Reel", url: "https://instagram.com/reel/abc", day: 2 },
      { title: "General Vlog", url: "https://youtube.com/watch?v=xyz", day: 0 },
    ]);
    const prompt = buildExportPrompt(trip);
    expect(prompt).toContain('"coords" and "links" are read-only context');
  });

  it("adapts export prompt for a blank trip", () => {
    const blank: Trip = { id: "blank", seq: 0, dayCount: 1, stops: [] };
    const prompt = buildExportPrompt(blank);
    expect(prompt).toContain("planning a trip");
    expect(prompt).toContain('"format": "triplan-v1"');
    expect(prompt).toContain('"backup": true');
    expect(prompt).toContain('"Unassigned Idea"');
  });

  it("parses JSON wrapped in prose and chooses the final fenced block", () => {
    const reply = [
      "Here was an earlier thought:",
      "```json",
      '{"title": "Old Draft", "days": []}',
      "```",
      "And here is your final updated plan:",
      "```json",
      '{"format":"triplan-v1","baseSeq":10,"days":[{"day":1,"stops":[{"id":"s1","name":"Senso-ji","tag":"Food"}]}]}',
      "```",
      "Let me know if you want more changes!",
    ].join("\n");

    const parsed = parseImportedPlan(reply);
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.plan.days?.[0]?.stops[0]?.tag).toBe("food");
    expect(parsed.plan.baseSeq).toBe(10);
  });

  it("returns detailed errors pinpointing syntax and structural problems", () => {
    const noJson = parseImportedPlan("just some plain chat text");
    expect(noJson.ok).toBe(false);
    if (!noJson.ok) expect(noJson.error).toMatch(/No JSON block found/i);

    const truncated = parseImportedPlan('```json\n{\n  "title": "Tokyo"');
    expect(truncated.ok).toBe(false);
    if (!truncated.ok) expect(truncated.error).toMatch(/cut off/i);

    const syntaxErr = parseImportedPlan('```json\n{\n  "title": "Tokyo"\n  "days": []\n}\n```');
    expect(syntaxErr.ok).toBe(false);
    if (!syntaxErr.ok) {
      expect(syntaxErr.error).toMatch(/JSON syntax error at line \d+, col \d+/i);
      expect(syntaxErr.error).toContain("near");
    }

    const unrelated = parseImportedPlan('{"hello": "world"}');
    expect(unrelated.ok).toBe(false);
    if (!unrelated.ok) expect(unrelated.error).toContain("found: hello");

    const badDate = parseImportedPlan('{"startDate": "05/01/2026"}');
    expect(badDate.ok).toBe(false);
    if (!badDate.ok) expect(badDate.error).toContain('Invalid "startDate" ("05/01/2026")');

    const badDay = parseImportedPlan('{"days": [{"day": 0, "stops": []}]}');
    expect(badDay.ok).toBe(false);
    if (!badDay.ok) expect(badDay.error).toContain("Invalid days[1].day (0)");

    const badStop = parseImportedPlan(
      '{"days": [{"day": 2, "stops": [{"name": "Ok"}, {"tag": "food"}]}]}',
    );
    expect(badStop.ok).toBe(false);
    if (!badStop.ok) expect(badStop.error).toContain("Invalid Day 2, stop #2");
  });

  it("supports smart partial merge: editing only Day 1 leaves Day 2 and Ideas untouched", () => {
    const trip = makeTrip();
    const parsed = parseImportedPlan(
      JSON.stringify({
        baseSeq: 10,
        days: [
          {
            day: 1,
            title: "Historic Asakusa",
            stops: [
              { id: "s2", name: "Ichiran", tag: "food", time: "12:30", note: "Low spice" },
              { id: "s1", name: "Senso-ji", tag: "sight" },
              { name: "Asakusa Gyukatsu", tag: "food", query: "Asakusa Gyukatsu, Tokyo" },
            ],
          },
        ],
      }),
    );
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;

    const diff = computePlanDiff(trip, parsed.plan);
    expect(diff.stale).toBe(false);
    expect(diff.counts.add).toBe(1);
    expect(diff.counts.reorder).toBe(1);
    expect(diff.counts.remove).toBe(0);

    const allSelected = new Set(diff.items.map((i) => i.key));
    const pins = new Map([["add:1:2", { lat: 35.711, lng: 139.796, approximate: false }]]);
    const { op, unpinnedNewCount } = buildMergedReplaceOp(trip, parsed.plan, diff, allSelected, pins);

    expect(unpinnedNewCount).toBe(0);
    // Day 1 reordered + new stop added; existing Senso-ji kept its verified sourceUrl & previewImage
    const day1 = op.stops.filter((s) => s.day === 1 && !s.whiteboard);
    expect(day1.map((s) => s.name)).toEqual(["Ichiran", "Senso-ji", "Asakusa Gyukatsu"]);
    expect(day1[1]?.sourceUrl).toBe("https://maps.app.goo.gl/abc");
    expect(day1[1]?.previewImage).toBe("https://example.com/sensoji.jpg");
    expect(day1[2]?.lat).toBe(35.711);

    // Day 2, Ideas, and Whiteboard remained untouched
    expect(op.stops.find((s) => s.id === "s3")?.day).toBe(2);
    expect(op.stops.find((s) => s.id === "s4")?.day).toBe(0);
    expect(op.stops.find((s) => s.id === "wb1")?.whiteboard).toBe(true);
    expect(op.dayTitles).toEqual({ 1: "Historic Asakusa", 2: "Shibuya" });
  });

  it("handles cross-day moves, stale detection, and cherry-picking unchecked removals/moves", () => {
    const trip = makeTrip();
    const parsed = parseImportedPlan(
      JSON.stringify({
        baseSeq: 8, // older than trip.seq (10)
        days: [
          {
            day: 1,
            stops: [{ id: "s1", name: "Senso-ji", tag: "sight" }], // s2 omitted -> removal
          },
          {
            day: 2,
            stops: [
              { id: "s3", name: "Shibuya Sky", tag: "sight" },
              { id: "s4", name: "Ueno Zoo", tag: "sight" }, // moved from Ideas -> Day 2
            ],
          },
        ],
      }),
    );
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;

    const diff = computePlanDiff(trip, parsed.plan);
    expect(diff.stale).toBe(true);
    expect(diff.items.some((i) => i.key === "remove:s2" && i.kind === "remove")).toBe(true);
    expect(diff.items.some((i) => i.key === "move:s4" && i.kind === "move")).toBe(true);

    // Uncheck removing s2, keep moving s4
    const selected = new Set(diff.items.filter((i) => i.key !== "remove:s2").map((i) => i.key));
    const { op } = buildMergedReplaceOp(trip, parsed.plan, diff, selected, new Map());

    expect(op.stops.find((s) => s.id === "s2")?.day).toBe(1);
    expect(op.stops.find((s) => s.id === "s4")?.day).toBe(2);
    // s4 must not be duplicated in Ideas
    expect(op.stops.filter((s) => s.id === "s4")).toHaveLength(1);
  });

  it("counts unpinned new stops when geocoding fails", () => {
    const trip: Trip = { id: "trip-osaka", seq: 1, dayCount: 1, dayTitles: {}, dayNotes: {}, stops: [] };
    const parsed = parseImportedPlan(
      JSON.stringify({
        title: "Osaka",
        days: [{ day: 1, stops: [{ name: "Unknown Cafe", query: "Unknown Cafe Osaka" }] }],
      }),
    );
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;

    const diff = computePlanDiff(trip, parsed.plan);
    const selected = new Set(diff.items.map((i) => i.key));
    const { op, unpinnedNewCount } = buildMergedReplaceOp(trip, parsed.plan, diff, selected, new Map());

    expect(unpinnedNewCount).toBe(1);
    expect(op.title).toBe("Osaka");
    expect(op.stops[0]?.lat).toBeNull();
    expect(op.stops[0]?.lng).toBeNull();
  });

  it("exports backup: true while preserving category, normalizes legacy tag: backup, and diffs status flips", () => {
    const trip = makeTrip({
      stops: [
        makeStop("f1", { name: "Ramen Alt", tag: "food", backup: true, day: 1 }),
        makeStop("l1", { name: "Legacy Spot", tag: "backup", day: 1 }),
        makeStop("p1", { name: "Main Shrine", tag: "sight", day: 1 }),
      ],
    });

    const exported = buildExportPlan(trip);
    const day1Export = exported.days?.[0]?.stops ?? [];
    expect(day1Export[0]).toMatchObject({ id: "f1", tag: "food", backup: true });
    expect(day1Export[1]).toMatchObject({ id: "l1", backup: true });
    expect(day1Export[1]?.tag).toBeUndefined();

    const parsed = parseImportedPlan(
      JSON.stringify({
        days: [
          {
            day: 1,
            stops: [
              { id: "f1", name: "Ramen Alt", tag: "food" }, // promoted to planned
              { id: "l1", name: "Legacy Spot", tag: "backup" }, // legacy tag stays backup
              { id: "p1", name: "Main Shrine", tag: "sight", backup: true }, // marked as backup
            ],
          },
        ],
      }),
    );
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;

    expect(parsed.plan.days?.[0]?.stops[1]?.backup).toBe(true);
    expect(parsed.plan.days?.[0]?.stops[1]?.tag).toBeUndefined();

    const diff = computePlanDiff(trip, parsed.plan);
    expect(diff.items.find((i) => i.key === "update:f1")?.detail).toContain("Promoted to planned");
    expect(diff.items.find((i) => i.key === "update:p1")?.detail).toContain("Marked as backup");
    expect(diff.items.find((i) => i.key === "update:l1")).toBeUndefined();

    const selected = new Set(diff.items.map((i) => i.key));
    const { op } = buildMergedReplaceOp(trip, parsed.plan, diff, selected, new Map());
    expect(op.stops.find((s) => s.id === "f1")).toMatchObject({ tag: "food", backup: false });
    expect(op.stops.find((s) => s.id === "p1")).toMatchObject({ tag: "sight", backup: true });
  });
});
