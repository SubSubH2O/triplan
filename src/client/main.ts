import "./styles.css";
import Sortable from "sortablejs";
import { extractGoogleMapsUrl } from "../parser/extract-url.js";
import type { GeoResult, RouteResult } from "../providers/types.js";
import type { Operation, Stop, Trip } from "../shared/types.js";
import { buildMarkdownPlan, buildPrintableHtml } from "./export.js";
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
    const p = document.createElement("p");
    p.textContent = message;
    modal.appendChild(p);

    const row = document.createElement("div");
    row.className = "modal-actions";
    for (const act of actions) {
      const btn = document.createElement("button");
      btn.textContent = act.label;
      if (act.className) btn.className = act.className;
      btn.addEventListener("click", () => {
        backdrop.remove();
        resolve(act.value);
      });
      row.appendChild(btn);
    }
    modal.appendChild(row);
    backdrop.appendChild(modal);
    document.body.appendChild(backdrop);
  });
}

function renderHome(): void {
  appEl.innerHTML = "";
  const box = document.createElement("div");
  box.className = "home";

  const title = document.createElement("h1");
  title.textContent = "Triplan";
  const desc = document.createElement("p");
  desc.textContent = "Paste Google Maps links, see pins and a driving route, and share one link to edit together.";

  const btn = document.createElement("button");
  btn.className = "primary";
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

  box.append(title, desc, btn, errEl);
  appEl.appendChild(box);
}

