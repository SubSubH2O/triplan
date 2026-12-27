import {
  CATEGORY_TAGS,
  isBackupStop,
  STOP_TAGS,
  type CategoryTag,
  type Operation,
  type Stop,
  type StopTag,
  type Trip,
} from "../shared/types.js";

const VALID_TAGS = new Set<string>(STOP_TAGS);
const VALID_CATEGORY_TAGS = new Set<string>(CATEGORY_TAGS);
const MAX_STOPS = 200;
const MAX_NAME_LEN = 300;
const MAX_NOTE_LEN = 10000;
const MAX_TIME_LEN = 20;

export interface PlanStopPayload {
  id?: string;
  name: string;
  tag?: CategoryTag;
  backup?: boolean;
  time?: string;
  note?: string;
  coords?: [number, number];
  query?: string;
  repin?: boolean;
}

export interface PlanDayPayload {
  day: number;
  title?: string;
  note?: string;
  stops: PlanStopPayload[];
}

export interface PlanLinkPayload {
  title: string;
  url: string;
  day: number;
}

export interface PlanPayload {
  format: "triplan-v1";
  baseSeq?: number;
  title?: string;
  startDate?: string;
  days?: PlanDayPayload[];
  ideas?: PlanStopPayload[];
  links?: PlanLinkPayload[];
}

export type PlanChangeKind = "add" | "update" | "move" | "reorder" | "remove";

export interface PlanChangeItem {
  key: string;
  groupKey: string;
  groupLabel: string;
  kind: PlanChangeKind;
  title: string;
  detail: string;
  /** Non-null when applying this change should geocode a place. */
  geocodeQuery?: string;
  /** Internal link to the incoming stop or existing stop ID. */
  stopRef?: {
    targetDay: number;
    incomingIdx?: number;
    existingId?: string;
  };
}

export interface PlanDiffGroup {
  key: string;
  label: string;
  items: PlanChangeItem[];
}

export interface PlanDiff {
  stale: boolean;
  groups: PlanDiffGroup[];
  items: PlanChangeItem[];
  counts: {
    add: number;
    update: number;
    move: number;
    reorder: number;
    remove: number;
  };
  includedDays: Set<number>;
  hasIdeas: boolean;
}

export type ParsePlanResult =
  | { ok: true; plan: PlanPayload }
  | { ok: false; error: string };

export interface GeocodedPin {
  lat: number;
  lng: number;
  approximate: boolean;
}

function isWhiteboardStop(s: Stop): boolean {
  if (s.whiteboard !== undefined) return s.whiteboard;
  return (s.day ?? 1) === -1 || (Boolean(s.linkUrl) && s.lat === null);
}

function roundCoord(n: number): number {
  return Math.round(n * 10000) / 10000;
}

function normalizeTag(raw: unknown): StopTag | undefined {
  if (typeof raw !== "string") return undefined;
  const lowered = raw.trim().toLowerCase();
  if (VALID_TAGS.has(lowered)) return lowered as StopTag;
  return undefined;
}

function dayLabel(day: number): string {
  return day === 0 ? "Ideas" : `Day ${day}`;
}

function normalizeCategoryTag(raw: unknown): CategoryTag | undefined {
  if (typeof raw !== "string") return undefined;
  const lowered = raw.trim().toLowerCase();
  if (VALID_CATEGORY_TAGS.has(lowered)) return lowered as CategoryTag;
  return undefined;
}

function formatStopForExport(stop: Stop): PlanStopPayload {
  const out: PlanStopPayload = {
    id: stop.id,
    name: stop.name,
  };
  const tag = normalizeCategoryTag(stop.tag);
  if (tag) out.tag = tag;
  if (isBackupStop(stop)) out.backup = true;
  if (stop.time?.trim()) out.time = stop.time.trim();
  if (stop.note.trim()) out.note = stop.note.trim();
  if (stop.lat !== null && stop.lng !== null) {
    out.coords = [roundCoord(stop.lat), roundCoord(stop.lng)];
  }
  return out;
}

