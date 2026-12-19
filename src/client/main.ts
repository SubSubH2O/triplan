import "./styles.css";
import Sortable from "sortablejs";
import { extractGoogleMapsUrl } from "../parser/extract-url.js";
import type { GeoResult, RouteLeg, RouteResult } from "../providers/types.js";
import { STOP_TAGS, type Operation, type Stop, type Trip } from "../shared/types.js";
import { buildMarkdownPlan, buildPrintableHtml } from "./export.js";
import { createIcon } from "./icons.js";
import { createTripMap, type TripMap } from "./map.js";
import { createMapsLinkElement } from "./maps-link-el.js";
import { connectTripSync, type HistoryEntry, type SyncClient } from "./sync.js";

interface ResolvedStop {
  name: string;
  lat: number | null;
  lng: number | null;
  placeId?: string;
}

interface PlacePhoto {
  url: string;
  caption?: string;
}

interface LinkPreviewData {
  url: string;
  title: string;
  description?: string;
  image?: string;
  siteName?: string;
}

const TAG_LABELS: Record<string, string> = {
  food: "Food",
  sight: "Sight",
  shop: "Shop",
  transit: "Transit",
  hotel: "Hotel",
  backup: "Backup",
};

function createTagBadge(tag: string): HTMLSpanElement {
  const span = document.createElement("span");
  span.className = `stop-tag-pill tag-${tag}`;
  span.textContent = TAG_LABELS[tag] ?? tag;
  return span;
}

const GOOGLE_MAPS_HOSTS = new Set([
  "maps.app.goo.gl",
  "goo.gl",
  "share.google",
  "www.google.com",
  "google.com",
  "maps.google.com",
]);

function isGoogleMapsUrl(urlStr: string): boolean {
  try {
    return GOOGLE_MAPS_HOSTS.has(new URL(urlStr).hostname.toLowerCase());
  } catch {
    return false;
  }
}

const appEl = document.getElementById("app") as HTMLElement;

function haversineMeters(aLat: number, aLng: number, bLat: number, bLng: number): number {
  const R = 6371000;
  const toRad = (d: number) => (d * Math.PI) / 180;
  const dLat = toRad(bLat - aLat);
  const dLng = toRad(bLng - aLng);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(aLat)) * Math.cos(toRad(bLat)) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

function isDuplicateStop(candidate: Stop, existing: Stop[]): boolean {
  return existing.some((s) => {
    if (candidate.placeId && s.placeId && candidate.placeId === s.placeId) return true;
    if (candidate.lat !== null && candidate.lng !== null && s.lat !== null && s.lng !== null) {
      return haversineMeters(candidate.lat, candidate.lng, s.lat, s.lng) <= 25;
    }
    return false;
  });
}

function showChoiceModal(
  message: string,
  actions: { label: string; className?: string; value: string }[],
): Promise<string> {
  return new Promise((resolve) => {
    const backdrop = document.createElement("div");
    backdrop.className = "modal-backdrop";
    const modal = document.createElement("div");
    modal.className = "modal";
    modal.setAttribute("role", "dialog");
    modal.setAttribute("aria-modal", "true");
    const p = document.createElement("p");
    p.textContent = message;
    modal.appendChild(p);

    const close = (value: string) => {
      document.removeEventListener("keydown", onKeyDown);
      backdrop.remove();
      resolve(value);
    };

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        const cancelAct = actions.find((a) => a.value === "cancel" || a.value === "skip");
        close(cancelAct ? cancelAct.value : "cancel");
      }
    };
    document.addEventListener("keydown", onKeyDown);

    backdrop.addEventListener("click", (e) => {
      if (e.target === backdrop) {
        const cancelAct = actions.find((a) => a.value === "cancel" || a.value === "skip");
        close(cancelAct ? cancelAct.value : "cancel");
      }
    });

    const row = document.createElement("div");
    row.className = "modal-actions";
    for (const act of actions) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.textContent = act.label;
      if (act.className) btn.className = act.className;
      btn.addEventListener("click", () => close(act.value));
      row.appendChild(btn);
    }
    modal.appendChild(row);
    backdrop.appendChild(modal);
    document.body.appendChild(backdrop);
  });
}

function renderHome(): void {
  appEl.innerHTML = "";
  const shell = document.createElement("div");
  shell.className = "home-shell";

  const box = document.createElement("div");
  box.className = "home";

  const mark = document.createElement("div");
  mark.className = "home-mark";
  mark.appendChild(createIcon("route", 22));

  const title = document.createElement("h1");
  title.textContent = "Triplan";
  const desc = document.createElement("p");
  desc.textContent = "Paste Google Maps links, see pins and a driving route, and share one link to edit together.";

  const btn = document.createElement("button");
  btn.type = "button";
  btn.className = "primary home-cta";
  btn.textContent = "Create a new trip";
  const errEl = document.createElement("p");
  errEl.className = "status-msg error";

  btn.addEventListener("click", async () => {
    btn.disabled = true;
    errEl.textContent = "";
    try {
      const res = await fetch("/api/trips", { method: "POST" });
      const data = (await res.json()) as { id?: string; error?: string };
      if (!res.ok || !data.id) {
        errEl.textContent = data.error ?? "Failed to create trip";
        btn.disabled = false;
        return;
      }
      history.pushState(null, "", `/t/${data.id}`);
      renderTrip(data.id);
    } catch {
      errEl.textContent = "Network error";
      btn.disabled = false;
    }
  });

  box.append(mark, title, desc, btn, errEl);
  shell.appendChild(box);
  appEl.appendChild(shell);
}