function renderTrip(tripId: string): void {
  appEl.innerHTML = "";

  let currentTrip: Trip = { id: tripId, seq: 0, dayCount: 1, stops: [] };
  let historyList: HistoryEntry[] = [];
  let activeDay = 1;
  let dayNoteOpen = false;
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

  function getDayCount(): number {
    return Math.max(1, currentTrip.dayCount ?? 1);
  }

  function getDayStops(day = activeDay): Stop[] {
    return currentTrip.stops.filter((s) => (s.day ?? 1) === day);
  }

  const layout = document.createElement("div");
  layout.className = "layout map-hidden";

  const sidebar = document.createElement("aside");
  sidebar.className = "sidebar sheet-expanded";

  const sheetHandle = document.createElement("div");
  sheetHandle.className = "sheet-handle";
  sheetHandle.title = "Drag or tap to resize";
  const sheetPill = document.createElement("span");
  sheetPill.className = "sheet-handle-pill";
  sheetHandle.appendChild(sheetPill);
  sidebar.appendChild(sheetHandle);

  // Top bar
  const topbar = document.createElement("div");
  topbar.className = "topbar";
  const topRow1 = document.createElement("div");
  topRow1.className = "topbar-row";
  const brand = document.createElement("span");
  brand.className = "brand";
  brand.textContent = "Triplan";

  const presenceBadge = document.createElement("span");
  presenceBadge.className = "badge";
  presenceBadge.textContent = "1 person here";
  topRow1.append(brand, presenceBadge);

  const topRow2 = document.createElement("div");
  topRow2.className = "topbar-row";

  const copyBtn = document.createElement("button");
  copyBtn.textContent = "Copy link";
  copyBtn.addEventListener("click", async () => {
    await navigator.clipboard.writeText(location.href);
    copyBtn.textContent = "Copied!";
    setTimeout(() => {
      copyBtn.textContent = "Copy link";
    }, 1500);
  });

  const undoBtn = document.createElement("button");
  undoBtn.textContent = "Undo";
  undoBtn.disabled = true;
  undoBtn.addEventListener("click", () => {
    const latest = historyList[0];
    if (latest) sync?.sendOp({ type: "undo", targetSeq: latest.seq });
  });

  const exportBtn = document.createElement("button");
  exportBtn.textContent = "Export";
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
  deleteTripBtn.className = "danger";
  deleteTripBtn.textContent = "Delete";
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
  mapToggleBtn.textContent = "Show map";

  topRow2.append(copyBtn, undoBtn, exportBtn, mapToggleBtn, deleteTripBtn);
  topbar.append(topRow1, topRow2);

  // Paste box
  const pasteBox = document.createElement("div");
  pasteBox.className = "paste-box";

  const pasteRow = document.createElement("div");
  pasteRow.className = "paste-row";
  const linkInput = document.createElement("input");
  linkInput.type = "text";
  linkInput.placeholder = "Paste Google Maps link (or place name)...";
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

  const dayNoteDrawer = document.createElement("div");
  dayNoteDrawer.className = "day-note-drawer";
  dayNoteDrawer.style.display = "none";

  const routeBar = document.createElement("div");
  routeBar.className = "route-bar";
  routeBar.style.display = "none";

  const stopListEl = document.createElement("div");
  stopListEl.className = "stop-list";

  Sortable.create(stopListEl, {
    animation: 180,
    handle: ".drag-handle",
    ghostClass: "sortable-ghost",
    dragClass: "sortable-drag",
    onStart() {
      isDragging = true;
    },
    onEnd(evt) {
      isDragging = false;
      const oldIdx = evt.oldIndex;
      const newIdx = evt.newIndex;
      if (oldIdx !== undefined && newIdx !== undefined && oldIdx !== newIdx) {
        const orderedIds = Array.from(stopListEl.children)
          .map((el) => (el as HTMLElement).dataset.stopId)
          .filter((id): id is string => Boolean(id));
        const movedId = orderedIds[newIdx];
        let afterId: string | null = null;
        if (newIdx > 0) {
          afterId = orderedIds[newIdx - 1] ?? null;
        } else {
          const dayStops = getDayStops();
          const firstDayStop = dayStops.find((s) => s.id !== movedId);
          if (firstDayStop) {
            const globalIdx = currentTrip.stops.findIndex((s) => s.id === firstDayStop.id);
            afterId = globalIdx > 0 ? (currentTrip.stops[globalIdx - 1]?.id ?? null) : null;
          }
        }
        if (movedId) {
          sync?.sendOp({ type: "moveStop", stopId: movedId, afterId });
        }
      }
      if (pendingRender) {
        pendingRender = false;
        renderStopList();
      }
    },
  });

  sidebar.append(topbar, pasteBox, dayBar, dayNoteDrawer, routeBar, stopListEl);

  const mapPane = document.createElement("main");
  mapPane.className = "map-pane";
  const mapEl = document.createElement("div");
  mapEl.id = "map";
  mapPane.appendChild(mapEl);

  const mobileToggleBtn = document.createElement("button");
  mobileToggleBtn.type = "button";
  mobileToggleBtn.className = "mobile-view-toggle";
  mobileToggleBtn.textContent = "Map";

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
    mapToggleBtn.textContent = visible ? "Hide map" : "Show map";
    sidebar.classList.toggle("sheet-peek", visible);
    sidebar.classList.toggle("sheet-expanded", !visible);
    mobileToggleBtn.textContent = visible ? "Itinerary" : "Map";

    if (visible) {
      ensureMapInitialized();
      const stops = getDayStops();
      mapApi?.renderStops(stops);
      refreshRoute(stops);
      setTimeout(() => {
        mapApi?.invalidateSize();
        if (focusStopId) mapApi?.focusStop(focusStopId);
      }, 260);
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
      if (results.length === 0) {
        suggestionsEl.style.display = "none";
        return;
      }
      for (const item of results) {
        const btn = document.createElement("button");
        btn.type = "button";
        btn.className = "suggestion-item";
        btn.textContent = item.name;
        btn.addEventListener("click", () => addGeoResult(item));
        suggestionsEl.appendChild(btn);
      }
      suggestionsEl.style.display = "flex";
    }, 450);
  });

  async function resolveAndAdd(rawText: string) {
    const trimmed = rawText.trim();
    if (!trimmed) return;
    hideSuggestions();
    manualRow.style.display = "none";

    if (!extractGoogleMapsUrl(trimmed)) {
      addBtn.disabled = true;
      setStatus("Searching...");
      const results = await searchPlaces(trimmed);
      addBtn.disabled = false;
      if (results.length === 0) {
        setStatus("No place found. Try a Google Maps link or another name.", true);
        return;
      }
      for (const item of results) {
        const btn = document.createElement("button");
        btn.type = "button";
        btn.className = "suggestion-item";
        btn.textContent = item.name;
        btn.addEventListener("click", () => addGeoResult(item));
        suggestionsEl.appendChild(btn);
      }
      suggestionsEl.style.display = "flex";
      setStatus("Pick a result below to add.");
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
      routeBar.style.display = "none";
      routeBar.textContent = "";
      return;
    }

    routeAbort?.abort();
    routeAbort = new AbortController();
    routeBar.style.display = "block";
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
        routeBar.textContent = data.error ?? "Could not calculate driving route (pins kept).";
        return;
      }
      mapApi?.renderRoute(data.path);
      const km = (data.distanceMeters / 1000).toFixed(1);
      const mins = Math.round(data.durationSeconds / 60);
      routeBar.textContent = `Driving route: ${km} km · ~${mins} min`;
    } catch (err) {
      if ((err as { name?: string }).name === "AbortError") return;
      mapApi?.renderRoute([]);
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

  function renderDayTabs() {
    dayBar.innerHTML = "";
    const dayCount = getDayCount();
    if (activeDay > dayCount) activeDay = dayCount;

    const tabsWrap = document.createElement("div");
    tabsWrap.className = "day-tabs";

    for (let d = 1; d <= dayCount; d++) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = d === activeDay ? "day-tab active" : "day-tab";
      const count = getDayStops(d).length;
      btn.textContent = count > 0 ? `Day ${d} (${count})` : `Day ${d}`;
      btn.addEventListener("click", () => {
        if (activeDay === d) return;
        activeDay = d;
        syncDayView();
      });
      tabsWrap.appendChild(btn);
    }

    const addDayBtn = document.createElement("button");
    addDayBtn.type = "button";
    addDayBtn.className = "day-tab add-day-btn";
    addDayBtn.textContent = "+ Day";
    addDayBtn.addEventListener("click", () => {
      pendingSelectNewDay = true;
      sync?.sendOp({ type: "addDay" });
    });
    tabsWrap.appendChild(addDayBtn);

    const dayActions = document.createElement("div");
    dayActions.className = "day-actions";

    const currentDayNote = currentTrip.dayNotes?.[activeDay] ?? "";
    const sortTimeBtn = document.createElement("button");
    sortTimeBtn.type = "button";
    sortTimeBtn.className = "day-note-toggle";
    sortTimeBtn.textContent = "Sort by time";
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
        (s.day ?? 1) === activeDay ? (sortedDay[cursor++] ?? s) : s,
      );
      sync?.sendOp({ type: "replaceTrip", stops: nextStops });
    });

    const noteToggleBtn = document.createElement("button");
    noteToggleBtn.type = "button";
    noteToggleBtn.className = [
      "day-note-toggle",
      dayNoteOpen ? "active" : "",
      currentDayNote ? "has-note" : "",
    ]
      .filter(Boolean)
      .join(" ");
    noteToggleBtn.textContent = currentDayNote ? "Day note •" : "Day note";
    noteToggleBtn.addEventListener("click", () => {
      dayNoteOpen = !dayNoteOpen;
      renderDayNoteDrawer();
      noteToggleBtn.classList.toggle("active", dayNoteOpen);
    });

    const delDayBtn = document.createElement("button");
    delDayBtn.type = "button";
    delDayBtn.className = "day-delete-btn danger";
    delDayBtn.textContent = `Delete Day ${activeDay}`;
    delDayBtn.addEventListener("click", async () => {
      const dayToDelete = activeDay;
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

    dayActions.append(sortTimeBtn, noteToggleBtn, delDayBtn);
    dayBar.append(tabsWrap, dayActions);
    renderDayNoteDrawer();
  }

  function renderDayNoteDrawer() {
    dayNoteDrawer.innerHTML = "";
    if (!dayNoteOpen) {
      dayNoteDrawer.style.display = "none";
      return;
    }
    dayNoteDrawer.style.display = "flex";
    const header = document.createElement("div");
    header.className = "day-note-header";
    const label = document.createElement("strong");
    label.textContent = `Day ${activeDay} note`;
    const closeBtn = document.createElement("button");
    closeBtn.type = "button";
    closeBtn.className = "day-note-close";
    closeBtn.textContent = "Close";
    closeBtn.addEventListener("click", () => {
      dayNoteOpen = false;
      renderDayTabs();
    });
    header.append(label, closeBtn);

    const textarea = document.createElement("textarea");
    textarea.rows = 3;
    textarea.placeholder = `Notes for all of Day ${activeDay} (hotel, flights, reminders)...`;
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

  function syncDayView() {
    renderDayTabs();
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
      empty.textContent = `No stops on Day ${activeDay} yet. Paste a Google Maps link or search above.`;
      stopListEl.appendChild(empty);
      return;
    }

    dayStops.forEach((stop, idx) => {
      const card = document.createElement("div");
      card.className = "stop-card";
      card.dataset.stopId = stop.id;
      if (stop.id === activeStopId) card.classList.add("active");
      if (stop.id === highlightedStopId) card.classList.add("remote-highlight");

      const head = document.createElement("div");
      head.className = "stop-head";

      const handle = document.createElement("span");
      handle.className = "drag-handle";
      handle.textContent = "::";
      handle.title = "Drag to reorder";

      const num = document.createElement("span");
      num.className = "stop-num";
      num.textContent = String(idx + 1);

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
      timeInput.type = "time";
      timeInput.className = "stop-time-input";
      timeInput.title = "Optional start time";
      timeInput.value = stop.time ?? "";
      timeInput.addEventListener("change", () => {
        if (timeInput.value !== (stop.time ?? "")) {
          sync?.sendOp({ type: "updateStop", stopId: stop.id, patch: { time: timeInput.value } });
        }
      });

      const daySelect = document.createElement("select");
      daySelect.className = "stop-day-select";
      daySelect.title = "Move to day";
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

      head.append(handle, num, nameInput, timeInput, daySelect);
      card.appendChild(head);

      const photoStrip = document.createElement("div");
      photoStrip.className = "stop-photos";
      card.appendChild(photoStrip);
      ensurePhotosLoaded(stop, photoStrip);

      const combinedNote = [stop.description.trim(), stop.note.trim()].filter(Boolean).join("\n");
      const noteInput = document.createElement("textarea");
      noteInput.rows = 2;
      noteInput.placeholder = "Notes, address, details...";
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
      upBtn.textContent = "Up";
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
      downBtn.textContent = "Down";
      downBtn.disabled = idx === dayStops.length - 1;
      downBtn.addEventListener("click", (e) => {
        e.stopPropagation();
        const next = dayStops[idx + 1];
        if (next) sync?.sendOp({ type: "moveStop", stopId: stop.id, afterId: next.id });
      });

      const focusBtn = document.createElement("button");
      focusBtn.textContent = "Pin";
      focusBtn.disabled = stop.lat === null;
      focusBtn.addEventListener("click", (e) => {
        e.stopPropagation();
        activeStopId = stop.id;
        if (!mapVisible) {
          setMapVisible(true, stop.id);
        } else {
          if (window.matchMedia("(max-width: 768px)").matches) {
            setMapVisible(true, stop.id);
          } else {
            mapApi?.focusStop(stop.id);
          }
        }
      });

      const delBtn = document.createElement("button");
      delBtn.className = "danger";
      delBtn.textContent = "Remove";
      delBtn.addEventListener("click", (e) => {
        e.stopPropagation();
        sync?.sendOp({ type: "removeStop", stopId: stop.id });
      });

      const mapsLink = createMapsLinkElement(stop);

      actions.append(mapsLink, upBtn, downBtn, focusBtn, delBtn);
      card.append(noteInput, actions);
      stopListEl.appendChild(card);
    });
  }

  function applyState(trip: Trip, history: HistoryEntry[]) {
    currentTrip = trip;
    historyList = history;
    undoBtn.disabled = historyList.length === 0;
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
      presenceBadge.textContent = count === 1 ? "1 person here" : `${count} people here`;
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