/** Build the compact, round-trippable Triplan JSON snapshot from current trip state. */
export function buildExportPlan(trip: Trip): PlanPayload {
  const dayCount = Math.max(1, trip.dayCount ?? 1);
  const nonWhiteboard = trip.stops.filter((s) => !isWhiteboardStop(s));

  const byDay = new Map<number, Stop[]>();
  const ideas: Stop[] = [];
  for (const s of nonWhiteboard) {
    const d = s.day ?? 1;
    if (d === 0) {
      ideas.push(s);
    } else if (d >= 1) {
      const list = byDay.get(d) ?? [];
      list.push(s);
      byDay.set(d, list);
    }
  }

  let maxDay = dayCount;
  for (const d of byDay.keys()) maxDay = Math.max(maxDay, d);
  for (const k of Object.keys(trip.dayTitles ?? {})) maxDay = Math.max(maxDay, Number(k));
  for (const k of Object.keys(trip.dayNotes ?? {})) maxDay = Math.max(maxDay, Number(k));

  const days: PlanDayPayload[] = [];
  for (let d = 1; d <= maxDay; d++) {
    const dayObj: PlanDayPayload = {
      day: d,
      stops: (byDay.get(d) ?? []).map(formatStopForExport),
    };
    const title = trip.dayTitles?.[d]?.trim();
    const note = trip.dayNotes?.[d]?.trim();
    if (title) dayObj.title = title;
    if (note) dayObj.note = note;
    days.push(dayObj);
  }

  const links: PlanLinkPayload[] = [];
  for (const s of trip.stops) {
    if (!isWhiteboardStop(s) || !s.linkUrl) continue;
    const d = (s.day ?? 0) <= 0 ? 0 : (s.day ?? 0);
    links.push({ title: s.name, url: s.linkUrl, day: d });
  }

  const plan: PlanPayload = {
    format: "triplan-v1",
    baseSeq: trip.seq,
    ...(trip.title?.trim() ? { title: trip.title.trim() } : {}),
    ...(trip.startDate?.trim() ? { startDate: trip.startDate.trim() } : {}),
    days,
    ideas: ideas.map(formatStopForExport),
    ...(links.length > 0 ? { links } : {}),
  };

  return plan;
}