function renderTrip(tripId: string): void {
  appEl.innerHTML = "";

  let currentTrip: Trip = { id: tripId, seq: 0, dayCount: 1, stops: [] };
  let historyList: HistoryEntry[] = [];
  let activeDay = 1;
  let expandedStopId: string | null = null;
  let expandAllStops = false;
  let currentRouteLegs: RouteLeg[] = [];
  let whiteboardCollapsed = true;
  let pendingSelectNewDay = false;
  let activeStopId: string | null = null;
  let highlightedStopId: string | null = null;
  let isDragging = false;
  let pendingRender = false;
  let routeAbort: AbortController | null = null;
  let mapApi: TripMap | null = null;
  let mapVisible = false;
  let sync: SyncClient | null = null;
  const photoCache = new Map<string, PlacePhoto[]>();
  const photoInflight = new Set<string>();
  const linkPreviewCache = new Map<string, LinkPreviewData>();
  const linkPreviewInflight = new Set<string>();

  function getDayCount(): number {
    return Math.max(1, currentTrip.dayCount ?? 1);
  }

  function isWhiteboardStop(s: Stop): boolean {
    if (s.whiteboard !== undefined) return s.whiteboard;
    return (s.day ?? 1) === -1 || (Boolean(s.linkUrl) && s.lat === null);
  }

  function getWhiteboardStops(day = activeDay): Stop[] {
    return currentTrip.stops.filter((s) => {
      if (!isWhiteboardStop(s)) return false;
      const d = (s.day ?? 1) === -1 ? 0 : (s.day ?? 1);
      return d === day;
    });
  }

  function getDayStops(day = activeDay): Stop[] {
    return currentTrip.stops.filter((s) => !isWhiteboardStop(s) && (s.day ?? 1) === day);
  }

  const layout = document.createElement("div");
  layout.className = mapVisible ? "layout" : "layout map-hidden";

  const sidebar = document.createElement("aside");
  sidebar.className = "sidebar sheet-expanded";

  const sheetHandle = document.createElement("div");
  sheetHandle.className = "sheet-handle";
  sheetHandle.title = "Drag or tap to resize";
  const sheetPill = document.createElement("span");
  sheetPill.className = "sheet-handle-pill";
  sheetHandle.appendChild(sheetPill);
  sidebar.appendChild(sheetHandle);

  // Compact Fathom-Indigo Trip Bar
  const topbar = document.createElement("div");
  topbar.className = "topbar";
  const topMain = document.createElement("div");
  topMain.className = "topbar-main";

  const tripTitleInput = document.createElement("input");
  tripTitleInput.type = "text";
  tripTitleInput.className = "trip-title-input";
  tripTitleInput.placeholder = "Untitled trip";
  tripTitleInput.setAttribute("aria-label", "Trip title");
  tripTitleInput.addEventListener("change", () => {
    const next = tripTitleInput.value.trim();
    if (next !== (currentTrip.title ?? "")) {
      sync?.sendOp({ type: "setTripMeta", title: next });
    }
  });

  const startDateInput = document.createElement("input");
  startDateInput.type = "date";
  startDateInput.className = "trip-date-input";
  startDateInput.title = "Trip start date";
  startDateInput.setAttribute("aria-label", "Trip start date");
  startDateInput.addEventListener("change", () => {
    if (startDateInput.value !== (currentTrip.startDate ?? "")) {
      sync?.sendOp({ type: "setTripMeta", startDate: startDateInput.value });
    }
  });

  topMain.append(tripTitleInput, startDateInput);

  const topActions = document.createElement("div");
  topActions.className = "topbar-actions";

  const presenceBadge = document.createElement("span");
  presenceBadge.className = "badge";
  presenceBadge.title = "Connected collaborators";
  const presenceDot = document.createElement("span");
  presenceDot.className = "live-dot";
  const presenceText = document.createElement("span");
  presenceText.textContent = "Live · 1";
  presenceBadge.append(presenceDot, presenceText);

  const copyBtn = document.createElement("button");
  copyBtn.type = "button";
  copyBtn.className = "bar-btn accent";
  copyBtn.append(createIcon("share", 14), document.createTextNode(" Share"));
  copyBtn.addEventListener("click", async () => {
    await navigator.clipboard.writeText(location.href);
    copyBtn.replaceChildren(createIcon("share", 14), document.createTextNode(" Copied!"));
    setTimeout(() => {
      copyBtn.replaceChildren(createIcon("share", 14), document.createTextNode(" Share"));
    }, 1500);
  });

  const undoBtn = document.createElement("button");
  undoBtn.type = "button";
  undoBtn.className = "bar-btn";
  undoBtn.title = "Undo last change";
  undoBtn.setAttribute("aria-label", "Undo last change");
  undoBtn.append(createIcon("undo", 14), document.createTextNode(" Undo"));
  undoBtn.disabled = true;
  undoBtn.addEventListener("click", () => {
    const latest = historyList[0];
    if (latest) sync?.sendOp({ type: "undo", targetSeq: latest.seq });
  });

  const exportBtn = document.createElement("button");
  exportBtn.type = "button";
  exportBtn.className = "bar-btn";
  exportBtn.title = "Export or print trip";
  exportBtn.setAttribute("aria-label", "Export trip");
  exportBtn.append(createIcon("export", 14), document.createTextNode(" Export"));
  exportBtn.addEventListener("click", async () => {
    const choice = await showChoiceModal("Export trip plan", [
      { label: "Print / Save PDF", className: "primary", value: "print" },
      { label: "Download Markdown", value: "md" },
      { label: "Cancel", value: "cancel" },
    ]);
    if (choice === "print") {
      const win = window.open("", "_blank");
      if (win) {
        win.document.write(buildPrintableHtml(currentTrip.stops));
        win.document.close();
        win.print();
      }
    } else if (choice === "md") {
      const blob = new Blob([buildMarkdownPlan(currentTrip.stops)], { type: "text/markdown" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `triplan-${tripId.slice(0, 8)}.md`;
      a.click();
      URL.revokeObjectURL(url);
    }
  });

  const deleteTripBtn = document.createElement("button");
  deleteTripBtn.type = "button";
  deleteTripBtn.className = "bar-btn icon-only danger-ghost";
  deleteTripBtn.title = "Delete trip";
  deleteTripBtn.setAttribute("aria-label", "Delete trip");
  deleteTripBtn.appendChild(createIcon("trash", 14));
  deleteTripBtn.addEventListener("click", async () => {
    const choice = await showChoiceModal("Delete this trip permanently for everyone?", [
      { label: "Delete trip", className: "danger", value: "delete" },
      { label: "Cancel", value: "cancel" },
    ]);
    if (choice !== "delete") return;
    await fetch(`/api/trips/${encodeURIComponent(tripId)}`, { method: "DELETE" });
    sync?.close();
    history.pushState(null, "", "/");
    renderHome();
  });

  const mapToggleBtn = document.createElement("button");
  mapToggleBtn.type = "button";
  mapToggleBtn.className = "bar-btn desktop-map-toggle";
  mapToggleBtn.title = mapVisible ? "Hide map" : "Show map";
  mapToggleBtn.setAttribute("aria-label", mapVisible ? "Hide map" : "Show map");
  mapToggleBtn.append(createIcon("map", 14), document.createTextNode(mapVisible ? " Hide map" : " Map"));

  topActions.append(presenceBadge, undoBtn, exportBtn, mapToggleBtn, copyBtn, deleteTripBtn);
  topbar.append(topMain, topActions);

  // Paste box
  const pasteBox = document.createElement("div");
  pasteBox.className = "paste-box";

  const pasteRow = document.createElement("div");
  pasteRow.className = "paste-row";
  const linkInput = document.createElement("input");
  linkInput.type = "text";
  linkInput.placeholder = "Add link or place...";
  const addBtn = document.createElement("button");
  addBtn.className = "primary";
  addBtn.textContent = "Add";
  pasteRow.append(linkInput, addBtn);

  const statusEl = document.createElement("div");
  statusEl.className = "status-msg";

  const suggestionsEl = document.createElement("div");
  suggestionsEl.className = "search-suggestions";
  suggestionsEl.style.display = "none";

  const manualRow = document.createElement("div");
  manualRow.className = "paste-row";
  manualRow.style.display = "none";
  const manualInput = document.createElement("input");
  manualInput.type = "text";
  manualInput.placeholder = "Search place name manually...";
  const manualBtn = document.createElement("button");
  manualBtn.textContent = "Search";
  manualRow.append(manualInput, manualBtn);

  pasteBox.append(pasteRow, suggestionsEl, manualRow, statusEl);

  const dayBar = document.createElement("div");
  dayBar.className = "day-bar";

  const dayTitleRow = document.createElement("div");
  dayTitleRow.className = "day-title-row";
  const dayTitleInput = document.createElement("input");
  dayTitleInput.type = "text";
  dayTitleInput.className = "day-title-input";
  dayTitleInput.placeholder = "Day title...";
  dayTitleInput.addEventListener("change", () => {
    if (activeDay < 1) return;
    const prev = currentTrip.dayTitles?.[activeDay] ?? "";
    if (dayTitleInput.value.trim() !== prev) {
      sync?.sendOp({ type: "setDayTitle", day: activeDay, title: dayTitleInput.value.trim() });
    }
  });
  dayTitleRow.appendChild(dayTitleInput);

  const dayNoteDrawer = document.createElement("div");
  dayNoteDrawer.className = "day-note-drawer";
  dayNoteDrawer.style.display = "none";

  const whiteboardPanel = document.createElement("section");
  whiteboardPanel.className = "whiteboard-panel";
  const whiteboardHeaderEl = document.createElement("div");
  whiteboardHeaderEl.className = "whiteboard-header";
  const whiteboardListEl = document.createElement("div");
  whiteboardListEl.className = "whiteboard-list";
  whiteboardPanel.append(whiteboardHeaderEl, whiteboardListEl);

  const routeBar = document.createElement("div");
  routeBar.className = "route-bar";
  routeBar.style.display = "none";

  const stopListEl = document.createElement("div");
  stopListEl.className = "stop-list";

  function computeStopAfterId(movedId: string, newIdx: number): string | null {
    const orderedIds = Array.from(stopListEl.children)
      .map((el) => (el as HTMLElement).dataset.stopId)
      .filter((id): id is string => Boolean(id));
    if (newIdx > 0) {
      return orderedIds[newIdx - 1] ?? null;
    }
    const dayStops = getDayStops();
    const firstDayStop = dayStops.find((s) => s.id !== movedId);
    if (firstDayStop) {
      const globalIdx = currentTrip.stops.findIndex((s) => s.id === firstDayStop.id);
      return globalIdx > 0 ? (currentTrip.stops[globalIdx - 1]?.id ?? null) : null;
    }
    return null;
  }

  Sortable.create(stopListEl, {
    group: "day-items",
    animation: 180,
    draggable: ".stop-card, .wb-card",
    handle: ".drag-handle",
    ghostClass: "sortable-ghost",
    dragClass: "sortable-drag",
    onStart() {
      isDragging = true;
    },
    onAdd(evt) {
      isDragging = false;
      const movedId = (evt.item as HTMLElement).dataset.stopId;
      const newIdx = evt.newIndex ?? 0;
      if (movedId) {
        const afterId = computeStopAfterId(movedId, newIdx);
        sync?.sendOp({ type: "updateStop", stopId: movedId, patch: { whiteboard: false } });
        sync?.sendOp({ type: "moveStop", stopId: movedId, afterId });
      }
      if (pendingRender) {
        pendingRender = false;
        renderWhiteboard();
        renderStopList();
      }
    },
    onEnd(evt) {
      isDragging = false;
      if (evt.from !== evt.to) return;
      const oldIdx = evt.oldIndex;
      const newIdx = evt.newIndex;
      if (oldIdx !== undefined && newIdx !== undefined && oldIdx !== newIdx) {
        const orderedIds = Array.from(stopListEl.children)
          .map((el) => (el as HTMLElement).dataset.stopId)
          .filter((id): id is string => Boolean(id));
        const movedId = orderedIds[newIdx];
        if (movedId) {
          sync?.sendOp({ type: "moveStop", stopId: movedId, afterId: computeStopAfterId(movedId, newIdx) });
        }
      }
      if (pendingRender) {
        pendingRender = false;
        renderWhiteboard();
        renderStopList();
      }
    },
  });

  Sortable.create(whiteboardListEl, {
    group: "day-items",
    animation: 180,
    draggable: ".wb-card, .stop-card",
    handle: ".drag-handle",
    ghostClass: "sortable-ghost",
    dragClass: "sortable-drag",
    onStart() {
      isDragging = true;
    },
    onAdd(evt) {
      isDragging = false;
      const movedId = (evt.item as HTMLElement).dataset.stopId;
      if (movedId) {
        sync?.sendOp({ type: "updateStop", stopId: movedId, patch: { whiteboard: true } });
      }
      if (pendingRender) {
        pendingRender = false;
        renderWhiteboard();
        renderStopList();
      }
    },
    onEnd() {
      isDragging = false;
      if (pendingRender) {
        pendingRender = false;
        renderWhiteboard();
        renderStopList();
      }
    },
  });

  sidebar.append(topbar, dayBar, dayTitleRow, dayNoteDrawer, pasteBox, whiteboardPanel, routeBar, stopListEl);

  const mapPane = document.createElement("main");
  mapPane.className = "map-pane";
  const mapEl = document.createElement("div");
  mapEl.id = "map";
  const mapSummaryChip = document.createElement("div");
  mapSummaryChip.className = "map-summary-chip";
  mapSummaryChip.style.display = "none";
  mapPane.append(mapEl, mapSummaryChip);

  const mobileToggleBtn = document.createElement("button");
  mobileToggleBtn.type = "button";
  mobileToggleBtn.className = "mobile-view-toggle";
  mobileToggleBtn.append(createIcon("map", 15), document.createTextNode(" Map"));

  function updateMapToggleLabels(visible: boolean) {
    mapToggleBtn.replaceChildren(
      createIcon("map", 14),
      document.createTextNode(visible ? " Hide map" : " Map"),
    );
    mapToggleBtn.title = visible ? "Hide map" : "Show map";
    mapToggleBtn.setAttribute("aria-label", visible ? "Hide map" : "Show map");
    mobileToggleBtn.replaceChildren(
      createIcon(visible ? "list" : "map", 15),
      document.createTextNode(visible ? " Itinerary" : " Map"),
    );
  }

  function ensureMapInitialized() {
    if (mapApi) return;
    mapApi = createTripMap(mapEl, {
      onSelectStop(stopId) {
        activeStopId = stopId;
        renderStopList();
        const card = stopListEl.querySelector(`[data-stop-id="${CSS.escape(stopId)}"]`);
        card?.scrollIntoView({ behavior: "smooth", block: "nearest" });
      },
      onDragPin(stopId, lat, lng) {
        sync?.sendOp({ type: "updateStop", stopId, patch: { lat, lng, approximate: false } });
      },
    });
  }

  function setMapVisible(visible: boolean, focusStopId?: string) {
    mapVisible = visible;
    layout.classList.toggle("map-hidden", !visible);
    sidebar.classList.toggle("sheet-peek", visible);
    sidebar.classList.toggle("sheet-expanded", !visible);
    updateMapToggleLabels(visible);

    if (visible) {
      ensureMapInitialized();
      const stops = getDayStops();
      mapApi?.renderStops(stops);
      refreshRoute(stops);
      renderWhiteboard();
      setTimeout(() => {
        mapApi?.invalidateSize();
        if (focusStopId) mapApi?.focusStop(focusStopId);
      }, 260);
    } else {
      routeAbort?.abort();
      currentRouteLegs = [];
      routeBar.style.display = "none";
      routeBar.innerHTML = "";
      mapSummaryChip.style.display = "none";
      renderWhiteboard();
      renderStopList();
    }
  }

  mapToggleBtn.addEventListener("click", () => {
    setMapVisible(!mapVisible);
  });

  mobileToggleBtn.addEventListener("click", () => {
    setMapVisible(!mapVisible);
  });

  let sheetDragStartY: number | null = null;
  sheetHandle.addEventListener("pointerdown", (e) => {
    sheetDragStartY = e.clientY;
  });
  sheetHandle.addEventListener("pointerup", (e) => {
    if (sheetDragStartY === null) return;
    const dy = e.clientY - sheetDragStartY;
    sheetDragStartY = null;
    if (Math.abs(dy) < 12) {
      setMapVisible(!mapVisible);
    } else {
      setMapVisible(dy > 0);
    }
  });

  layout.append(sidebar, mapPane, mobileToggleBtn);
  appEl.appendChild(layout);
  updateMapToggleLabels(false);

  function setStatus(text: string, isError = false) {
    statusEl.textContent = text;
    statusEl.className = isError ? "status-msg error" : "status-msg";
  }

  let searchTimer: number | null = null;
  let searchAbort: AbortController | null = null;

  function hideSuggestions() {
    suggestionsEl.innerHTML = "";
    suggestionsEl.style.display = "none";
  }

  async function searchPlaces(query: string, signal?: AbortSignal): Promise<GeoResult[]> {
    try {
      const res = await fetch(`/api/geocode?q=${encodeURIComponent(query)}`, signal ? { signal } : {});
      if (!res.ok) return [];
      const data = (await res.json()) as { results?: GeoResult[] };
      return data.results ?? [];
    } catch {
      return [];
    }
  }

  async function geocodeName(name: string): Promise<GeoResult | null> {
    const results = await searchPlaces(name);
    return results[0] ?? null;
  }

  function addUnpinnedStop(name: string) {
    const clean = name.trim();
    if (!clean) return;
    sync?.sendOp({
      type: "addStop",
      stop: {
        id: crypto.randomUUID(),
        name: clean,
        description: "",
        note: "",
        lat: null,
        lng: null,
        approximate: false,
        day: activeDay,
      },
    });
    linkInput.value = "";
    hideSuggestions();
    setStatus("Added item (no map pin)");
  }

  function addGeoResult(geo: GeoResult, customName?: string) {
    const shortName = customName ?? (geo.name.split(",")[0]?.trim() || geo.name);
    const stop: Stop = {
      id: crypto.randomUUID(),
      name: shortName,
      description: geo.name,
      note: "",
      lat: geo.lat,
      lng: geo.lng,
      approximate: true,
      day: activeDay,
    };
    sync?.sendOp({ type: "addStop", stop });
    linkInput.value = "";
    hideSuggestions();
    setStatus("Added approximate pin — drag it if needed");
  }

  linkInput.addEventListener("input", () => {
    if (searchTimer !== null) clearTimeout(searchTimer);
    searchAbort?.abort();

    const q = linkInput.value.trim();
    if (q.length < 2 || extractGoogleMapsUrl(q)) {
      hideSuggestions();
      return;
    }

    searchTimer = window.setTimeout(async () => {
      searchAbort = new AbortController();
      const results = await searchPlaces(q, searchAbort.signal);
      if (linkInput.value.trim() !== q) return;
      suggestionsEl.innerHTML = "";
      for (const item of results) {
        const btn = document.createElement("button");
        btn.type = "button";
        btn.className = "suggestion-item";
        btn.textContent = item.name;
        btn.addEventListener("click", () => addGeoResult(item));
        suggestionsEl.appendChild(btn);
      }
      const noPinBtn = document.createElement("button");
      noPinBtn.type = "button";
      noPinBtn.className = "suggestion-item unpinned-opt";
      noPinBtn.textContent = `+ Add "${q}" without map pin`;
      noPinBtn.addEventListener("click", () => addUnpinnedStop(q));
      suggestionsEl.appendChild(noPinBtn);
      suggestionsEl.style.display = "flex";
    }, 450);
  });

  async function resolveAndAdd(rawText: string) {
    const trimmed = rawText.trim();
    if (!trimmed) return;
    hideSuggestions();
    manualRow.style.display = "none";

    const extractedUrl = extractGoogleMapsUrl(trimmed);
    if (!extractedUrl) {
      addUnpinnedStop(trimmed);
      return;
    }

    if (!isGoogleMapsUrl(extractedUrl)) {
      addBtn.disabled = true;
      setStatus("Fetching link preview...");
      try {
        const res = await fetch(`/api/link-preview?url=${encodeURIComponent(extractedUrl)}`);
        const data = (await res.json()) as LinkPreviewData & { error?: string };
        const fallbackTitle = new URL(extractedUrl).hostname.replace(/^www\./, "");
        const preview: LinkPreviewData = res.ok && data.title
          ? data
          : { url: extractedUrl, title: fallbackTitle, siteName: fallbackTitle };
        linkPreviewCache.set(extractedUrl, preview);
        const stop: Stop = {
          id: crypto.randomUUID(),
          name: preview.title,
          description: preview.description ?? "",
          note: "",
          lat: null,
          lng: null,
          approximate: false,
          day: activeDay,
          whiteboard: true,
          linkUrl: preview.url,
          ...(preview.image ? { previewImage: preview.image } : {}),
        };
        sync?.sendOp({ type: "addStop", stop });
        linkInput.value = "";
        setStatus("Added link preview");
      } catch {
        setStatus("Could not load link preview", true);
      } finally {
        addBtn.disabled = false;
      }
      return;
    }

    addBtn.disabled = true;
    setStatus("Resolving link...");

    try {
      const res = await fetch("/api/resolve", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ text: trimmed }),
      });
      const data = (await res.json()) as {
        url?: string;
        kind?: "place" | "dir";
        stops?: ResolvedStop[];
        error?: string;
      };

      if (!res.ok || !data.stops) {
        setStatus(data.error ?? "Could not read link. Try searching by name below.", true);
        manualInput.value = trimmed.startsWith("http") ? "" : trimmed;
        manualRow.style.display = "flex";
        return;
      }

      const stopsToAdd: Stop[] = [];
      for (const raw of data.stops) {
        let lat = raw.lat;
        let lng = raw.lng;
        let approximate = false;
        if (lat === null || lng === null) {
          const geo = await geocodeName(raw.name);
          if (geo) {
            lat = geo.lat;
            lng = geo.lng;
            approximate = true;
          }
        }
        const sourceUrl = data.kind === "place" ? (extractGoogleMapsUrl(trimmed) ?? data.url) : undefined;
        const stop: Stop = {
          id: crypto.randomUUID(),
          name: raw.name,
          description: "",
          note: "",
          lat,
          lng,
          approximate,
          day: activeDay,
          ...(raw.placeId ? { placeId: raw.placeId } : {}),
          ...(sourceUrl ? { sourceUrl } : {}),
        };
        stopsToAdd.push(stop);
      }

      if (data.kind === "dir" && currentTrip.stops.length > 0) {
        const action = await showChoiceModal(
          `This link has ${stopsToAdd.length} stops. Replace the current trip or append to it?`,
          [
            { label: "Append", className: "primary", value: "append" },
            { label: "Replace trip", className: "danger", value: "replace" },
            { label: "Cancel", value: "cancel" },
          ],
        );
        if (action === "cancel") {
          setStatus("");
          return;
        }
        if (action === "replace") {
          sync?.sendOp({ type: "replaceTrip", stops: stopsToAdd });
          linkInput.value = "";
          setStatus(`Replaced trip with ${stopsToAdd.length} stops`);
          return;
        }
      }

      let added = 0;
      for (const stop of stopsToAdd) {
        if (isDuplicateStop(stop, currentTrip.stops)) {
          const choice = await showChoiceModal(`"${stop.name}" is already in your trip. Add anyway?`, [
            { label: "Add anyway", className: "primary", value: "add" },
            { label: "Skip", value: "skip" },
          ]);
          if (choice !== "add") continue;
        }
        sync?.sendOp({ type: "addStop", stop });
        added++;
      }

      linkInput.value = "";
      setStatus(added > 0 ? `Added ${added} stop${added > 1 ? "s" : ""}` : "Skipped duplicate");
    } catch {
      setStatus("Network error while resolving link", true);
    } finally {
      addBtn.disabled = false;
    }
  }

  addBtn.addEventListener("click", () => resolveAndAdd(linkInput.value));
  linkInput.addEventListener("keydown", (e) => {
    if (e.key === "Enter") resolveAndAdd(linkInput.value);
    if (e.key === "Escape") hideSuggestions();
  });

  manualBtn.addEventListener("click", async () => {
    const q = manualInput.value.trim();
    if (!q) return;
    manualBtn.disabled = true;
    setStatus("Searching...");
    const geo = await geocodeName(q);
    manualBtn.disabled = false;
    if (!geo) {
      setStatus("No place found for that query", true);
      return;
    }
    sync?.sendOp({
      type: "addStop",
      stop: {
        id: crypto.randomUUID(),
        name: q,
        description: geo.name,
        note: "",
        lat: geo.lat,
        lng: geo.lng,
        approximate: true,
        day: activeDay,
      },
    });
    manualInput.value = "";
    manualRow.style.display = "none";
    setStatus("Added approximate pin — drag it if needed");
  });

  async function refreshRoute(stops: Stop[]) {
    const routed = stops.filter(
      (s): s is Stop & { lat: number; lng: number } => s.lat !== null && s.lng !== null,
    );
    if (routed.length < 2) {
      mapApi?.renderRoute([]);
      currentRouteLegs = [];
      routeBar.style.display = "none";
      routeBar.innerHTML = "";
      if (stops.length > 0 && mapVisible) {
        const dayLabel = activeDay === 0 ? "Ideas" : `Day ${activeDay}`;
        mapSummaryChip.textContent = `${dayLabel} · ${stops.length} stop${stops.length === 1 ? "" : "s"}`;
        mapSummaryChip.style.display = "flex";
      } else {
        mapSummaryChip.style.display = "none";
      }
      renderStopList();
      return;
    }

    routeAbort?.abort();
    routeAbort = new AbortController();
    routeBar.style.display = "flex";
    routeBar.textContent = "Calculating driving route...";

    try {
      const res = await fetch("/api/route", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ stops: routed.map((s) => ({ lat: s.lat, lng: s.lng })) }),
        signal: routeAbort.signal,
      });
      const data = (await res.json()) as RouteResult & { error?: string };
      if (!res.ok || !data.path) {
        mapApi?.renderRoute([]);
        currentRouteLegs = [];
        routeBar.textContent = data.error ?? "Could not calculate driving route (pins kept).";
        renderStopList();
        return;
      }
      mapApi?.renderRoute(data.path);
      currentRouteLegs = data.legs ?? [];
      const km = (data.distanceMeters / 1000).toFixed(1);
      const mins = Math.round(data.durationSeconds / 60);
      routeBar.innerHTML = "";
      const summary = document.createElement("span");
      summary.className = "route-summary-text";
      summary.append(createIcon("route", 14), document.createTextNode(` ${km} km · ~${mins} min`));
      routeBar.append(summary);
      const dayLabel = activeDay === 0 ? "Ideas" : `Day ${activeDay}`;
      mapSummaryChip.textContent = `${dayLabel} · ${stops.length} stops · ~${mins} min · ${km} km`;
      mapSummaryChip.style.display = mapVisible ? "flex" : "none";
      renderStopList();
    } catch (err) {
      if ((err as { name?: string }).name === "AbortError") return;
      mapApi?.renderRoute([]);
      currentRouteLegs = [];
      routeBar.textContent = "Routing service unavailable (pins kept).";
    }
  }

  function ensurePhotosLoaded(stop: Stop, container: HTMLElement) {
    const key = `${stop.name.toLowerCase()}|${stop.lat ?? ""}|${stop.lng ?? ""}`;
    const renderStrip = (items: PlacePhoto[]) => {
      container.innerHTML = "";
      if (items.length === 0) {
        container.style.display = "none";
        return;
      }
      container.style.display = "flex";
      for (const item of items.slice(0, 3)) {
        const img = document.createElement("img");
        img.src = item.url;
        img.alt = item.caption ?? stop.name;
        img.loading = "lazy";
        img.className = "stop-photo-thumb";
        container.appendChild(img);
      }
    };

    if (stop.previewImage) {
      renderStrip([{ url: stop.previewImage, caption: stop.name }]);
      return;
    }
    if (stop.linkUrl || stop.lat === null || stop.lng === null) {
      container.style.display = "none";
      return;
    }

    const cached = photoCache.get(key);
    if (cached) {
      renderStrip(cached);
      return;
    }
    container.style.display = "none";
    if (photoInflight.has(key)) return;
    photoInflight.add(key);

    const params = new URLSearchParams({ name: stop.name });
    if (stop.lat !== null && stop.lng !== null) {
      params.set("lat", String(stop.lat));
      params.set("lng", String(stop.lng));
    }
    fetch(`/api/photos?${params.toString()}`)
      .then((r) => (r.ok ? r.json() : { photos: [] }))
      .then((data: { photos?: PlacePhoto[] }) => {
        const list = Array.isArray(data.photos) ? data.photos : [];
        photoCache.set(key, list);
        renderStrip(list);
      })
      .catch(() => {
        photoCache.set(key, []);
      })
      .finally(() => {
        photoInflight.delete(key);
      });
  }

  function ensureLinkPreview(rawUrl: string, container: HTMLElement) {
    const renderCard = (p: LinkPreviewData) => {
      container.innerHTML = "";
      container.style.display = "flex";
      if (p.image) {
        const img = document.createElement("img");
        img.src = p.image;
        img.alt = p.title;
        img.loading = "lazy";
        img.className = "note-link-thumb";
        container.appendChild(img);
      }
      const meta = document.createElement("div");
      meta.className = "note-link-meta";
      const title = document.createElement("div");
      title.className = "note-link-title";
      title.textContent = p.title;
      const host = document.createElement("div");
      host.className = "note-link-host";
      try {
        host.textContent = p.siteName ?? new URL(p.url).hostname.replace(/^www\./, "");
      } catch {
        host.textContent = p.url;
      }
      meta.append(title, host);
      container.appendChild(meta);
    };

    const cached = linkPreviewCache.get(rawUrl);
    if (cached) {
      renderCard(cached);
      return;
    }
    container.style.display = "none";
    if (linkPreviewInflight.has(rawUrl)) return;
    linkPreviewInflight.add(rawUrl);
    fetch(`/api/link-preview?url=${encodeURIComponent(rawUrl)}`)
      .then((r) => (r.ok ? r.json() : null))
      .then((data: LinkPreviewData | null) => {
        if (data?.title) {
          linkPreviewCache.set(rawUrl, data);
          renderCard(data);
        }
      })
      .catch(() => undefined)
      .finally(() => {
        linkPreviewInflight.delete(rawUrl);
      });
  }

  function formatDayTabLabel(d: number): string {
    if (d === 0) {
      const count = getDayStops(0).length;
      return count > 0 ? `Ideas (${count})` : "Ideas";
    }
    const count = getDayStops(d).length;
    let dateSuffix = "";
    if (currentTrip.startDate) {
      const base = new Date(`${currentTrip.startDate}T00:00:00`);
      if (!Number.isNaN(base.getTime())) {
        base.setDate(base.getDate() + (d - 1));
        dateSuffix = ` · ${base.toLocaleDateString(undefined, { month: "short", day: "numeric" })}`;
      }
    }
    return count > 0 ? `Day ${d}${dateSuffix} (${count})` : `Day ${d}${dateSuffix}`;
  }

  const DAY_COLORS = ["#C84331", "#1E6B7B", "#B45309", "#2E7D5B", "#3B5B8C", "#8C4A6B"];

  function renderDayTabs() {
    dayBar.innerHTML = "";
    const dayCount = getDayCount();
    if (activeDay > dayCount) activeDay = dayCount;

    const tabsWrap = document.createElement("div");
    tabsWrap.className = "day-tabs";

    const ideasBtn = document.createElement("button");
    ideasBtn.type = "button";
    ideasBtn.className = activeDay === 0 ? "day-tab active" : "day-tab";
    ideasBtn.textContent = formatDayTabLabel(0);
    ideasBtn.addEventListener("click", () => {
      if (activeDay === 0) return;
      activeDay = 0;
      currentRouteLegs = [];
      syncDayView();
    });
    tabsWrap.appendChild(ideasBtn);

    for (let d = 1; d <= dayCount; d++) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = d === activeDay ? "day-tab active" : "day-tab";
      const dot = document.createElement("span");
      dot.className = "day-dot";
      dot.style.background = DAY_COLORS[(d - 1) % DAY_COLORS.length] ?? "#1E6B7B";
      btn.append(dot, document.createTextNode(formatDayTabLabel(d)));
      btn.addEventListener("click", () => {
        if (activeDay === d) return;
        activeDay = d;
        currentRouteLegs = [];
        syncDayView();
      });
      tabsWrap.appendChild(btn);
    }

    const addDayBtn = document.createElement("button");
    addDayBtn.type = "button";
    addDayBtn.className = "day-tab add-day-btn";
    addDayBtn.append(createIcon("plus", 13), document.createTextNode(" Day"));
    addDayBtn.addEventListener("click", () => {
      pendingSelectNewDay = true;
      sync?.sendOp({ type: "addDay" });
    });
    tabsWrap.appendChild(addDayBtn);

    const dayActions = document.createElement("div");
    dayActions.className = "day-actions";

    const sortTimeBtn = document.createElement("button");
    sortTimeBtn.type = "button";
    sortTimeBtn.className = "day-note-toggle";
    sortTimeBtn.title = "Sort stops by time";
    sortTimeBtn.append(createIcon("sort", 13), document.createTextNode(" Sort"));
    sortTimeBtn.disabled = getDayStops(activeDay).length < 2;
    sortTimeBtn.addEventListener("click", () => {
      const dayStops = getDayStops(activeDay);
      const timed = dayStops
        .filter((s) => Boolean(s.time))
        .sort((a, b) => (a.time ?? "").localeCompare(b.time ?? ""));
      const timeless = dayStops.filter((s) => !s.time);
      const sortedDay = [...timed, ...timeless];
      let cursor = 0;
      const nextStops = currentTrip.stops.map((s) =>
        !isWhiteboardStop(s) && (s.day ?? 1) === activeDay ? (sortedDay[cursor++] ?? s) : s,
      );
      sync?.sendOp({ type: "replaceTrip", stops: nextStops });
    });

    const expandAllBtn = document.createElement("button");
    expandAllBtn.type = "button";
    expandAllBtn.className = expandAllStops ? "day-note-toggle active" : "day-note-toggle";
    expandAllBtn.title = expandAllStops ? "Collapse all stops" : "Expand all stops";
    expandAllBtn.append(
      createIcon(expandAllStops ? "chevronUp" : "chevronDown", 13),
      document.createTextNode(expandAllStops ? " Collapse" : " Expand"),
    );
    expandAllBtn.disabled = getDayStops(activeDay).length === 0;
    expandAllBtn.addEventListener("click", () => {
      expandAllStops = !expandAllStops;
      if (!expandAllStops) expandedStopId = null;
      renderDayTabs();
      renderStopList();
    });

    const delDayBtn = document.createElement("button");
    delDayBtn.type = "button";
    delDayBtn.className = "day-delete-btn danger";
    delDayBtn.title = `Delete Day ${activeDay}`;
    delDayBtn.setAttribute("aria-label", `Delete Day ${activeDay}`);
    delDayBtn.appendChild(createIcon("trash", 13));
    delDayBtn.style.display = activeDay === 0 ? "none" : "";
    delDayBtn.addEventListener("click", async () => {
      const dayToDelete = activeDay;
      if (dayToDelete < 1) return;
      const count = getDayStops(dayToDelete).length;
      const first = await showChoiceModal(
        `Delete Day ${dayToDelete} and all ${count} stop${count === 1 ? "" : "s"} in it?`,
        [
          { label: "Continue", className: "danger", value: "yes" },
          { label: "Cancel", value: "cancel" },
        ],
      );
      if (first !== "yes") return;
      const second = await showChoiceModal(
        `Confirm permanently deleting Day ${dayToDelete} and its stops?`,
        [
          { label: `Delete Day ${dayToDelete}`, className: "danger", value: "confirm" },
          { label: "Cancel", value: "cancel" },
        ],
      );
      if (second !== "confirm") return;
      if (activeDay > 1 && activeDay === getDayCount()) {
        activeDay -= 1;
      }
      sync?.sendOp({ type: "deleteDay", day: dayToDelete });
    });

    dayActions.append(sortTimeBtn, expandAllBtn, delDayBtn);
    dayBar.append(tabsWrap, dayActions);

    if (activeDay >= 1) {
      dayTitleRow.style.display = "block";
      dayTitleInput.value = currentTrip.dayTitles?.[activeDay] ?? "";
      dayTitleInput.placeholder = `Day ${activeDay} title...`;
      linkInput.placeholder = `Add link or place to Day ${activeDay}...`;
    } else {
      dayTitleRow.style.display = "none";
      linkInput.placeholder = "Add link or place to Ideas...";
    }
    renderDayNoteDrawer();
  }

  function renderDayNoteDrawer() {
    dayNoteDrawer.innerHTML = "";
    if (activeDay < 1) {
      dayNoteDrawer.style.display = "none";
      return;
    }
    dayNoteDrawer.style.display = "flex";
    const header = document.createElement("div");
    header.className = "day-note-header";
    const label = document.createElement("strong");
    label.textContent = `Day ${activeDay} note`;
    header.append(label);

    const textarea = document.createElement("textarea");
    textarea.rows = 2;
    textarea.placeholder = "Day notes...";
    textarea.value = currentTrip.dayNotes?.[activeDay] ?? "";
    const fitDayNote = () => {
      textarea.style.height = "auto";
      textarea.style.height = `${textarea.scrollHeight}px`;
    };
    textarea.addEventListener("input", fitDayNote);
    requestAnimationFrame(fitDayNote);
    textarea.addEventListener("change", () => {
      const prev = currentTrip.dayNotes?.[activeDay] ?? "";
      if (textarea.value !== prev) {
        sync?.sendOp({ type: "setDayNote", day: activeDay, note: textarea.value });
      }
    });

    dayNoteDrawer.append(header, textarea);
  }

  function renderWhiteboard() {
    if (isDragging) {
      pendingRender = true;
      return;
    }
    whiteboardHeaderEl.innerHTML = "";
    whiteboardListEl.innerHTML = "";
    const items = getWhiteboardStops(activeDay);
    const dayCount = getDayCount();
    const isDesktopTwoCol = !mapVisible && window.innerWidth > 900;
    const isOpen = isDesktopTwoCol || !whiteboardCollapsed;

    const title = document.createElement("span");
    title.className = "whiteboard-title";
    const scopeLabel = activeDay === 0 ? "Ideas" : `Day ${activeDay}`;
    title.textContent =
      items.length > 0 ? `${scopeLabel} Whiteboard (${items.length})` : `${scopeLabel} Whiteboard`;

    const toggleBtn = document.createElement("button");
    toggleBtn.type = "button";
    toggleBtn.className = "whiteboard-toggle";
    toggleBtn.textContent = whiteboardCollapsed ? "Show" : "Hide";
    toggleBtn.addEventListener("click", () => {
      whiteboardCollapsed = !whiteboardCollapsed;
      renderWhiteboard();
    });
    whiteboardHeaderEl.append(title, toggleBtn);

    whiteboardListEl.style.display = isOpen ? "flex" : "none";
    if (!isOpen) return;

    if (items.length === 0) {
      const empty = document.createElement("div");
      empty.className = "whiteboard-empty";
      empty.textContent = "Drop stops here or paste a link";
      whiteboardListEl.appendChild(empty);
    } else {
      for (const item of items) {
        const card = document.createElement("div");
        card.className = item.tag ? `wb-card tag-${item.tag}` : "wb-card";
        card.dataset.stopId = item.id;

        const targetHref = item.linkUrl ?? item.sourceUrl ?? (item.lat !== null && item.lng !== null
          ? `https://www.google.com/maps/search/?api=1&query=${item.lat},${item.lng}`
          : "");
        const link = document.createElement(targetHref ? "a" : "div");
        link.className = "wb-link";
        if (targetHref && link instanceof HTMLAnchorElement) {
          link.href = targetHref;
          link.target = "_blank";
          link.rel = "noopener noreferrer";
        }

        if (item.previewImage) {
          const img = document.createElement("img");
          img.src = item.previewImage;
          img.alt = item.name;
          img.loading = "lazy";
          img.className = "wb-thumb";
          link.appendChild(img);
        }

        const meta = document.createElement("div");
        meta.className = "wb-meta";
        const nameEl = document.createElement("div");
        nameEl.className = "wb-name";
        nameEl.textContent = item.name;
        meta.appendChild(nameEl);

        const descText = item.description || item.note;
        if (descText) {
          const descEl = document.createElement("div");
          descEl.className = "wb-desc";
          descEl.textContent = descText;
          meta.appendChild(descEl);
        }

        link.appendChild(meta);

        const footer = document.createElement("div");
        footer.className = "wb-footer";

        const wbHandle = document.createElement("span");
        wbHandle.className = "drag-handle";
        wbHandle.title = "Drag to itinerary";
        wbHandle.appendChild(createIcon("grip", 13));

        const hostEl = document.createElement("span");
        hostEl.className = "wb-host";
        if (targetHref) {
          try {
            hostEl.textContent = new URL(targetHref).hostname.replace(/^www\./, "");
          } catch {
            hostEl.textContent = "link";
          }
        } else {
          hostEl.textContent = "note";
        }

        const daySelect = document.createElement("select");
        daySelect.className = "wb-day-select";
        daySelect.title = "Move to day";
        const ideasOpt = document.createElement("option");
        ideasOpt.value = "0";
        ideasOpt.textContent = "Ideas";
        const itemDay = (item.day ?? 1) === -1 ? 0 : (item.day ?? 1);
        if (itemDay === 0) ideasOpt.selected = true;
        daySelect.appendChild(ideasOpt);
        for (let d = 1; d <= dayCount; d++) {
          const opt = document.createElement("option");
          opt.value = String(d);
          opt.textContent = `Day ${d}`;
          if (d === itemDay) opt.selected = true;
          daySelect.appendChild(opt);
        }
        daySelect.addEventListener("change", () => {
          const nextDay = Number(daySelect.value);
          if (Number.isInteger(nextDay) && nextDay !== itemDay) {
            sync?.sendOp({ type: "updateStop", stopId: item.id, patch: { day: nextDay } });
          }
        });

        const delBtn = document.createElement("button");
        delBtn.type = "button";
        delBtn.className = "wb-del";
        delBtn.title = "Remove from Whiteboard";
        delBtn.setAttribute("aria-label", `Remove ${item.name}`);
        delBtn.appendChild(createIcon("trash", 12));
        delBtn.addEventListener("click", () => {
          sync?.sendOp({ type: "removeStop", stopId: item.id });
        });

        const wbControls = document.createElement("div");
        wbControls.className = "wb-controls";
        wbControls.append(daySelect, delBtn);

        const wbMetaLeft = document.createElement("div");
        wbMetaLeft.className = "wb-footer-left";
        wbMetaLeft.appendChild(wbHandle);
        if (item.tag) {
          wbMetaLeft.appendChild(createTagBadge(item.tag));
        }
        wbMetaLeft.appendChild(hostEl);

        footer.append(wbMetaLeft, wbControls);
        card.append(link, footer);
        whiteboardListEl.appendChild(card);

        if (!item.previewImage && item.linkUrl) {
          const cached = linkPreviewCache.get(item.linkUrl);
          const applyWbPreview = (p: LinkPreviewData) => {
            if (p.title && item.name === hostEl.textContent) nameEl.textContent = p.title;
            if (p.description && !item.description) {
              const d = document.createElement("div");
              d.className = "wb-desc";
              d.textContent = p.description;
              nameEl.after(d);
            }
            if (p.image && !link.querySelector(".wb-thumb")) {
              const img = document.createElement("img");
              img.src = p.image;
              img.alt = p.title || item.name;
              img.loading = "lazy";
              img.className = "wb-thumb";
              link.prepend(img);
            }
          };
          if (cached) {
            applyWbPreview(cached);
          } else if (!linkPreviewInflight.has(item.linkUrl)) {
            const url = item.linkUrl;
            linkPreviewInflight.add(url);
            fetch(`/api/link-preview?url=${encodeURIComponent(url)}`)
              .then((r) => (r.ok ? r.json() : null))
              .then((data: LinkPreviewData | null) => {
                if (data?.title) {
                  linkPreviewCache.set(url, data);
                  applyWbPreview(data);
                }
              })
              .catch(() => undefined)
              .finally(() => linkPreviewInflight.delete(url));
          }
        }
      }
    }
  }

  function syncDayView() {
    renderDayTabs();
    renderWhiteboard();
    renderStopList();
    if (mapVisible && mapApi) {
      const stops = getDayStops();
      mapApi.renderStops(stops);
      refreshRoute(stops);
    }
  }

  function renderStopList() {
    if (isDragging) {
      pendingRender = true;
      return;
    }
    stopListEl.innerHTML = "";
    const dayStops = getDayStops();
    const dayCount = getDayCount();

    if (dayStops.length === 0) {
      const empty = document.createElement("div");
      empty.className = "empty-day";
      empty.textContent = "No stops yet";
      stopListEl.appendChild(empty);
      return;
    }

    let routedIdx = -1;
    let pinNumber = 0;

    dayStops.forEach((stop, idx) => {
      const isRouted = stop.lat !== null && stop.lng !== null;
      if (isRouted) {
        pinNumber++;
        if (routedIdx >= 0 && mapVisible && currentRouteLegs[routedIdx]) {
          const leg = currentRouteLegs[routedIdx];
          if (leg) {
            const legEl = document.createElement("div");
            legEl.className = "leg-pill";
            const km = (leg.distanceMeters / 1000).toFixed(1);
            const mins = Math.max(1, Math.round(leg.durationSeconds / 60));
            legEl.textContent = `${mins} min · ${km} km drive`;
            stopListEl.appendChild(legEl);
          }
        }
        routedIdx++;
      }

      const isExpanded = expandAllStops || stop.id === expandedStopId;
      const card = document.createElement("div");
      card.className = [
        isExpanded ? "stop-card expanded" : "stop-card compact",
        isRouted ? "" : "unpinned",
        stop.tag ? `tag-${stop.tag}` : "",
      ]
        .filter(Boolean)
        .join(" ");
      card.dataset.stopId = stop.id;
      if (stop.id === activeStopId) card.classList.add("active");
      if (stop.id === highlightedStopId) card.classList.add("remote-highlight");

      const combinedNote = [stop.description.trim(), stop.note.trim()].filter(Boolean).join("\n");
      const showOutboundLink = isRouted || Boolean(stop.sourceUrl) || Boolean(stop.linkUrl);
      const mapsLink = createMapsLinkElement(stop);

      const summary = document.createElement("div");
      summary.className = "stop-summary";

      const handle = document.createElement("span");
      handle.className = "drag-handle";
      handle.appendChild(createIcon("grip", 14));
      handle.title = "Drag to reorder";
      handle.addEventListener("click", (e) => e.stopPropagation());

      const num = document.createElement("span");
      if (isRouted) {
        num.className = "stop-num";
        num.textContent = String(pinNumber);
      } else {
        num.className = "stop-num unpinned";
        num.title = "No map pin";
        num.appendChild(createIcon("note", 12));
      }

      const summaryMain = document.createElement("div");
      summaryMain.className = "stop-summary-main";
      const summaryTop = document.createElement("div");
      summaryTop.className = "stop-summary-top";

      if (stop.time) {
        const timePill = document.createElement("span");
        timePill.className = "stop-time-pill";
        timePill.textContent = stop.time;
        summaryTop.appendChild(timePill);
      }

      const titleSpan = document.createElement("span");
      titleSpan.className = "stop-summary-title";
      titleSpan.textContent = stop.name;
      summaryTop.appendChild(titleSpan);
      if (stop.tag) {
        summaryTop.appendChild(createTagBadge(stop.tag));
      }
      summaryMain.appendChild(summaryTop);

      if (combinedNote && !isExpanded) {
        const preview = document.createElement("div");
        preview.className = "stop-note-preview";
        preview.textContent = combinedNote.split("\n")[0] ?? "";
        summaryMain.appendChild(preview);
      }

      if (stop.linkUrl) {
        mapsLink.href = stop.linkUrl;
        mapsLink.title = "Open link";
        mapsLink.setAttribute("aria-label", `Open ${stop.name}`);
      }
      mapsLink.addEventListener("click", (e) => e.stopPropagation());

      summary.append(handle, num, summaryMain);

      const cacheKey = `${stop.name.toLowerCase()}|${stop.lat ?? ""}|${stop.lng ?? ""}`;
      const cachedPhotos = photoCache.get(cacheKey);
      const miniThumbUrl = stop.previewImage ?? cachedPhotos?.[0]?.url;
      if (!isExpanded && miniThumbUrl) {
        const miniThumb = document.createElement("img");
        miniThumb.src = miniThumbUrl;
        miniThumb.alt = stop.name;
        miniThumb.loading = "lazy";
        miniThumb.className = "stop-thumb-mini";
        summary.appendChild(miniThumb);
      }

      const chevron = document.createElement("span");
      chevron.className = "stop-chevron";
      chevron.appendChild(createIcon(isExpanded ? "chevronUp" : "chevronDown", 15));

      if (showOutboundLink) {
        summary.append(mapsLink, chevron);
      } else {
        summary.appendChild(chevron);
      }
      summary.addEventListener("click", () => {
        activeStopId = stop.id;
        if (expandAllStops) {
          expandAllStops = false;
          expandedStopId = null;
          renderDayTabs();
        } else {
          expandedStopId = isExpanded ? null : stop.id;
        }
        renderStopList();
      });
      card.appendChild(summary);

      if (isExpanded) {
        const details = document.createElement("div");
        details.className = "stop-details";

        const editHead = document.createElement("div");
        editHead.className = "stop-edit-row";

        const nameInput = document.createElement("input");
        nameInput.type = "text";
        nameInput.value = stop.name;
        nameInput.addEventListener("change", () => {
          const nextName = nameInput.value.trim();
          if (nextName && nextName !== stop.name) {
            sync?.sendOp({ type: "updateStop", stopId: stop.id, patch: { name: nextName } });
          }
        });

        const timeInput = document.createElement("input");
        timeInput.type = "text";
        timeInput.inputMode = "numeric";
        timeInput.maxLength = 5;
        timeInput.placeholder = "HH:MM";
        timeInput.className = "stop-time-input";
        timeInput.title = "Optional 24h start time (e.g. 19:50)";
        timeInput.value = stop.time ?? "";
        timeInput.addEventListener("change", () => {
          const raw = timeInput.value.trim();
          let normalized = "";
          if (raw) {
            const m = raw.match(/^(\d{1,2}):?(\d{2})$/);
            const hh = m ? Number(m[1]) : -1;
            const mm = m ? Number(m[2]) : -1;
            if (hh >= 0 && hh <= 23 && mm >= 0 && mm <= 59) {
              normalized = `${String(hh).padStart(2, "0")}:${String(mm).padStart(2, "0")}`;
            } else {
              timeInput.value = stop.time ?? "";
              return;
            }
          }
          timeInput.value = normalized;
          if (normalized !== (stop.time ?? "")) {
            sync?.sendOp({ type: "updateStop", stopId: stop.id, patch: { time: normalized } });
          }
        });

        const daySelect = document.createElement("select");
        daySelect.className = "stop-day-select";
        daySelect.title = "Move to day";
        const ideasOpt = document.createElement("option");
        ideasOpt.value = "0";
        ideasOpt.textContent = "Ideas";
        if ((stop.day ?? 1) === 0) ideasOpt.selected = true;
        daySelect.appendChild(ideasOpt);
        for (let d = 1; d <= dayCount; d++) {
          const opt = document.createElement("option");
          opt.value = String(d);
          opt.textContent = `Day ${d}`;
          if (d === (stop.day ?? 1)) opt.selected = true;
          daySelect.appendChild(opt);
        }
        daySelect.addEventListener("change", () => {
          const nextDay = Number(daySelect.value);
          if (Number.isInteger(nextDay) && nextDay !== (stop.day ?? 1)) {
            sync?.sendOp({ type: "updateStop", stopId: stop.id, patch: { day: nextDay } });
          }
        });

        const tagSelect = document.createElement("select");
        tagSelect.className = "stop-tag-select";
        tagSelect.title = "Tag";
        const noneOpt = document.createElement("option");
        noneOpt.value = "";
        noneOpt.textContent = "Tag";
        if (!stop.tag) noneOpt.selected = true;
        tagSelect.appendChild(noneOpt);
        for (const t of STOP_TAGS) {
          const opt = document.createElement("option");
          opt.value = t;
          opt.textContent = TAG_LABELS[t] ?? t;
          if (t === stop.tag) opt.selected = true;
          tagSelect.appendChild(opt);
        }
        tagSelect.addEventListener("change", () => {
          if (tagSelect.value !== (stop.tag ?? "")) {
            sync?.sendOp({ type: "updateStop", stopId: stop.id, patch: { tag: tagSelect.value } });
          }
        });

        editHead.append(nameInput, timeInput, tagSelect, daySelect);
        details.appendChild(editHead);

        const photoStrip = document.createElement("div");
        photoStrip.className = "stop-photos";
        details.appendChild(photoStrip);
        ensurePhotosLoaded(stop, photoStrip);

        const noteInput = document.createElement("textarea");
        noteInput.rows = 2;
        noteInput.placeholder = "Notes...";
        noteInput.value = combinedNote;
        const fitNote = () => {
          noteInput.style.height = "auto";
          noteInput.style.height = `${noteInput.scrollHeight}px`;
        };
        noteInput.addEventListener("input", fitNote);
        requestAnimationFrame(fitNote);
        noteInput.addEventListener("change", () => {
          if (noteInput.value !== combinedNote) {
            if (stop.description) {
              sync?.sendOp({ type: "updateStop", stopId: stop.id, patch: { description: "" } });
            }
            sync?.sendOp({ type: "setNote", stopId: stop.id, note: noteInput.value });
          }
        });

        const actions = document.createElement("div");
        actions.className = "stop-actions";

        const upBtn = document.createElement("button");
        upBtn.type = "button";
        upBtn.append(createIcon("arrowUp", 13), document.createTextNode(" Up"));
        upBtn.disabled = idx === 0;
        upBtn.addEventListener("click", (e) => {
          e.stopPropagation();
          const prevTwo = idx >= 2 ? dayStops[idx - 2] : undefined;
          let afterId: string | null = null;
          if (prevTwo) {
            afterId = prevTwo.id;
          } else {
            const firstInDay = dayStops[0];
            const globalIdx = firstInDay ? currentTrip.stops.findIndex((s) => s.id === firstInDay.id) : 0;
            afterId = globalIdx > 0 ? (currentTrip.stops[globalIdx - 1]?.id ?? null) : null;
          }
          sync?.sendOp({ type: "moveStop", stopId: stop.id, afterId });
        });

        const downBtn = document.createElement("button");
        downBtn.type = "button";
        downBtn.append(createIcon("arrowDown", 13), document.createTextNode(" Down"));
        downBtn.disabled = idx === dayStops.length - 1;
        downBtn.addEventListener("click", (e) => {
          e.stopPropagation();
          const next = dayStops[idx + 1];
          if (next) sync?.sendOp({ type: "moveStop", stopId: stop.id, afterId: next.id });
        });

        const focusBtn = document.createElement("button");
        focusBtn.type = "button";
        focusBtn.append(createIcon("pin", 13), document.createTextNode(" Pin"));
        focusBtn.style.display = stop.lat === null ? "none" : "";
        focusBtn.addEventListener("click", (e) => {
          e.stopPropagation();
          activeStopId = stop.id;
          if (!mapVisible) {
            setMapVisible(true, stop.id);
          } else if (window.matchMedia("(max-width: 900px)").matches) {
            setMapVisible(true, stop.id);
          } else {
            mapApi?.focusStop(stop.id);
          }
        });

        const addrRow = document.createElement("div");
        addrRow.className = "stop-address-row";
        addrRow.style.display = "none";

        const addrInput = document.createElement("input");
        addrInput.type = "text";
        addrInput.placeholder = "Paste Google Maps link or search address...";
        addrInput.value = stop.sourceUrl ?? stop.linkUrl ?? "";

        const addrSaveBtn = document.createElement("button");
        addrSaveBtn.type = "button";
        addrSaveBtn.className = "primary";
        addrSaveBtn.textContent = "Save";

        const saveAddress = async () => {
          const val = addrInput.value.trim();
          if (!val) {
            sync?.sendOp({ type: "updateStop", stopId: stop.id, patch: { sourceUrl: "", linkUrl: "" } });
            addrRow.style.display = "none";
            return;
          }
          addrSaveBtn.disabled = true;
          const url = extractGoogleMapsUrl(val);
          if (url && isGoogleMapsUrl(url)) {
            try {
              const res = await fetch("/api/resolve", {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ text: url }),
              });
              const data = (await res.json()) as { stops?: ResolvedStop[] };
              const resolved = data.stops?.[0];
              let lat = resolved?.lat ?? null;
              let lng = resolved?.lng ?? null;
              let approximate = false;
              if ((lat === null || lng === null) && resolved?.name) {
                const geo = await geocodeName(resolved.name);
                if (geo) {
                  lat = geo.lat;
                  lng = geo.lng;
                  approximate = true;
                }
              }
              sync?.sendOp({
                type: "updateStop",
                stopId: stop.id,
                patch: {
                  sourceUrl: url,
                  ...(lat !== null && lng !== null ? { lat, lng, approximate } : {}),
                },
              });
              setStatus("Updated stop address");
            } catch {
              setStatus("Failed to resolve Maps link", true);
            }
          } else if (url) {
            sync?.sendOp({ type: "updateStop", stopId: stop.id, patch: { linkUrl: url } });
            setStatus("Updated link");
          } else {
            const geo = await geocodeName(val);
            if (geo) {
              sync?.sendOp({
                type: "updateStop",
                stopId: stop.id,
                patch: { lat: geo.lat, lng: geo.lng, approximate: true, sourceUrl: "" },
              });
              setStatus("Updated location pin");
            } else {
              setStatus("Address not found", true);
            }
          }
          addrSaveBtn.disabled = false;
          addrRow.style.display = "none";
        };

        addrSaveBtn.addEventListener("click", (e) => {
          e.stopPropagation();
          void saveAddress();
        });
        addrInput.addEventListener("keydown", (e) => {
          if (e.key === "Enter") {
            e.preventDefault();
            void saveAddress();
          }
        });
        addrRow.append(addrInput, addrSaveBtn);

        const addrBtn = document.createElement("button");
        addrBtn.type = "button";
        addrBtn.append(createIcon("pin", 13), document.createTextNode(" Address"));
        addrBtn.addEventListener("click", (e) => {
          e.stopPropagation();
          const opening = addrRow.style.display === "none";
          addrRow.style.display = opening ? "flex" : "none";
          if (opening) addrInput.focus();
        });

        const delBtn = document.createElement("button");
        delBtn.type = "button";
        delBtn.className = "danger";
        delBtn.append(createIcon("trash", 13), document.createTextNode(" Remove"));
        delBtn.addEventListener("click", (e) => {
          e.stopPropagation();
          sync?.sendOp({ type: "removeStop", stopId: stop.id });
        });

        actions.append(upBtn, downBtn, focusBtn, addrBtn, delBtn);
        details.append(noteInput);
        const noteUrl = extractGoogleMapsUrl(combinedNote);
        if (noteUrl && (noteUrl.startsWith("https://") || noteUrl.startsWith("http://"))) {
          const linkCard = document.createElement("a");
          linkCard.className = "note-link-preview";
          linkCard.href = noteUrl;
          linkCard.target = "_blank";
          linkCard.rel = "noopener noreferrer";
          linkCard.addEventListener("click", (e) => e.stopPropagation());
          details.appendChild(linkCard);
          ensureLinkPreview(noteUrl, linkCard);
        }
        details.append(addrRow, actions);
        card.appendChild(details);
      }

      stopListEl.appendChild(card);
    });
  }

  function applyState(trip: Trip, history: HistoryEntry[]) {
    currentTrip = trip;
    historyList = history;
    undoBtn.disabled = historyList.length === 0;
    tripTitleInput.value = trip.title ?? "";
    startDateInput.value = trip.startDate ?? "";
    document.title = trip.title ? `${trip.title} — Triplan` : "Triplan";
    const dayCount = getDayCount();
    if (pendingSelectNewDay) {
      activeDay = dayCount;
      pendingSelectNewDay = false;
    } else if (activeDay > dayCount) {
      activeDay = dayCount;
    }
    syncDayView();
  }

  function extractTargetStopId(op: Operation): string | null {
    if ("stopId" in op) return op.stopId;
    if (op.type === "addStop") return op.stop.id;
    return null;
  }

  sync = connectTripSync(tripId, {
    onState(trip, history) {
      applyState(trip, history);
    },
    onRemoteOp(trip, history, op, _by, isSelf) {
      if (!isSelf) {
        highlightedStopId = extractTargetStopId(op);
        if (highlightedStopId) {
          setTimeout(() => {
            highlightedStopId = null;
            renderStopList();
          }, 1500);
        }
      }
      applyState(trip, history);
    },
    onPresence(count) {
      presenceText.textContent = `Live · ${count}`;
    },
    onStatus(text, isError) {
      if (isError) {
        setStatus(text, true);
      } else if (text === "Reconnecting...") {
        setStatus(text, false);
      }
    },
  });
}

function boot(): void {
  const match = location.pathname.match(/^\/t\/([^/]+)$/);
  if (match?.[1]) {
    renderTrip(match[1]);
  } else {
    renderHome();
  }
}

window.addEventListener("popstate", boot);
boot();