/** Build the ready-to-paste export text (instructions + compact trip JSON). */
export function buildExportPrompt(trip: Trip): string {
  const nonWhiteboard = trip.stops.filter((s) => !isWhiteboardStop(s));
  const hasTitlesOrNotes =
    Boolean(trip.title?.trim()) ||
    Object.values(trip.dayTitles ?? {}).some((v) => v.trim() !== "") ||
    Object.values(trip.dayNotes ?? {}).some((v) => v.trim() !== "");

  const isBlank = nonWhiteboard.length === 0 && !hasTitlesOrNotes;

  if (isBlank) {
    const template: PlanPayload = {
      format: "triplan-v1",
      baseSeq: trip.seq,
      title: "Trip Title",
      startDate: "2026-05-01",
      days: [
        {
          day: 1,
          title: "Neighborhood or theme",
          note: "Optional day note",
          stops: [
            { name: "Place Name", tag: "sight", query: "Place Name, City" },
            { name: "Restaurant Name", tag: "food", time: "12:30", query: "Restaurant Name, City", note: "Optional note" },
            { name: "Optional Cafe", tag: "food", backup: true, query: "Optional Cafe, City" },
          ],
        },
      ],
      ideas: [{ name: "Unassigned Idea", tag: "sight", query: "Unassigned Idea, City" }],
    };

    return [
      "I'm planning a trip in Triplan. When I share my destination and preferences below, reply with a JSON code block in this exact format so I can import it directly:",
      '- Valid "tag" values: "food" (right Food & Dining side), "sight", "shop", "transit", "hotel" (left Places side).',
      '- Add "backup": true on optional/candidate stops inside a day (highlighted in gold, keeps its category, and skipped from the route).',
      '- Only include "time" (24h "HH:MM") when a specific time is planned.',
      '- Include a specific "query" (e.g. "Senso-ji Temple, Tokyo") on every stop so Triplan can pin it on the map automatically.',
      '- Put unassigned spots not yet on a day in "ideas".',
      "",
      "```json",
      JSON.stringify(template, null, 2),
      "```",
    ].join("\n");
  }

  const plan = buildExportPlan(trip);
  const readOnlyNote =
    plan.links && plan.links.length > 0
      ? '- "coords" and "links" are read-only context (saved links stay intact on import; "coords" helps optimize geography and spot misplaced pins).'
      : '- "coords" is read-only context so you can optimize route geography and spot misplaced pins.';

  return [
    "Here is my Triplan itinerary. Please evaluate it and wait for my instructions (or share a brief review if I haven't asked for specific changes yet).",
    "",
    "When I ask for changes, reply with a JSON code block in this exact same format so I can merge it back into Triplan:",
    '- Keep each existing stop\'s "id" when keeping, editing, or moving it (preserves its pin, links, and photos).',
    '- Valid "tag" values: "food" (right Food & Dining side), "sight", "shop", "transit", "hotel" (left Places side).',
    '- Add "backup": true on optional/candidate stops inside a day (highlighted in gold, keeps its category, and skipped from the route).',
    '- Only include "time" (24h "HH:MM") when a specific time is planned.',
    readOnlyNote,
    '- For any new stop—or to re-pin an existing stop (add "repin": true)—include a specific "query" (e.g. "Ichiran Shibuya, Tokyo") so Triplan pins it automatically.',
    '- You may return the whole trip or only the days/sections you changed ("ideas" holds unassigned spots not yet on a day).',
    "",
    "```json",
    JSON.stringify(plan, null, 2),
    "```",
  ].join("\n");
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function extractJsonCandidates(rawText: string): string[] {
  const candidates: string[] = [];
  const fenceRe = /```(?:json)?\s*([\s\S]*?)```/gi;
  let match: RegExpExecArray | null;
  while ((match = fenceRe.exec(rawText)) !== null) {
    const inner = match[1]?.trim();
    if (inner) candidates.push(inner);
  }
  // Prefer the last fenced block first (LLMs often show an example first and final output last)
  candidates.reverse();

  const trimmed = rawText.trim();
  if (trimmed.startsWith("{")) {
    candidates.push(trimmed);
  } else {
    const firstBrace = rawText.indexOf("{");
    const lastBrace = rawText.lastIndexOf("}");
    if (firstBrace !== -1 && lastBrace > firstBrace) {
      candidates.push(rawText.slice(firstBrace, lastBrace + 1));
    } else if (candidates.length === 0) {
      const openFence = /```(?:json)?\s*([\s\S]+)$/i.exec(rawText);
      const openInner = openFence?.[1]?.trim();
      if (openInner?.startsWith("{")) {
        candidates.push(openInner);
      } else if (firstBrace !== -1) {
        candidates.push(rawText.slice(firstBrace).trim());
      }
    }
  }
  return candidates;
}

function parsePlanStop(raw: unknown): PlanStopPayload | null {
  if (!isRecord(raw)) return null;
  if (typeof raw.name !== "string") return null;
  const name = raw.name.trim().slice(0, MAX_NAME_LEN);
  if (!name) return null;

  const stop: PlanStopPayload = { name };
  if (typeof raw.id === "string" && raw.id.trim().length > 0 && raw.id.trim().length <= 64) {
    stop.id = raw.id.trim();
  }
  const tag = normalizeTag(raw.tag);
  if (tag === "backup") {
    stop.backup = true;
  } else if (tag) {
    stop.tag = tag;
  }
  if (raw.backup === true) {
    stop.backup = true;
  }
  if (typeof raw.time === "string") {
    const t = raw.time.trim().slice(0, MAX_TIME_LEN);
    if (t) stop.time = t;
  }
  if (typeof raw.note === "string") {
    const n = raw.note.trim().slice(0, MAX_NOTE_LEN);
    if (n) stop.note = n;
  }
  if (typeof raw.query === "string") {
    const q = raw.query.trim().slice(0, MAX_NAME_LEN);
    if (q) stop.query = q;
  }
  if (raw.repin === true) {
    stop.repin = true;
  }
  return stop;
}

function offsetToLineCol(text: string, offset: number): { line: number; col: number } {
  const clamped = Math.max(0, Math.min(offset, text.length));
  const slice = text.slice(0, clamped);
  const lines = slice.split("\n");
  return { line: lines.length, col: (lines[lines.length - 1]?.length ?? 0) + 1 };
}

function lineColToOffset(text: string, line: number, col: number): number {
  const lines = text.split("\n");
  let offset = 0;
  for (let i = 0; i < Math.min(line - 1, lines.length); i++) {
    offset += (lines[i]?.length ?? 0) + 1;
  }
  return Math.max(0, Math.min(offset + Math.max(0, col - 1), text.length));
}

function formatJsonSyntaxError(candidate: string, err: unknown): string {
  const rawMsg = err instanceof Error ? err.message : "";
  const lower = rawMsg.toLowerCase();

  if (lower.includes("unexpected end of json") || lower.includes("end of input") || lower.includes("eof")) {
    const lineCount = candidate.split("\n").length;
    return `JSON syntax error: looks cut off at the end (line ${lineCount}) — make sure you copied the closing '}'.`;
  }

  const lineColMatch = rawMsg.match(/line\s+(\d+)\s+column\s+(\d+)/i);
  const posMatch = rawMsg.match(/position\s+(\d+)/i);

  let line: number | null = null;
  let col: number | null = null;
  let offset: number | null = null;

  if (lineColMatch) {
    line = Number(lineColMatch[1]);
    col = Number(lineColMatch[2]);
    offset = lineColToOffset(candidate, line, col);
  } else if (posMatch) {
    offset = Number(posMatch[1]);
    const lc = offsetToLineCol(candidate, offset);
    line = lc.line;
    col = lc.col;
  }

  const cleanReason = rawMsg.replace(/\s*\(line\s+\d+\s+column\s+\d+\)\s*$/i, "").replace(/\s+at\s+position\s+\d+/i, "").trim();

  if (offset !== null && offset >= candidate.trimEnd().length) {
    const lineCount = candidate.trimEnd().split("\n").length;
    return `JSON syntax error: looks cut off at the end (line ${lineCount}) — make sure you copied the closing '}'.`;
  }

  if (line !== null && col !== null && offset !== null) {
    const start = Math.max(0, offset - 16);
    const end = Math.min(candidate.length, offset + 20);
    const snippet = candidate.slice(start, end).replace(/\s+/g, " ").trim();
    const reasonPart = cleanReason ? `: ${cleanReason}` : "";
    return snippet
      ? `JSON syntax error at line ${line}, col ${col}${reasonPart} near "${snippet}"`
      : `JSON syntax error at line ${line}, col ${col}${reasonPart}`;
  }

  return cleanReason ? `JSON syntax error: ${cleanReason}` : "JSON syntax error: invalid JSON format.";
}

/** Extract and validate a pasted Triplan JSON block (works even when wrapped in chat prose). */
export function parseImportedPlan(rawText: string): ParsePlanResult {
  const trimmed = rawText.trim();
  if (!trimmed) {
    return { ok: false, error: "Paste a plan to review changes." };
  }

  const candidates = extractJsonCandidates(trimmed);
  if (candidates.length === 0) {
    return {
      ok: false,
      error: "No JSON block found — paste the full { ... } block or the reply containing ```json ... ```.",
    };
  }

  let parsedObj: Record<string, unknown> | null = null;
  let firstSyntaxError: string | null = null;

  for (const candidate of candidates) {
    try {
      const val: unknown = JSON.parse(candidate);
      if (isRecord(val)) {
        parsedObj = val;
        break;
      }
    } catch (err) {
      if (firstSyntaxError === null) {
        firstSyntaxError = formatJsonSyntaxError(candidate, err);
      }
    }
  }

  if (!parsedObj) {
    return {
      ok: false,
      error: firstSyntaxError ?? "Couldn't find a valid JSON object in what you pasted.",
    };
  }

  const hasDays = parsedObj.days !== undefined;
  const hasIdeas = parsedObj.ideas !== undefined;
  const hasTitle = parsedObj.title !== undefined;
  const hasStartDate = parsedObj.startDate !== undefined;

  if (!hasDays && !hasIdeas && !hasTitle && !hasStartDate) {
    const keys = Object.keys(parsedObj);
    const found = keys.length > 0 ? ` (found: ${keys.slice(0, 5).join(", ")})` : "";
    return {
      ok: false,
      error: `This JSON doesn't contain any trip "days", "ideas", "title", or "startDate" to import${found}.`,
    };
  }

  const plan: PlanPayload = { format: "triplan-v1" };

  if (typeof parsedObj.baseSeq === "number" && Number.isInteger(parsedObj.baseSeq) && parsedObj.baseSeq >= 0) {
    plan.baseSeq = parsedObj.baseSeq;
  }

  if (hasTitle) {
    if (typeof parsedObj.title !== "string") {
      return { ok: false, error: `Invalid "title": expected text, got ${typeof parsedObj.title}.` };
    }
    plan.title = parsedObj.title.trim().slice(0, MAX_NAME_LEN);
  }

  if (hasStartDate) {
    if (
      typeof parsedObj.startDate !== "string" ||
      (parsedObj.startDate.trim() !== "" && !/^\d{4}-\d{2}-\d{2}$/.test(parsedObj.startDate.trim()))
    ) {
      return {
        ok: false,
        error: `Invalid "startDate" (${JSON.stringify(parsedObj.startDate)}): expected YYYY-MM-DD (e.g. "2026-05-01").`,
      };
    }
    plan.startDate = parsedObj.startDate.trim();
  }

  let totalStops = 0;
  const seenIds = new Set<string>();

  if (hasDays) {
    if (!Array.isArray(parsedObj.days)) {
      return { ok: false, error: 'Invalid "days": expected an array of day objects.' };
    }
    const dayMap = new Map<number, PlanDayPayload>();
    for (let i = 0; i < parsedObj.days.length; i++) {
      const rawDay = parsedObj.days[i];
      if (!isRecord(rawDay)) {
        return {
          ok: false,
          error: `Invalid days[${i + 1}]: expected an object with "day" and "stops".`,
        };
      }
      const dayNum = rawDay.day;
      if (typeof dayNum !== "number" || !Number.isInteger(dayNum) || dayNum < 1 || dayNum > 365) {
        return {
          ok: false,
          error: `Invalid days[${i + 1}].day (${JSON.stringify(dayNum)}): must be a whole number 1–365.`,
        };
      }
      if (!Array.isArray(rawDay.stops)) {
        return {
          ok: false,
          error: `Invalid Day ${dayNum} "stops": expected an array of stops.`,
        };
      }
      const stops: PlanStopPayload[] = [];
      for (let j = 0; j < rawDay.stops.length; j++) {
        const rawStop = rawDay.stops[j];
        const stop = parsePlanStop(rawStop);
        if (!stop) {
          const reason = isRecord(rawStop)
            ? 'missing a non-empty "name" string.'
            : 'expected a stop object with "name".';
          return { ok: false, error: `Invalid Day ${dayNum}, stop #${j + 1}: ${reason}` };
        }
        if (stop.id) {
          if (seenIds.has(stop.id)) {
            delete stop.id;
          } else {
            seenIds.add(stop.id);
          }
        }
        stops.push(stop);
      }
      totalStops += stops.length;
      const dayObj: PlanDayPayload = { day: dayNum, stops };
      if (typeof rawDay.title === "string") dayObj.title = rawDay.title.trim().slice(0, MAX_NAME_LEN);
      if (typeof rawDay.note === "string") dayObj.note = rawDay.note.trim().slice(0, MAX_NOTE_LEN);
      dayMap.set(dayNum, dayObj);
    }
    plan.days = [...dayMap.values()].sort((a, b) => a.day - b.day);
  }

  if (hasIdeas) {
    if (!Array.isArray(parsedObj.ideas)) {
      return { ok: false, error: 'Invalid "ideas": expected an array of stops.' };
    }
    const ideas: PlanStopPayload[] = [];
    for (let j = 0; j < parsedObj.ideas.length; j++) {
      const rawStop = parsedObj.ideas[j];
      const stop = parsePlanStop(rawStop);
      if (!stop) {
        const reason = isRecord(rawStop)
          ? 'missing a non-empty "name" string.'
          : 'expected a stop object with "name".';
        return { ok: false, error: `Invalid Ideas, stop #${j + 1}: ${reason}` };
      }
      if (stop.id) {
        if (seenIds.has(stop.id)) {
          delete stop.id;
        } else {
          seenIds.add(stop.id);
        }
      }
      ideas.push(stop);
    }
    totalStops += ideas.length;
    plan.ideas = ideas;
  }

  if (totalStops > MAX_STOPS) {
    return { ok: false, error: `Plan exceeds the ${MAX_STOPS}-stop limit (found ${totalStops}).` };
  }

  return { ok: true, plan };
}

function describeStopEdits(existing: Stop, incoming: PlanStopPayload): string[] {
  const parts: string[] = [];
  if (incoming.name !== existing.name) {
    parts.push(`Renamed from "${existing.name}"`);
  }
  const prevTag = normalizeCategoryTag(existing.tag) ?? "";
  const nextTag = incoming.tag ?? "";
  if (prevTag !== nextTag) {
    parts.push(`Category: ${prevTag || "none"} → ${nextTag || "none"}`);
  }
  const prevBackup = isBackupStop(existing);
  const nextBackup = Boolean(incoming.backup);
  if (prevBackup !== nextBackup) {
    parts.push(nextBackup ? "Marked as backup" : "Promoted to planned");
  }
  const prevTime = existing.time?.trim() ?? "";
  const nextTime = incoming.time ?? "";
  if (prevTime !== nextTime) {
    parts.push(nextTime ? `Time: ${nextTime}` : "Cleared time");
  }
  const prevNote = existing.note.trim();
  const nextNote = incoming.note ?? "";
  if (prevNote !== nextNote) {
    parts.push(nextNote ? "Updated note" : "Cleared note");
  }
  if (incoming.repin || (incoming.query && existing.lat === null)) {
    parts.push("Re-pin on map");
  }
  return parts;
}

function buildReorderSummary(stops: PlanStopPayload[]): string {
  const names = stops.slice(0, 3).map((s) => s.name);
  const suffix = stops.length > 3 ? ` + ${stops.length - 3} more` : "";
  return `${names.join(" → ")}${suffix}`;
}

/**
 * Compute a GitHub-style, checkable diff between the current trip and an incoming plan.
 * Uses smart partial merge semantics: only days/sections present in `incoming` are modified.
 */
export function computePlanDiff(currentTrip: Trip, incoming: PlanPayload): PlanDiff {
  const nonWhiteboard = currentTrip.stops.filter((s) => !isWhiteboardStop(s));
  const existingById = new Map<string, Stop>();
  const existingByDay = new Map<number, Stop[]>();

  for (const s of nonWhiteboard) {
    existingById.set(s.id, s);
    const d = s.day ?? 1;
    const list = existingByDay.get(d) ?? [];
    list.push(s);
    existingByDay.set(d, list);
  }

  const includedDays = new Set<number>((incoming.days ?? []).map((d) => d.day));
  const hasIdeas = incoming.ideas !== undefined;

  // Map every existing stop ID that appears anywhere in incoming -> target day
  const incomingStopLocation = new Map<string, number>();
  for (const d of incoming.days ?? []) {
    for (const s of d.stops) {
      if (s.id && existingById.has(s.id)) {
        incomingStopLocation.set(s.id, d.day);
      }
    }
  }
  if (incoming.ideas) {
    for (const s of incoming.ideas) {
      if (s.id && existingById.has(s.id)) {
        incomingStopLocation.set(s.id, 0);
      }
    }
  }

  const groupsMap = new Map<string, PlanDiffGroup>();
  const allItems: PlanChangeItem[] = [];
  const counts = { add: 0, update: 0, move: 0, reorder: 0, remove: 0 };

  const pushItem = (item: PlanChangeItem) => {
    allItems.push(item);
    counts[item.kind]++;
    let group = groupsMap.get(item.groupKey);
    if (!group) {
      group = { key: item.groupKey, label: item.groupLabel, items: [] };
      groupsMap.set(item.groupKey, group);
    }
    group.items.push(item);
  };

  // 1. Trip metadata changes
  if (incoming.title !== undefined && incoming.title !== (currentTrip.title ?? "").trim()) {
    pushItem({
      key: "meta:title",
      groupKey: "meta",
      groupLabel: "Trip details",
      kind: "update",
      title: incoming.title || "Untitled trip",
      detail: `Title: ${currentTrip.title?.trim() || "Untitled"} → ${incoming.title || "Untitled"}`,
    });
  }
  if (incoming.startDate !== undefined && incoming.startDate !== (currentTrip.startDate ?? "").trim()) {
    pushItem({
      key: "meta:startDate",
      groupKey: "meta",
      groupLabel: "Trip details",
      kind: "update",
      title: incoming.startDate || "No start date",
      detail: `Start date: ${currentTrip.startDate?.trim() || "None"} → ${incoming.startDate || "None"}`,
    });
  }

  // Helper to diff a single day section (day >= 1 or 0 for Ideas)
  const diffSection = (
    targetDay: number,
    stops: PlanStopPayload[],
    incomingTitle?: string,
    incomingNote?: string,
  ) => {
    const gKey = targetDay === 0 ? "ideas" : `day:${targetDay}`;
    const gLabel = dayLabel(targetDay);

    if (targetDay >= 1) {
      if (incomingTitle !== undefined && incomingTitle !== (currentTrip.dayTitles?.[targetDay] ?? "").trim()) {
        pushItem({
          key: `dayTitle:${targetDay}`,
          groupKey: gKey,
          groupLabel: gLabel,
          kind: "update",
          title: incomingTitle || `Clear Day ${targetDay} title`,
          detail: incomingTitle ? `Day title → "${incomingTitle}"` : "Cleared day title",
        });
      }
      if (incomingNote !== undefined && incomingNote !== (currentTrip.dayNotes?.[targetDay] ?? "").trim()) {
        pushItem({
          key: `dayNote:${targetDay}`,
          groupKey: gKey,
          groupLabel: gLabel,
          kind: "update",
          title: incomingNote ? "Update day note" : "Clear day note",
          detail: incomingNote ? incomingNote.slice(0, 90) : "Cleared day note",
        });
      }
    }

    const survivingIncomingIds: string[] = [];

    stops.forEach((incStop, idx) => {
      const existing = incStop.id ? existingById.get(incStop.id) : undefined;
      if (!existing) {
        const metaParts: string[] = [];
        if (incStop.tag) metaParts.push(incStop.tag);
        if (incStop.time) metaParts.push(incStop.time);
        metaParts.push("will pin on map");
        pushItem({
          key: `add:${targetDay}:${idx}`,
          groupKey: gKey,
          groupLabel: gLabel,
          kind: "add",
          title: incStop.name,
          detail: metaParts.join(" · "),
          geocodeQuery: incStop.query || incStop.name,
          stopRef: { targetDay, incomingIdx: idx },
        });
        return;
      }

      const prevDay = existing.day ?? 1;
      const edits = describeStopEdits(existing, incStop);
      const shouldRepin = Boolean(incStop.repin || (incStop.query && existing.lat === null));

      if (prevDay !== targetDay) {
        const detailParts = [`Moved from ${dayLabel(prevDay)}`, ...edits];
        pushItem({
          key: `move:${existing.id}`,
          groupKey: gKey,
          groupLabel: gLabel,
          kind: "move",
          title: incStop.name,
          detail: detailParts.join(" · "),
          ...(shouldRepin ? { geocodeQuery: incStop.query || incStop.name } : {}),
          stopRef: { targetDay, incomingIdx: idx, existingId: existing.id },
        });
      } else {
        survivingIncomingIds.push(existing.id);
        if (edits.length > 0) {
          pushItem({
            key: `update:${existing.id}`,
            groupKey: gKey,
            groupLabel: gLabel,
            kind: "update",
            title: incStop.name,
            detail: edits.join(" · "),
            ...(shouldRepin ? { geocodeQuery: incStop.query || incStop.name } : {}),
            stopRef: { targetDay, incomingIdx: idx, existingId: existing.id },
          });
        }
      }
    });

    // Check if relative order of surviving same-day stops changed
    const currentDayStops = existingByDay.get(targetDay) ?? [];
    const survivingSet = new Set(survivingIncomingIds);
    const currentSurvivingOrder = currentDayStops
      .filter((s) => survivingSet.has(s.id))
      .map((s) => s.id);

    const orderChanged =
      survivingIncomingIds.length > 1 &&
      survivingIncomingIds.some((id, i) => currentSurvivingOrder[i] !== id);

    if (orderChanged) {
      pushItem({
        key: `reorder:${targetDay}`,
        groupKey: gKey,
        groupLabel: gLabel,
        kind: "reorder",
        title: `Reorder ${gLabel} stops`,
        detail: buildReorderSummary(stops),
        stopRef: { targetDay },
      });
    }

    // Stops currently in this day that were omitted AND not moved elsewhere
    for (const existing of currentDayStops) {
      if (!incomingStopLocation.has(existing.id)) {
        pushItem({
          key: `remove:${existing.id}`,
          groupKey: gKey,
          groupLabel: gLabel,
          kind: "remove",
          title: existing.name,
          detail: `Removed from ${gLabel}`,
          stopRef: { targetDay, existingId: existing.id },
        });
      }
    }
  };

  for (const dayObj of incoming.days ?? []) {
    diffSection(dayObj.day, dayObj.stops, dayObj.title, dayObj.note);
  }
  if (incoming.ideas !== undefined) {
    diffSection(0, incoming.ideas);
  }

  const stale = incoming.baseSeq !== undefined && incoming.baseSeq !== currentTrip.seq;

  return {
    stale,
    groups: [...groupsMap.values()],
    items: allItems,
    counts,
    includedDays,
    hasIdeas,
  };
}

function generateStopId(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID().slice(0, 12);
  }
  return `st_${Math.random().toString(36).slice(2, 12)}`;
}

/**
 * Apply only the user-selected diff items to produce an atomic `replaceTrip` operation.
 * Preserves existing verified pins/links/photos and untouched days/whiteboard cards.
 */
export function buildMergedReplaceOp(
  currentTrip: Trip,
  incoming: PlanPayload,
  diff: PlanDiff,
  selectedKeys: Set<string>,
  geocodedPins: Map<string, GeocodedPin>,
): { op: Extract<Operation, { type: "replaceTrip" }>; unpinnedNewCount: number } {
  const whiteboardStops = currentTrip.stops.filter((s) => isWhiteboardStop(s));
  const nonWhiteboard = currentTrip.stops.filter((s) => !isWhiteboardStop(s));
  const existingById = new Map<string, Stop>();
  const existingByDay = new Map<number, Stop[]>();

  for (const s of nonWhiteboard) {
    existingById.set(s.id, s);
    const d = s.day ?? 1;
    const list = existingByDay.get(d) ?? [];
    list.push(s);
    existingByDay.set(d, list);
  }

  // Track which existing stops are accepted-moved out of their original day
  const movedOutIds = new Set<string>();
  for (const item of diff.items) {
    if (item.kind === "move" && selectedKeys.has(item.key) && item.stopRef?.existingId) {
      movedOutIds.add(item.stopRef.existingId);
    }
  }

  // Track which existing stops are accepted-removed
  const removedIds = new Set<string>();
  for (const item of diff.items) {
    if (item.kind === "remove" && selectedKeys.has(item.key) && item.stopRef?.existingId) {
      removedIds.add(item.stopRef.existingId);
    }
  }

  let unpinnedNewCount = 0;

  const buildUpdatedStop = (
    existing: Stop,
    inc: PlanStopPayload,
    targetDay: number,
    changeKey: string,
    applyEdits: boolean,
  ): Stop => {
    if (!applyEdits) {
      return { ...existing };
    }
    const pin = geocodedPins.get(changeKey);
    const next: Stop = {
      ...existing,
      name: inc.name,
      note: inc.note ?? "",
      day: targetDay,
      backup: Boolean(inc.backup),
      ...(pin ? { lat: pin.lat, lng: pin.lng, approximate: pin.approximate } : {}),
    };
    if (inc.tag) next.tag = inc.tag;
    else delete next.tag;
    if (inc.time) next.time = inc.time;
    else delete next.time;
    return next;
  };

  const buildNewStop = (inc: PlanStopPayload, targetDay: number, changeKey: string): Stop => {
    const pin = geocodedPins.get(changeKey);
    if (!pin) unpinnedNewCount++;
    const next: Stop = {
      id: generateStopId(),
      name: inc.name,
      description: "",
      note: inc.note ?? "",
      lat: pin ? pin.lat : null,
      lng: pin ? pin.lng : null,
      approximate: pin ? pin.approximate : false,
      day: targetDay,
      ...(inc.backup ? { backup: true } : {}),
    };
    if (inc.tag) next.tag = inc.tag;
    if (inc.time) next.time = inc.time;
    return next;
  };

  // Determine all days we need to emit (0 = Ideas, 1..maxDay)
  const incomingDayMap = new Map<number, PlanDayPayload>();
  for (const d of incoming.days ?? []) incomingDayMap.set(d.day, d);

  const currentDayCount = Math.max(1, currentTrip.dayCount ?? 1);
  let maxDay = currentDayCount;
  for (const d of incomingDayMap.keys()) {
    if (d <= currentDayCount) continue;
    const hasSelectedInDay = diff.items.some(
      (item) => item.groupKey === `day:${d}` && selectedKeys.has(item.key),
    );
    if (hasSelectedInDay) {
      maxDay = Math.max(maxDay, d);
    }
  }

  const resultStops: Stop[] = [];

  const buildSectionStops = (targetDay: number, incStops: PlanStopPayload[] | undefined) => {
    const currentDayStops = existingByDay.get(targetDay) ?? [];

    // Section wasn't included in incoming JSON -> keep existing stops minus those moved out
    if (incStops === undefined) {
      for (const s of currentDayStops) {
        if (!movedOutIds.has(s.id)) {
          resultStops.push({ ...s });
        }
      }
      return;
    }

    const reorderKey = `reorder:${targetDay}`;
    const hasReorderItem = diff.items.some((i) => i.key === reorderKey);
    const applyReorder = !hasReorderItem || selectedKeys.has(reorderKey);

    const emittedIds = new Set<string>();
    const incomingOrdered: Stop[] = [];

    incStops.forEach((inc, idx) => {
      const existing = inc.id ? existingById.get(inc.id) : undefined;
      if (!existing) {
        const addKey = `add:${targetDay}:${idx}`;
        if (!selectedKeys.has(addKey)) return;
        const created = buildNewStop(inc, targetDay, addKey);
        incomingOrdered.push(created);
        emittedIds.add(created.id);
        return;
      }

      const prevDay = existing.day ?? 1;
      if (prevDay !== targetDay) {
        const moveKey = `move:${existing.id}`;
        if (!selectedKeys.has(moveKey)) return;
        const moved = buildUpdatedStop(existing, inc, targetDay, moveKey, true);
        incomingOrdered.push(moved);
        emittedIds.add(moved.id);
        return;
      }

      // Same-day existing stop
      const updateKey = `update:${existing.id}`;
      const hasUpdate = diff.items.some((i) => i.key === updateKey);
      const applyUpdate = hasUpdate ? selectedKeys.has(updateKey) : false;
      const updated = hasUpdate
        ? buildUpdatedStop(existing, inc, targetDay, updateKey, applyUpdate)
        : { ...existing };
      incomingOrdered.push(updated);
      emittedIds.add(updated.id);
    });

    // Existing stops in this day whose removal was UNCHECKED (kept by user)
    const keptUnremoved = currentDayStops.filter(
      (s) => !emittedIds.has(s.id) && !movedOutIds.has(s.id) && !removedIds.has(s.id),
    );

    if (applyReorder) {
      resultStops.push(...incomingOrdered, ...keptUnremoved.map((s) => ({ ...s })));
    } else {
      // Preserve existing relative order for surviving stops, append newly added/moved-in stops
      const updatedById = new Map(incomingOrdered.map((s) => [s.id, s]));
      const existingSet = new Set(currentDayStops.map((s) => s.id));
      for (const s of currentDayStops) {
        if (movedOutIds.has(s.id) || removedIds.has(s.id)) continue;
        resultStops.push(updatedById.get(s.id) ?? { ...s });
      }
      for (const s of incomingOrdered) {
        if (!existingSet.has(s.id)) {
          resultStops.push(s);
        }
      }
    }
  };

  // Emit Days 1..maxDay, then Ideas (day 0), then untouched whiteboard stops
  for (let d = 1; d <= maxDay; d++) {
    buildSectionStops(d, incomingDayMap.get(d)?.stops);
  }
  buildSectionStops(0, incoming.ideas);
  resultStops.push(...whiteboardStops.map((s) => ({ ...s })));

  // Build updated dayTitles & dayNotes
  const titleMap = new Map<number, string>();
  for (const [k, v] of Object.entries(currentTrip.dayTitles ?? {})) {
    if (v) titleMap.set(Number(k), v);
  }
  const noteMap = new Map<number, string>();
  for (const [k, v] of Object.entries(currentTrip.dayNotes ?? {})) {
    if (v) noteMap.set(Number(k), v);
  }

  for (const dayObj of incoming.days ?? []) {
    const d = dayObj.day;
    if (dayObj.title !== undefined && selectedKeys.has(`dayTitle:${d}`)) {
      if (dayObj.title === "") titleMap.delete(d);
      else titleMap.set(d, dayObj.title);
    }
    if (dayObj.note !== undefined && selectedKeys.has(`dayNote:${d}`)) {
      if (dayObj.note === "") noteMap.delete(d);
      else noteMap.set(d, dayObj.note);
    }
  }

  const nextDayTitles: Record<number, string> = {};
  for (const [d, v] of titleMap) nextDayTitles[d] = v;
  const nextDayNotes: Record<number, string> = {};
  for (const [d, v] of noteMap) nextDayNotes[d] = v;

  const op: Extract<Operation, { type: "replaceTrip" }> = {
    type: "replaceTrip",
    stops: resultStops.slice(0, MAX_STOPS),
    dayCount: maxDay,
    dayTitles: nextDayTitles,
    dayNotes: nextDayNotes,
  };

  if (incoming.title !== undefined && selectedKeys.has("meta:title")) {
    op.title = incoming.title;
  }
  if (incoming.startDate !== undefined && selectedKeys.has("meta:startDate")) {
    op.startDate = incoming.startDate;
  }

  return { op, unpinnedNewCount };
}
