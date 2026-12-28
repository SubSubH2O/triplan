import "./styles.css";
import Sortable from "sortablejs";
import { extractGoogleMapsUrl } from "../parser/extract-url.js";
import type { GeoResult, RouteResult } from "../providers/types.js";
import { CATEGORY_TAGS, isBackupStop, type Operation, type Stop, type Trip } from "../shared/types.js";
import { createIcon } from "./icons.js";
import { createTripMap, type TripMap } from "./map.js";
import { createMapsLinkElement } from "./maps-link-el.js";
import { applyOpLocally } from "./optimistic.js";
import {
  buildExportPrompt,
  buildMergedReplaceOp,
  computePlanDiff,
  parseImportedPlan,
  type GeocodedPin,
  type PlanChangeKind,
  type PlanDiff,
  type PlanPayload,
} from "./plan-transfer.js";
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

const DAY_COLORS = ["#ffffff", "#d4d4d8", "#a1a1aa", "#e4e4e7", "#cbd5e1", "#f4f4f5"];

const GOOGLE_MAPS_HOSTS = new Set([
  "maps.app.goo.gl",
  "goo.gl",
  "share.google",
  "www.google.com",
  "google.com",
  "maps.google.com",
]);

function isSafeHttpUrl(urlStr: string): boolean {
  try {
    const u = new URL(urlStr);
    return u.protocol === "https:" || u.protocol === "http:";
  } catch {
    return false;
  }
}

function isGoogleMapsUrl(urlStr: string): boolean {
  try {
    const u = new URL(urlStr);
    return (u.protocol === "https:" || u.protocol === "http:") && GOOGLE_MAPS_HOSTS.has(u.hostname.toLowerCase());
  } catch {
    return false;
  }
}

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
    const prevFocused = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const backdrop = document.createElement("div");
    backdrop.className = "modal-backdrop";
    const modal = document.createElement("div");
    modal.className = "modal";
    modal.setAttribute("role", "dialog");
    modal.setAttribute("aria-modal", "true");
    const p = document.createElement("p");
    p.textContent = message;
    modal.appendChild(p);

    const buttons: HTMLButtonElement[] = [];

    const close = (value: string) => {
      document.removeEventListener("keydown", onKeyDown);
      backdrop.remove();
      prevFocused?.focus();
      resolve(value);
    };

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        const cancelAct = actions.find((a) => a.value === "cancel" || a.value === "skip");
        close(cancelAct ? cancelAct.value : "cancel");
        return;
      }
      if (e.key === "Tab" && buttons.length > 0) {
        const idx = buttons.indexOf(document.activeElement as HTMLButtonElement);
        e.preventDefault();
        const nextIdx = e.shiftKey
          ? (idx <= 0 ? buttons.length - 1 : idx - 1)
          : (idx + 1) % buttons.length;
        buttons[nextIdx]?.focus();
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
      buttons.push(btn);
      row.appendChild(btn);
    }
    modal.appendChild(row);
    backdrop.appendChild(modal);
    document.body.appendChild(backdrop);
    buttons[0]?.focus();
  });
}

const appEl = document.getElementById("app") as HTMLElement;
let activeCleanup: (() => void) | null = null;

function renderHome(): void {
  activeCleanup?.();
  activeCleanup = null;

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
  desc.textContent =
    "Paste Google Maps links, organize days on a visual timeline and map, and share one link to plan together.";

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
      errEl.textContent = "Network error — please try again";
      btn.disabled = false;
    }
  });

  box.append(mark, title, desc, btn, errEl);
  shell.appendChild(box);
  appEl.appendChild(shell);
}

function renderTrip(tripId: string): void {
  activeCleanup?.();
  appEl.innerHTML = "";

  let currentTrip: Trip = { id: tripId, seq: 0, dayCount: 1, stops: [] };
  let historyList: HistoryEntry[] = [];
  let activeDay = 1;
  let dayNoteOpen = false;
  let showBackups = true;
  let thumbGeneration = 0;
  let selectedStopId: string | null = null;
  let renderedDetailStopId: string | null = null;
  let detailRefs: {
    stopId: string;
    idxPill: HTMLSpanElement | null;
    nameInput: HTMLInputElement;
    daySelect: HTMLSelectElement;
    timeInput: HTMLInputElement;
    plannedBtn: HTMLButtonElement;
    backupBtn: HTMLButtonElement;
    tagButtons: Map<string, HTMLButtonElement>;
    noteInput: HTMLTextAreaElement;
    upBtn: HTMLButtonElement;
    downBtn: HTMLButtonElement;
    pinBtn: HTMLButtonElement;
  } | null = null;
  let highlightedStopId: string | null = null;
  let highlightTimer: number | null = null;
  let mapResizeTimer: number | null = null;
  let undoInFlight = false;
  let lastRouteKey = "";
  const routeCache = new Map<string, RouteResult>();
  let routeDebounceTimer: number | null = null;
  let routeAbort: AbortController | null = null;
  let isDragging = false;
  let pendingRender = false;
  let mapApi: TripMap | null = null;
  let mapVisible = window.innerWidth > 900;
  let sync: SyncClient | null = null;
  let toastTimer: number | null = null;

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

  function getWhiteboardStops(day?: number): Stop[] {
    if (day === undefined || day === 0) {
      return currentTrip.stops.filter((s) => isWhiteboardStop(s));
    }
    return currentTrip.stops.filter((s) => {
      if (!isWhiteboardStop(s)) return false;
      const d = (s.day ?? 0) <= 0 ? 0 : (s.day ?? 0);
      return d === day;
    });
  }

  function getDayStops(day = activeDay): Stop[] {
    return currentTrip.stops.filter((s) => !isWhiteboardStop(s) && (s.day ?? 1) === day);
  }

  function getVisibleDayStops(day = activeDay): Stop[] {
    const stops = getDayStops(day);
    if (showBackups || day === 0) return stops;
    return stops.filter((s) => !isBackupStop(s));
  }

  function getStopNumber(stopId: string, dayStops = getDayStops()): number | null {
    let n = 0;
    for (const s of dayStops) {
      if (s.lat !== null && s.lng !== null && !isBackupStop(s)) {
        n++;
        if (s.id === stopId) return n;
      }
    }
    return null;
  }

  // Shell DOM
  const layout = document.createElement("div");
  layout.className = mapVisible ? "layout" : "layout map-hidden";

  const sidebar = document.createElement("aside");
  sidebar.className = mapVisible ? "sidebar sheet-peek" : "sidebar";

  const sheetHandle = document.createElement("div");
  sheetHandle.className = "sheet-handle";
  sheetHandle.title = "Drag or tap to resize";
  const sheetPill = document.createElement("span");
  sheetPill.className = "sheet-handle-pill";
  sheetHandle.appendChild(sheetPill);
  sidebar.appendChild(sheetHandle);

  const SIDEBAR_OFFSET_PX = 534;
  const DETAIL_OFFSET_PX = 370;

  function getSidebarPaddingLeft(): number {
    return window.innerWidth > 900 && mapVisible ? SIDEBAR_OFFSET_PX : 0;
  }

  function getFocusOffsetLeft(): number {
    if (window.innerWidth <= 900 || !mapVisible) return 0;
    return selectedStopId ? SIDEBAR_OFFSET_PX + DETAIL_OFFSET_PX : SIDEBAR_OFFSET_PX;
  }

  // Quiet Utility Row + Hero Editorial Trip Header
  const utilityBar = document.createElement("header");
  utilityBar.className = "utility-bar";

  const brandGroup = document.createElement("div");
  brandGroup.className = "brand-group";
  const brandMark = document.createElement("span");
  brandMark.className = "brand-mark";
  brandMark.appendChild(createIcon("route", 14));
  const brandName = document.createElement("span");
  brandName.className = "brand-name";
  brandName.textContent = "Triplan";

  const presenceBadge = document.createElement("span");
  presenceBadge.className = "badge";
  presenceBadge.setAttribute("role", "status");
  presenceBadge.setAttribute("aria-atomic", "true");
  presenceBadge.setAttribute("aria-label", "1 online");
  presenceBadge.title = "1 online";
  const presenceDot = document.createElement("span");
  presenceDot.className = "live-dot";
  const presenceText = document.createElement("span");
  presenceText.textContent = "1";
  presenceBadge.append(presenceDot, presenceText);

  brandGroup.append(brandMark, brandName, presenceBadge);

  const topActions = document.createElement("div");
  topActions.className = "topbar-actions";

  function triggerUndo() {
    if (undoInFlight) return;
    const latest = historyList[0];
    if (!latest) return;
    if (sync?.sendOp({ type: "undo", targetSeq: latest.seq })) {
      undoInFlight = true;
      undoBtn.disabled = true;
    }
  }

  const undoBtn = document.createElement("button");
  undoBtn.type = "button";
  undoBtn.className = "bar-btn icon-only ghost";
  undoBtn.title = "Undo last change (Cmd/Ctrl+Z)";
  undoBtn.setAttribute("aria-label", "Undo last change");
  undoBtn.append(createIcon("undo", 15));
  undoBtn.disabled = true;
  undoBtn.addEventListener("click", triggerUndo);

  const mapToggleBtn = document.createElement("button");
  mapToggleBtn.type = "button";
  mapToggleBtn.className = "bar-btn icon-only ghost desktop-map-toggle";

  const transferBtn = document.createElement("button");
  transferBtn.type = "button";
  transferBtn.className = "bar-btn ghost transfer-trigger-btn";
  transferBtn.title = "Export or import itinerary";
  transferBtn.setAttribute("aria-label", "Export or import itinerary");
  const transferLabel = document.createElement("span");
  transferLabel.className = "transfer-trigger-label";
  transferLabel.textContent = "Export";
  transferBtn.append(createIcon("transfer", 14), transferLabel);
  transferBtn.addEventListener("click", () => {
    openTransferModal("export");
  });

  const copyBtn = document.createElement("button");
  copyBtn.type = "button";
  copyBtn.className = "bar-btn share-pill";
  copyBtn.append(createIcon("share", 13), document.createTextNode(" Share"));
  copyBtn.addEventListener("click", async () => {
    try {
      await navigator.clipboard.writeText(location.href);
      copyBtn.replaceChildren(createIcon("check", 13), document.createTextNode(" Copied"));
      showToast("Share link copied to clipboard");
      setTimeout(() => {
        copyBtn.replaceChildren(createIcon("share", 13), document.createTextNode(" Share"));
      }, 1600);
    } catch {
      showToast("Could not copy link — copy it from the address bar", true);
    }
  });

  const deleteTripBtn = document.createElement("button");
  deleteTripBtn.type = "button";
  deleteTripBtn.className = "bar-btn icon-only ghost danger-ghost";
  deleteTripBtn.title = "Delete trip";
  deleteTripBtn.setAttribute("aria-label", "Delete trip");
  deleteTripBtn.append(createIcon("trash", 15));
  deleteTripBtn.addEventListener("click", async () => {
    const choice = await showChoiceModal("Delete this trip permanently for everyone?", [
      { label: "Delete trip", className: "danger", value: "delete" },
      { label: "Cancel", value: "cancel" },
    ]);
    if (choice !== "delete") return;
    try {
      const res = await fetch(`/api/trips/${encodeURIComponent(tripId)}`, { method: "DELETE" });
      if (!res.ok) {
        showToast("Failed to delete trip", true);
        return;
      }
      sync?.close();
      history.pushState(null, "", "/");
      renderHome();
    } catch {
      showToast("Network error while deleting trip", true);
    }
  });

  topActions.append(undoBtn, mapToggleBtn, transferBtn, copyBtn, deleteTripBtn);
  utilityBar.append(brandGroup, topActions);

  // Hero Trip Title & Date Strip
  const tripHero = document.createElement("div");
  tripHero.className = "trip-hero";

  const tripTitleInput = document.createElement("input");
  tripTitleInput.type = "text";
  tripTitleInput.className = "trip-title-input";
  tripTitleInput.placeholder = "Untitled trip";
  tripTitleInput.setAttribute("aria-label", "Trip title");
  tripTitleInput.addEventListener("change", () => {
    const next = tripTitleInput.value.trim();
    if (next !== (currentTrip.title ?? "")) {
      dispatchOp({ type: "setTripMeta", title: next });
    }
  });

  const tripMetaStrip = document.createElement("div");
  tripMetaStrip.className = "trip-meta-strip";

  const dateWrap = document.createElement("div");
  dateWrap.className = "trip-date-pill";
  dateWrap.appendChild(createIcon("calendar", 12));
  const startDateInput = document.createElement("input");
  startDateInput.type = "date";
  startDateInput.className = "trip-date-input";
  startDateInput.title = "Trip start date";
  startDateInput.setAttribute("aria-label", "Trip start date");
  startDateInput.addEventListener("change", () => {
    if (startDateInput.value !== (currentTrip.startDate ?? "")) {
      dispatchOp({ type: "setTripMeta", startDate: startDateInput.value });
    }
  });
  dateWrap.appendChild(startDateInput);

  // Inline route summary pill inside meta strip (no separate colored banner bar)
  const routeBar = document.createElement("div");
  routeBar.className = "route-pill";
  routeBar.style.display = "none";

  tripMetaStrip.append(dateWrap, routeBar);
  tripHero.append(tripTitleInput, tripMetaStrip);

  function openTransferModal(initialTab: "export" | "import") {
    const prevFocused = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const backdrop = document.createElement("div");
    backdrop.className = "modal-backdrop";

    const modal = document.createElement("div");
    modal.className = "modal transfer-modal";
    modal.setAttribute("role", "dialog");
    modal.setAttribute("aria-modal", "true");
    modal.setAttribute("aria-label", "Export and Import plan");

    let activeTab: "export" | "import" = initialTab;
    let parsedPlan: PlanPayload | null = null;
    let currentDiff: PlanDiff | null = null;
    let selectedKeys = new Set<string>();
    let editingRaw = true;
    let isApplying = false;
    let applyAbort: AbortController | null = null;
    let copyResetTimer: number | null = null;

    const close = () => {
      applyAbort?.abort();
      if (copyResetTimer !== null) window.clearTimeout(copyResetTimer);
      document.removeEventListener("keydown", onKeyDown);
      backdrop.remove();
      prevFocused?.focus();
    };

    const getFocusable = (): HTMLElement[] =>
      Array.from(
        modal.querySelectorAll<HTMLElement>(
          'button:not(:disabled), [href], input:not(:disabled), textarea:not(:disabled), summary, [tabindex]:not([tabindex="-1"])',
        ),
      ).filter((el) => el.offsetParent !== null);

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        close();
        return;
      }
      if (e.key === "Tab") {
        const focusable = getFocusable();
        if (focusable.length === 0) return;
        const first = focusable[0];
        const last = focusable[focusable.length - 1];
        if (!first || !last) return;
        if (e.shiftKey && document.activeElement === first) {
          e.preventDefault();
          last.focus();
        } else if (!e.shiftKey && document.activeElement === last) {
          e.preventDefault();
          first.focus();
        }
      }
    };
    document.addEventListener("keydown", onKeyDown);

    backdrop.addEventListener("click", (e) => {
      if (e.target === backdrop) close();
    });

    // Header: Segmented Export | Import tabs + Close
    const header = document.createElement("div");
    header.className = "transfer-header";

    const tabs = document.createElement("div");
    tabs.className = "transfer-tabs";
    tabs.setAttribute("role", "tablist");

    const exportTabBtn = document.createElement("button");
    exportTabBtn.type = "button";
    exportTabBtn.className = "transfer-tab";
    exportTabBtn.setAttribute("role", "tab");
    exportTabBtn.textContent = "Export";

    const importTabBtn = document.createElement("button");
    importTabBtn.type = "button";
    importTabBtn.className = "transfer-tab";
    importTabBtn.setAttribute("role", "tab");
    importTabBtn.textContent = "Import";

    tabs.append(exportTabBtn, importTabBtn);

    const closeBtn = document.createElement("button");
    closeBtn.type = "button";
    closeBtn.className = "icon-btn ghost";
    closeBtn.setAttribute("aria-label", "Close");
    closeBtn.appendChild(createIcon("close", 15));
    closeBtn.addEventListener("click", close);

    header.append(tabs, closeBtn);

    // Export Panel
    const exportPanel = document.createElement("div");
    exportPanel.className = "transfer-panel";
    exportPanel.setAttribute("role", "tabpanel");

    const exportDesc = document.createElement("p");
    exportDesc.className = "transfer-desc";
    exportDesc.textContent =
      "Copy your itinerary to reorganize or plan in another app, then paste the updated plan into Import.";

    const exportText = buildExportPrompt(currentTrip);

    const copyPlanBtn = document.createElement("button");
    copyPlanBtn.type = "button";
    copyPlanBtn.className = "primary transfer-copy-btn";
    copyPlanBtn.append(createIcon("copy", 15), document.createTextNode("Copy plan"));
    copyPlanBtn.addEventListener("click", async () => {
      try {
        await navigator.clipboard.writeText(exportText);
        copyPlanBtn.replaceChildren(createIcon("check", 15), document.createTextNode("Copied"));
        showToast("Plan copied to clipboard");
        if (copyResetTimer !== null) window.clearTimeout(copyResetTimer);
        copyResetTimer = window.setTimeout(() => {
          copyPlanBtn.replaceChildren(createIcon("copy", 15), document.createTextNode("Copy plan"));
        }, 1800);
      } catch {
        showToast("Could not copy automatically — open Preview to copy manually", true);
      }
    });

    const previewDetails = document.createElement("details");
    previewDetails.className = "transfer-preview";
    const previewSummary = document.createElement("summary");
    previewSummary.textContent = "Preview text";
    const previewPre = document.createElement("pre");
    previewPre.className = "transfer-preview-code";
    previewPre.textContent = exportText;
    previewDetails.append(previewSummary, previewPre);

    exportPanel.append(exportDesc, copyPlanBtn, previewDetails);

    // Import Panel
    const importPanel = document.createElement("div");
    importPanel.className = "transfer-panel";
    importPanel.setAttribute("role", "tabpanel");

    const pasteWrap = document.createElement("div");
    pasteWrap.className = "transfer-paste-wrap";

    const pasteArea = document.createElement("textarea");
    pasteArea.className = "transfer-textarea";
    pasteArea.placeholder = "Paste an updated plan here…";
    pasteArea.rows = 7;
    pasteArea.setAttribute("aria-label", "Paste plan to import");

    const errorAlert = document.createElement("div");
    errorAlert.className = "transfer-error";
    errorAlert.setAttribute("role", "alert");
    errorAlert.style.display = "none";

    pasteWrap.append(pasteArea, errorAlert);

    const parsedBar = document.createElement("div");
    parsedBar.className = "transfer-parsed-bar";
    parsedBar.style.display = "none";

    const parsedStatus = document.createElement("span");
    parsedStatus.className = "transfer-parsed-status";

    const editRawBtn = document.createElement("button");
    editRawBtn.type = "button";
    editRawBtn.className = "transfer-link-btn";
    editRawBtn.textContent = "Edit pasted text";
    editRawBtn.addEventListener("click", () => {
      editingRaw = true;
      renderImportView();
      pasteArea.focus();
    });

    parsedBar.append(parsedStatus, editRawBtn);

    const staleBanner = document.createElement("div");
    staleBanner.className = "transfer-warning";
    staleBanner.setAttribute("role", "status");
    staleBanner.textContent =
      "This trip was edited since you exported — review changes carefully before applying.";
    staleBanner.style.display = "none";

    const diffSummaryBar = document.createElement("div");
    diffSummaryBar.className = "transfer-diff-summary";
    diffSummaryBar.style.display = "none";

    const diffList = document.createElement("div");
    diffList.className = "transfer-diff-list";
    diffList.style.display = "none";

    const importFooter = document.createElement("div");
    importFooter.className = "transfer-footer";

    const undoHint = document.createElement("span");
    undoHint.className = "transfer-undo-hint";
    undoHint.textContent = "Undo reverts everything in 1 click";

    const footerActions = document.createElement("div");
    footerActions.className = "transfer-footer-actions";

    const cancelImportBtn = document.createElement("button");
    cancelImportBtn.type = "button";
    cancelImportBtn.className = "bar-btn ghost";
    cancelImportBtn.textContent = "Cancel";
    cancelImportBtn.addEventListener("click", close);

    const applyBtn = document.createElement("button");
    applyBtn.type = "button";
    applyBtn.className = "primary transfer-apply-btn";
    applyBtn.textContent = "Apply changes";
    applyBtn.disabled = true;

    footerActions.append(cancelImportBtn, applyBtn);
    importFooter.append(undoHint, footerActions);

    importPanel.append(pasteWrap, parsedBar, staleBanner, diffSummaryBar, diffList, importFooter);

    const BADGE_LABEL: Record<PlanChangeKind, string> = {
      add: "Added",
      update: "Edited",
      move: "Moved",
      reorder: "Order",
      remove: "Removed",
    };

    const BADGE_CLASS: Record<PlanChangeKind, string> = {
      add: "diff-badge-add",
      update: "diff-badge-edit",
      move: "diff-badge-edit",
      reorder: "diff-badge-edit",
      remove: "diff-badge-remove",
    };

    const updateApplyButton = () => {
      if (isApplying) return;
      const count = selectedKeys.size;
      applyBtn.disabled = !currentDiff || count === 0;
      applyBtn.textContent = count === 0 ? "Apply changes" : `Apply ${count} ${count === 1 ? "change" : "changes"}`;
    };

    const renderImportView = () => {
      if (!parsedPlan || !currentDiff) {
        pasteWrap.style.display = "flex";
        parsedBar.style.display = "none";
        staleBanner.style.display = "none";
        diffSummaryBar.style.display = "none";
        diffList.style.display = "none";
        updateApplyButton();
        return;
      }

      pasteWrap.style.display = editingRaw ? "flex" : "none";
      parsedBar.style.display = editingRaw ? "none" : "flex";
      const totalChanges = currentDiff.items.length;
      parsedStatus.textContent =
        totalChanges === 0
          ? "Plan matches your current trip"
          : `Ready to review (${totalChanges} ${totalChanges === 1 ? "change" : "changes"})`;

      staleBanner.style.display = currentDiff.stale ? "block" : "none";

      // Summary strip
      diffSummaryBar.replaceChildren();
      if (totalChanges > 0) {
        diffSummaryBar.style.display = "flex";
        const pillsWrap = document.createElement("div");
        pillsWrap.className = "transfer-summary-pills";

        const added = currentDiff.counts.add;
        const edited = currentDiff.counts.update + currentDiff.counts.move + currentDiff.counts.reorder;
        const removed = currentDiff.counts.remove;

        if (added > 0) {
          const pill = document.createElement("span");
          pill.className = "diff-pill diff-badge-add";
          pill.textContent = `+${added} added`;
          pillsWrap.appendChild(pill);
        }
        if (edited > 0) {
          const pill = document.createElement("span");
          pill.className = "diff-pill diff-badge-edit";
          pill.textContent = `~${edited} updated`;
          pillsWrap.appendChild(pill);
        }
        if (removed > 0) {
          const pill = document.createElement("span");
          pill.className = "diff-pill diff-badge-remove";
          pill.textContent = `-${removed} removed`;
          pillsWrap.appendChild(pill);
        }

        const toggleAllBtn = document.createElement("button");
        toggleAllBtn.type = "button";
        toggleAllBtn.className = "transfer-link-btn";
        const allSelected = selectedKeys.size === totalChanges;
        toggleAllBtn.textContent = allSelected ? "Deselect all" : "Select all";
        toggleAllBtn.addEventListener("click", () => {
          if (!currentDiff) return;
          if (selectedKeys.size === currentDiff.items.length) {
            selectedKeys.clear();
          } else {
            selectedKeys = new Set(currentDiff.items.map((i) => i.key));
          }
          renderImportView();
        });

        diffSummaryBar.append(pillsWrap, toggleAllBtn);
      } else {
        diffSummaryBar.style.display = "none";
      }

      // Grouped diff list
      diffList.replaceChildren();
      diffList.style.display = "flex";

      if (totalChanges === 0) {
        const empty = document.createElement("div");
        empty.className = "transfer-diff-empty";
        empty.textContent = "No changes detected — this plan already matches your current trip.";
        diffList.appendChild(empty);
      } else {
        for (const group of currentDiff.groups) {
          const section = document.createElement("div");
          section.className = "transfer-diff-group";

          const groupHead = document.createElement("div");
          groupHead.className = "transfer-diff-group-head";
          groupHead.textContent = group.label;
          section.appendChild(groupHead);

          for (const item of group.items) {
            const row = document.createElement("label");
            const checked = selectedKeys.has(item.key);
            row.className = `transfer-diff-row${item.kind === "remove" ? " is-remove" : ""}${checked ? "" : " is-unchecked"}`;

            const checkbox = document.createElement("input");
            checkbox.type = "checkbox";
            checkbox.className = "transfer-diff-check";
            checkbox.checked = checked;
            checkbox.addEventListener("change", () => {
              if (checkbox.checked) selectedKeys.add(item.key);
              else selectedKeys.delete(item.key);
              row.classList.toggle("is-unchecked", !checkbox.checked);
              updateApplyButton();
            });

            const badge = document.createElement("span");
            badge.className = `diff-pill ${BADGE_CLASS[item.kind]}`;
            badge.textContent = BADGE_LABEL[item.kind];

            const textCol = document.createElement("span");
            textCol.className = "transfer-diff-text";
            const titleSpan = document.createElement("span");
            titleSpan.className = "transfer-diff-title";
            titleSpan.textContent = item.title;
            const detailSpan = document.createElement("span");
            detailSpan.className = "transfer-diff-detail";
            detailSpan.textContent = item.detail;
            textCol.append(titleSpan, detailSpan);

            row.append(checkbox, badge, textCol);
            section.appendChild(row);
          }

          diffList.appendChild(section);
        }
      }

      updateApplyButton();
    };

    const parseText = (collapseOnSuccess: boolean) => {
      const raw = pasteArea.value;
      if (!raw.trim()) {
        errorAlert.style.display = "none";
        errorAlert.textContent = "";
        parsedPlan = null;
        currentDiff = null;
        selectedKeys = new Set();
        editingRaw = true;
        renderImportView();
        return;
      }

      const result = parseImportedPlan(raw);
      if (!result.ok) {
        errorAlert.textContent = result.error;
        errorAlert.style.display = "block";
        parsedPlan = null;
        currentDiff = null;
        selectedKeys = new Set();
        renderImportView();
        return;
      }

      errorAlert.style.display = "none";
      errorAlert.textContent = "";
      parsedPlan = result.plan;
      currentDiff = computePlanDiff(currentTrip, result.plan);
      selectedKeys = new Set(currentDiff.items.map((i) => i.key));
      if (collapseOnSuccess) editingRaw = false;
      renderImportView();
    };

    pasteArea.addEventListener("input", () => parseText(false));
    pasteArea.addEventListener("paste", () => {
      window.setTimeout(() => parseText(true), 0);
    });

    applyBtn.addEventListener("click", async () => {
      if (!parsedPlan || !currentDiff || selectedKeys.size === 0 || isApplying) return;
      isApplying = true;
      applyAbort = new AbortController();
      applyBtn.disabled = true;
      applyBtn.setAttribute("aria-busy", "true");
      exportTabBtn.disabled = true;
      importTabBtn.disabled = true;

      const selectedCount = selectedKeys.size;
      const toGeocode = currentDiff.items.filter(
        (item) => selectedKeys.has(item.key) && Boolean(item.geocodeQuery),
      );
      const geocodedPins = new Map<string, GeocodedPin>();

      try {
        for (let i = 0; i < toGeocode.length; i++) {
          const item = toGeocode[i];
          if (!item || !item.geocodeQuery) continue;
          applyBtn.textContent = `Pinning places… ${i + 1} of ${toGeocode.length}`;
          try {
            const res = await fetch(`/api/geocode?q=${encodeURIComponent(item.geocodeQuery)}`, {
              signal: applyAbort.signal,
            });
            if (res.ok) {
              const data = (await res.json()) as { results?: GeoResult[] };
              const top = data.results?.[0];
              if (top) {
                geocodedPins.set(item.key, { lat: top.lat, lng: top.lng, approximate: false });
              }
            }
          } catch (err) {
            if (err instanceof DOMException && err.name === "AbortError") {
              return;
            }
          }
        }

        if (applyAbort.signal.aborted) return;

        const { op, unpinnedNewCount } = buildMergedReplaceOp(
          currentTrip,
          parsedPlan,
          currentDiff,
          selectedKeys,
          geocodedPins,
        );

        const sent = dispatchOp(op);
        close();
        if (sent) {
          if (unpinnedNewCount > 0) {
            showToast(
              `Applied ${selectedCount} ${selectedCount === 1 ? "change" : "changes"} — ${unpinnedNewCount} imported unpinned`,
            );
          } else {
            showToast(`Applied ${selectedCount} ${selectedCount === 1 ? "change" : "changes"}`);
          }
        }
      } finally {
        isApplying = false;
        applyBtn.removeAttribute("aria-busy");
        exportTabBtn.disabled = false;
        importTabBtn.disabled = false;
      }
    });

    const setTab = (tab: "export" | "import") => {
      activeTab = tab;
      exportTabBtn.classList.toggle("active", tab === "export");
      importTabBtn.classList.toggle("active", tab === "import");
      exportTabBtn.setAttribute("aria-selected", String(tab === "export"));
      importTabBtn.setAttribute("aria-selected", String(tab === "import"));
      exportPanel.style.display = tab === "export" ? "flex" : "none";
      importPanel.style.display = tab === "import" ? "flex" : "none";
      if (tab === "import") {
        renderImportView();
        if (editingRaw) pasteArea.focus();
      } else {
        copyPlanBtn.focus();
      }
    };

    exportTabBtn.addEventListener("click", () => setTab("export"));
    importTabBtn.addEventListener("click", () => setTab("import"));

    modal.append(header, exportPanel, importPanel);
    backdrop.appendChild(modal);
    document.body.appendChild(backdrop);
    setTab(activeTab);
  }

  // Quick Capture / Search Pill Command Bar
  const pasteBox = document.createElement("div");
  pasteBox.className = "paste-box";

  const capturePill = document.createElement("div");
  capturePill.className = "capture-pill";
  const searchIcon = createIcon("search", 15);
  searchIcon.classList.add("capture-icon");
  const linkInput = document.createElement("input");
  linkInput.type = "text";
  linkInput.placeholder = "Search a place or paste a Google Maps link…";
  linkInput.setAttribute("aria-label", "Add Google Maps link or search place");
  linkInput.setAttribute("autocomplete", "off");

  const addBtn = document.createElement("button");
  addBtn.type = "button";
  addBtn.className = "primary capture-add-btn";
  addBtn.textContent = "Add";
  capturePill.append(searchIcon, linkInput, addBtn);

  const statusEl = document.createElement("div");
  statusEl.className = "status-msg";

  const suggestionsEl = document.createElement("div");
  suggestionsEl.className = "search-suggestions";
  suggestionsEl.setAttribute("role", "listbox");
  suggestionsEl.style.display = "none";

  const manualRow = document.createElement("div");
  manualRow.className = "paste-row";
  manualRow.style.display = "none";
  const manualInput = document.createElement("input");
  manualInput.type = "text";
  manualInput.placeholder = "Search place name manually…";
  manualInput.setAttribute("aria-label", "Search place name manually");
  const manualBtn = document.createElement("button");
  manualBtn.type = "button";
  manualBtn.textContent = "Search";
  manualRow.append(manualInput, manualBtn);

  pasteBox.append(capturePill, suggestionsEl, manualRow, statusEl);

  // 2-sided chronological timeline scroll container
  const timelineScroll = document.createElement("div");
  timelineScroll.className = "timeline-scroll";
  const stopListEl = document.createElement("div");
  stopListEl.className = "stop-list timeline-list";

  function computeStopAfterId(movedId: string, newIdx: number): string | null {
    const orderedIds = Array.from(stopListEl.querySelectorAll<HTMLElement>(".timeline-row[data-stop-id]"))
      .map((el) => el.dataset.stopId)
      .filter((id): id is string => Boolean(id));
    if (newIdx > 0) {
      return orderedIds[newIdx - 1] ?? null;
    }
    const plannedStops = getDayStops().filter((s) => !isBackupStop(s));
    const firstPlanned = plannedStops.find((s) => s.id !== movedId);
    if (firstPlanned) {
      const globalIdx = currentTrip.stops.findIndex((s) => s.id === firstPlanned.id);
      return globalIdx > 0 ? (currentTrip.stops[globalIdx - 1]?.id ?? null) : null;
    }
    const dayStops = getDayStops();
    const firstDayStop = dayStops.find((s) => s.id !== movedId);
    if (firstDayStop) {
      const globalIdx = currentTrip.stops.findIndex((s) => s.id === firstDayStop.id);
      return globalIdx > 0 ? (currentTrip.stops[globalIdx - 1]?.id ?? null) : null;
    }
    return null;
  }

  const stopSortable = Sortable.create(stopListEl, {
    animation: 180,
    draggable: ".timeline-row:not(.ghost-row)",
    delay: 180,
    delayOnTouchOnly: true,
    touchStartThreshold: 6,
    ghostClass: "sortable-ghost",
    dragClass: "sortable-drag",
    onStart() {
      isDragging = true;
    },
    onEnd(evt) {
      isDragging = false;
      if (evt.from !== evt.to) return;
      const movedId = (evt.item as HTMLElement).dataset.stopId;
      if (movedId && evt.oldIndex !== evt.newIndex && activeDay !== 0) {
        const rows = Array.from(stopListEl.querySelectorAll<HTMLElement>(".timeline-row[data-stop-id]"));
        const idx = rows.findIndex((el) => el.dataset.stopId === movedId);
        if (idx !== -1) {
          dispatchOp({ type: "moveStop", stopId: movedId, afterId: computeStopAfterId(movedId, idx) });
        }
      }
      if (pendingRender) {
        pendingRender = false;
        renderStopList();
      }
    },
  });

  // Day Bar (full-width scrollable Swiss underlined tabs + pinned + Day button)
  const dayBar = document.createElement("div");
  dayBar.className = "day-bar";
  const dayTabsEl = document.createElement("div");
  dayTabsEl.className = "day-tabs";
  dayTabsEl.addEventListener(
    "wheel",
    (e) => {
      if (Math.abs(e.deltaY) > Math.abs(e.deltaX) && dayTabsEl.scrollWidth > dayTabsEl.clientWidth) {
        e.preventDefault();
        dayTabsEl.scrollLeft += e.deltaY;
      }
    },
    { passive: false },
  );
  const addDayBtn = document.createElement("button");
  addDayBtn.type = "button";
  addDayBtn.className = "day-tab add-day-btn";
  addDayBtn.title = "Add day";
  addDayBtn.append(createIcon("plus", 13), document.createTextNode("Day"));
  addDayBtn.addEventListener("click", () => {
    if (dispatchOp({ type: "addDay" })) {
      activeDay = getDayCount();
      lastRouteKey = "";
      if (selectedStopId) closeDetailSheet(false);
      syncDayView({ fitMap: true });
    }
  });
  dayBar.append(dayTabsEl, addDayBtn);

  // Day Subtitle + Day Actions (lives cleanly at the top of the scrollable timeline)
  const dayTitleRow = document.createElement("div");
  dayTitleRow.className = "day-title-row";
  const dayTitleInput = document.createElement("input");
  dayTitleInput.type = "text";
  dayTitleInput.className = "day-title-input";
  dayTitleInput.placeholder = "Name this day…";
  dayTitleInput.setAttribute("aria-label", "Day title");
  dayTitleInput.addEventListener("change", () => {
    if (activeDay < 1) return;
    const prev = currentTrip.dayTitles?.[activeDay] ?? "";
    if (dayTitleInput.value.trim() !== prev) {
      dispatchOp({ type: "setDayTitle", day: activeDay, title: dayTitleInput.value.trim() });
    }
  });
  const dayActionsEl = document.createElement("div");
  dayActionsEl.className = "day-actions";
  dayTitleRow.append(dayTitleInput, dayActionsEl);

  // Collapsible Day Note Drawer
  const dayNoteDrawer = document.createElement("div");
  dayNoteDrawer.className = "day-note-drawer";
  dayNoteDrawer.style.display = "none";

  // Timeline axis header (Places | Food & Dining)
  const timelineAxis = document.createElement("div");
  timelineAxis.className = "timeline-axis";
  const axisLeft = document.createElement("span");
  axisLeft.className = "timeline-axis-label left";
  axisLeft.textContent = "Places";
  const axisCenter = document.createElement("span");
  axisCenter.className = "timeline-axis-dot";
  axisCenter.setAttribute("aria-hidden", "true");
  const axisRight = document.createElement("span");
  axisRight.className = "timeline-axis-label right";
  axisRight.textContent = "Food & Dining";
  timelineAxis.append(axisLeft, axisCenter, axisRight);

  timelineScroll.append(dayTitleRow, dayNoteDrawer, timelineAxis, stopListEl);
  sidebar.append(utilityBar, tripHero, dayBar, pasteBox, timelineScroll);

  // Map Pane
  const mapPane = document.createElement("main");
  mapPane.className = "map-pane";
  const mapEl = document.createElement("div");
  mapEl.id = "map";
  const mapSummaryChip = document.createElement("div");
  mapSummaryChip.className = "map-summary-chip";
  mapSummaryChip.style.display = "none";
  mapPane.append(mapEl, mapSummaryChip);

  // Floating Google Maps–style Detail Sheet
  const detailSheet = document.createElement("aside");
  detailSheet.className = "detail-sheet";
  detailSheet.setAttribute("role", "dialog");
  detailSheet.setAttribute("aria-label", "Stop details");
  detailSheet.style.display = "none";

  // Floating Toast
  const toastEl = document.createElement("div");
  toastEl.className = "toast";
  toastEl.setAttribute("role", "status");
  toastEl.setAttribute("aria-live", "polite");
  toastEl.style.display = "none";

  // Mobile floating toggle
  const mobileToggleBtn = document.createElement("button");
  mobileToggleBtn.type = "button";
  mobileToggleBtn.className = "mobile-view-toggle";

  layout.append(sidebar, mapPane, detailSheet, mobileToggleBtn, toastEl);
  appEl.appendChild(layout);

  function showToast(text: string, isError = false) {
    if (toastTimer !== null) clearTimeout(toastTimer);
    toastEl.textContent = text;
    toastEl.className = isError ? "toast error" : "toast";
    toastEl.style.display = "block";
    toastTimer = window.setTimeout(() => {
      toastEl.className = "toast";
      toastEl.style.display = "none";
    }, 2600);
  }

  function setInlineError(text: string) {
    statusEl.textContent = text;
    statusEl.className = text ? "status-msg error" : "status-msg";
  }

  function updateMapToggleLabels(visible: boolean) {
    mapToggleBtn.replaceChildren(createIcon("map", 15));
    mapToggleBtn.classList.toggle("active", visible);
    mapToggleBtn.title = visible ? "Hide map" : "Show map";
    mapToggleBtn.setAttribute("aria-label", visible ? "Hide map" : "Show map");
    mapToggleBtn.setAttribute("aria-pressed", String(visible));
    mobileToggleBtn.replaceChildren(
      createIcon(visible ? "list" : "map", 15),
      document.createTextNode(visible ? " Itinerary" : " Map"),
    );
  }

  function ensureMapInitialized() {
    if (mapApi) return;
    mapApi = createTripMap(mapEl, {
      onSelectStop(stopId) {
        openDetailSheet(stopId, { focusSheet: true });
      },
      onHoverStop(stopId) {
        stopListEl.querySelectorAll(".map-hovered").forEach((el) => {
          el.classList.remove("map-hovered");
        });
        if (stopId) {
          stopListEl
            .querySelector(`[data-stop-id="${CSS.escape(stopId)}"]`)
            ?.classList.add("map-hovered");
        }
      },
      onMapClick() {
        if (selectedStopId && window.innerWidth > 900) {
          closeDetailSheet(true);
        }
      },
      onDragPin(stopId, lat, lng) {
        dispatchOp({ type: "updateStop", stopId, patch: { lat, lng, approximate: false } });
        showToast("Pin position updated");
      },
    });
  }

  function setMapVisible(visible: boolean, focusStopId?: string) {
    mapVisible = visible;
    layout.classList.toggle("map-hidden", !visible);
    sidebar.classList.toggle("sheet-peek", visible);
    updateMapToggleLabels(visible);

    if (visible) {
      ensureMapInitialized();
      const stops = getVisibleDayStops();
      mapApi?.renderStops(stops, { paddingLeftPx: getSidebarPaddingLeft() });
      mapApi?.setActiveStop(selectedStopId);
      refreshRoute(stops, { forceApply: true });
      if (mapResizeTimer !== null) clearTimeout(mapResizeTimer);
      mapResizeTimer = window.setTimeout(() => {
        mapResizeTimer = null;
        mapApi?.invalidateSize();
        if (focusStopId) {
          mapApi?.focusStop(focusStopId, { offsetLeftPx: getFocusOffsetLeft() });
        }
      }, 240);
    } else {
      if (mapResizeTimer !== null) {
        clearTimeout(mapResizeTimer);
        mapResizeTimer = null;
      }
      routeAbort?.abort();
      if (routeDebounceTimer !== null) {
        clearTimeout(routeDebounceTimer);
        routeDebounceTimer = null;
      }
      lastRouteKey = "";
      routeBar.style.display = "none";
      routeBar.innerHTML = "";
      mapSummaryChip.style.display = "none";
      renderStopList();
    }
  }

  mapToggleBtn.addEventListener("click", () => setMapVisible(!mapVisible));
  mobileToggleBtn.addEventListener("click", () => setMapVisible(!mapVisible));

  let sheetDragStartY: number | null = null;
  sheetHandle.addEventListener("pointerdown", (e) => {
    sheetDragStartY = e.clientY;
    try {
      sheetHandle.setPointerCapture(e.pointerId);
    } catch {
      // ignore if capture unsupported
    }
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
  sheetHandle.addEventListener("pointercancel", () => {
    sheetDragStartY = null;
  });

  updateMapToggleLabels(mapVisible);
  if (mapVisible) {
    ensureMapInitialized();
  }

  // Optimistic dispatcher (only mutates local state if WebSocket actually accepted the send)
  function dispatchOp(op: Operation): boolean {
    if (!sync?.sendOp(op)) return false;
    currentTrip = applyOpLocally(currentTrip, op);
    const dayCount = getDayCount();
    if (activeDay > dayCount) activeDay = dayCount;
    syncDayView({ preserveFocus: true });
    return true;
  }

  // Global keyboard & click handlers
  const onGlobalKeyDown = (e: KeyboardEvent) => {
    if (e.key === "Escape") {
      if (selectedStopId) {
        closeDetailSheet(true);
        return;
      }
    }
    const target = e.target as HTMLElement | null;
    const isTyping =
      target instanceof HTMLInputElement ||
      target instanceof HTMLTextAreaElement ||
      target instanceof HTMLSelectElement ||
      target?.isContentEditable;
    if (!isTyping && (e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "z" && !e.shiftKey) {
      if (historyList.length > 0 && !undoInFlight) {
        e.preventDefault();
        triggerUndo();
      }
    }
  };

  const onGlobalClick = (e: MouseEvent) => {
    const node = e.target as Node;
    if (suggestionsEl.style.display !== "none" && !pasteBox.contains(node)) {
      hideSuggestions();
    }
  };

  window.addEventListener("keydown", onGlobalKeyDown);
  document.addEventListener("click", onGlobalClick);

  // Search & Autocomplete
  let searchTimer: number | null = null;
  let searchAbort: AbortController | null = null;
  let activeSuggestionIdx = -1;

  function hideSuggestions() {
    if (searchTimer !== null) {
      clearTimeout(searchTimer);
      searchTimer = null;
    }
    searchAbort?.abort();
    searchAbort = null;
    suggestionsEl.innerHTML = "";
    suggestionsEl.style.display = "none";
    activeSuggestionIdx = -1;
  }

  activeCleanup = () => {
    window.removeEventListener("keydown", onGlobalKeyDown);
    document.removeEventListener("click", onGlobalClick);
    stopSortable.destroy();
    thumbGeneration++;
    if (searchTimer !== null) clearTimeout(searchTimer);
    if (routeDebounceTimer !== null) clearTimeout(routeDebounceTimer);
    if (toastTimer !== null) clearTimeout(toastTimer);
    if (mapResizeTimer !== null) clearTimeout(mapResizeTimer);
    if (highlightTimer !== null) clearTimeout(highlightTimer);
    searchAbort?.abort();
    routeAbort?.abort();
    mapApi?.destroy();
    sync?.close();
  };

  function updateSuggestionHighlight() {
    const items = Array.from(suggestionsEl.querySelectorAll<HTMLButtonElement>(".suggestion-item"));
    items.forEach((btn, idx) => {
      btn.classList.toggle("active", idx === activeSuggestionIdx);
      btn.setAttribute("aria-selected", String(idx === activeSuggestionIdx));
    });
    if (activeSuggestionIdx >= 0 && items[activeSuggestionIdx]) {
      items[activeSuggestionIdx]?.scrollIntoView({ block: "nearest" });
    }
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
    dispatchOp({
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
    setInlineError("");
    showToast(`Added "${clean}"`);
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
    dispatchOp({ type: "addStop", stop });
    linkInput.value = "";
    hideSuggestions();
    setInlineError("");
    showToast(`Added "${shortName}" — drag pin to adjust`);
  }

  linkInput.addEventListener("input", () => {
    if (searchTimer !== null) clearTimeout(searchTimer);
    searchAbort?.abort();
    activeSuggestionIdx = -1;

    const q = linkInput.value.trim();
    if (q.length < 2 || extractGoogleMapsUrl(q)) {
      hideSuggestions();
      return;
    }

    suggestionsEl.innerHTML = "";
    const loading = document.createElement("div");
    loading.className = "suggestion-loading";
    loading.textContent = "Searching places…";
    suggestionsEl.appendChild(loading);
    suggestionsEl.style.display = "flex";

    searchTimer = window.setTimeout(async () => {
      searchAbort = new AbortController();
      const results = await searchPlaces(q, searchAbort.signal);
      if (linkInput.value.trim() !== q) return;
      suggestionsEl.innerHTML = "";
      activeSuggestionIdx = -1;
      for (const item of results) {
        const btn = document.createElement("button");
        btn.type = "button";
        btn.className = "suggestion-item";
        btn.setAttribute("role", "option");
        btn.setAttribute("aria-selected", "false");
        btn.textContent = item.name;
        btn.addEventListener("click", () => addGeoResult(item));
        suggestionsEl.appendChild(btn);
      }
      const noPinBtn = document.createElement("button");
      noPinBtn.type = "button";
      noPinBtn.className = "suggestion-item unpinned-opt";
      noPinBtn.setAttribute("role", "option");
      noPinBtn.setAttribute("aria-selected", "false");
      noPinBtn.textContent = `+ Add "${q}" without map pin`;
      noPinBtn.addEventListener("click", () => addUnpinnedStop(q));
      suggestionsEl.appendChild(noPinBtn);
      suggestionsEl.style.display = "flex";
    }, 250);
  });

  async function resolveAndAdd(rawText: string) {
    if (addBtn.disabled) return;
    const trimmed = rawText.trim();
    if (!trimmed) return;
    hideSuggestions();
    manualRow.style.display = "none";
    setInlineError("");

    const extractedUrl = extractGoogleMapsUrl(trimmed);
    if (!extractedUrl) {
      addUnpinnedStop(trimmed);
      return;
    }

    if (!isGoogleMapsUrl(extractedUrl)) {
      addBtn.disabled = true;
      showToast("Fetching link preview…");
      try {
        const res = await fetch(`/api/link-preview?url=${encodeURIComponent(extractedUrl)}`);
        const data = (await res.json()) as LinkPreviewData & { error?: string };
        const fallbackTitle = new URL(extractedUrl).hostname.replace(/^www\./, "");
        const preview: LinkPreviewData =
          res.ok && data.title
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
        dispatchOp({ type: "addStop", stop });
        linkInput.value = "";
        showToast(activeDay === 0 ? "Saved link to Ideas" : `Saved link to Day ${activeDay}`);
      } catch {
        setInlineError("Could not load link preview. Check the URL and try again.");
      } finally {
        addBtn.disabled = false;
      }
      return;
    }

    addBtn.disabled = true;
    showToast("Resolving Maps link…");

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
        setInlineError(data.error ?? "Could not read link. Try searching by place name below.");
        manualInput.value = trimmed.startsWith("http") ? "" : trimmed;
        manualRow.style.display = "flex";
        return;
      }

      const sourceUrl = data.kind === "place" ? (extractGoogleMapsUrl(trimmed) ?? data.url) : undefined;
      // Parallel geocoding for multi-stop links missing coordinates
      const stopsToAdd: Stop[] = await Promise.all(
        data.stops.map(async (raw) => {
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
          return {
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
        }),
      );

      if (data.kind === "dir" && currentTrip.stops.length > 0) {
        const action = await showChoiceModal(
          `This link has ${stopsToAdd.length} stops. Replace the current trip or append to it?`,
          [
            { label: "Append", className: "primary", value: "append" },
            { label: "Replace trip", className: "danger", value: "replace" },
            { label: "Cancel", value: "cancel" },
          ],
        );
        if (action === "cancel") return;
        if (action === "replace") {
          dispatchOp({ type: "replaceTrip", stops: stopsToAdd });
          linkInput.value = "";
          showToast(`Replaced trip with ${stopsToAdd.length} stops`);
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
        dispatchOp({ type: "addStop", stop });
        added++;
      }

      linkInput.value = "";
      showToast(added > 0 ? `Added ${added} stop${added > 1 ? "s" : ""}` : "Skipped duplicate");
    } catch {
      setInlineError("Network error while resolving link. Please try again.");
    } finally {
      addBtn.disabled = false;
    }
  }

  addBtn.addEventListener("click", () => resolveAndAdd(linkInput.value));
  linkInput.addEventListener("keydown", (e) => {
    const items = Array.from(suggestionsEl.querySelectorAll<HTMLButtonElement>(".suggestion-item"));
    if (e.key === "ArrowDown" && suggestionsEl.style.display !== "none" && items.length > 0) {
      e.preventDefault();
      activeSuggestionIdx = (activeSuggestionIdx + 1) % items.length;
      updateSuggestionHighlight();
      return;
    }
    if (e.key === "ArrowUp" && suggestionsEl.style.display !== "none" && items.length > 0) {
      e.preventDefault();
      activeSuggestionIdx = activeSuggestionIdx <= 0 ? items.length - 1 : activeSuggestionIdx - 1;
      updateSuggestionHighlight();
      return;
    }
    if (e.key === "Enter") {
      if (activeSuggestionIdx >= 0 && items[activeSuggestionIdx]) {
        e.preventDefault();
        items[activeSuggestionIdx]?.click();
        return;
      }
      resolveAndAdd(linkInput.value);
      return;
    }
    if (e.key === "Escape") {
      hideSuggestions();
    }
  });

  manualBtn.addEventListener("click", async () => {
    const q = manualInput.value.trim();
    if (!q) return;
    manualBtn.disabled = true;
    const geo = await geocodeName(q);
    manualBtn.disabled = false;
    if (!geo) {
      setInlineError("No place found for that name. Try a city or landmark.");
      return;
    }
    dispatchOp({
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
    setInlineError("");
    showToast(`Added "${q}" — drag pin to adjust`);
  });

  // Smart Route Caching & Diffing
  function getRouteKey(stops: Stop[]): string {
    return stops
      .filter((s): s is Stop & { lat: number; lng: number } => s.lat !== null && s.lng !== null)
      .map((s) => `${s.lat.toFixed(5)},${s.lng.toFixed(5)}`)
      .join("|");
  }

  function applyRouteData(data: RouteResult, stops: Stop[]) {
    mapApi?.renderRoute(data.path);
    const mins = Math.round(data.durationSeconds / 60);
    routeBar.style.display = "flex";
    routeBar.innerHTML = "";
    const summary = document.createElement("span");
    summary.className = "route-summary-text";
    summary.append(createIcon("route", 12), document.createTextNode(`~${mins} min`));
    routeBar.append(summary);

    const dayLabel = activeDay === 0 ? "Ideas" : `Day ${activeDay}`;
    mapSummaryChip.textContent = `${dayLabel} · ${stops.length} stops · ~${mins} min`;
    mapSummaryChip.style.display = mapVisible ? "flex" : "none";
  }

  function refreshRoute(stops: Stop[], opts?: { forceApply?: boolean }) {
    const routed = stops.filter(
      (s): s is Stop & { lat: number; lng: number } =>
        s.lat !== null && s.lng !== null && !isBackupStop(s),
    );

    if (activeDay === 0 || routed.length < 2) {
      if (routeDebounceTimer !== null) {
        clearTimeout(routeDebounceTimer);
        routeDebounceTimer = null;
      }
      routeAbort?.abort();
      lastRouteKey = "";
      mapApi?.renderRoute([]);
      routeBar.style.display = "none";
      routeBar.innerHTML = "";
      if (stops.length > 0 && mapVisible) {
        mapSummaryChip.textContent =
          activeDay === 0
            ? `Ideas · ${stops.length} saved`
            : `Day ${activeDay} · ${stops.length} stop${stops.length === 1 ? "" : "s"}`;
        mapSummaryChip.style.display = "flex";
      } else {
        mapSummaryChip.style.display = "none";
      }
      return;
    }

    const key = getRouteKey(routed);
    if (!opts?.forceApply && key === lastRouteKey) {
      return;
    }
    lastRouteKey = key;

    const cached = routeCache.get(key);
    if (cached) {
      applyRouteData(cached, stops);
      return;
    }

    if (routeDebounceTimer !== null) clearTimeout(routeDebounceTimer);
    routeAbort?.abort();

    routeBar.style.display = "flex";
    routeBar.textContent = "Calculating driving route…";

    routeDebounceTimer = window.setTimeout(async () => {
      routeDebounceTimer = null;
      routeAbort = new AbortController();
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
          routeBar.textContent = data.error ?? "Route unavailable (pins kept)";
          return;
        }
        if (routeCache.size >= 50) {
          const oldestKey = routeCache.keys().next().value;
          if (oldestKey !== undefined) routeCache.delete(oldestKey);
        }
        routeCache.set(key, data);
        if (key === lastRouteKey) {
          applyRouteData(data, getDayStops());
        }
      } catch (err) {
        if ((err as { name?: string }).name === "AbortError") return;
        mapApi?.renderRoute([]);
        routeBar.textContent = "Routing unavailable (pins kept)";
      }
    }, 150);
  }

  // Photos & Link Previews
  function ensurePhotosLoaded(stop: Stop, heroEl: HTMLElement, mediaEl: HTMLElement) {
    const key = `${stop.name.toLowerCase()}|${stop.lat ?? ""}|${stop.lng ?? ""}`;
    const renderHero = (items: PlacePhoto[]) => {
      mediaEl.innerHTML = "";
      const list = items.slice(0, 3);
      if (list.length === 0) {
        mediaEl.style.display = "none";
        heroEl.classList.remove("has-photo");
        return;
      }
      heroEl.classList.add("has-photo");
      mediaEl.style.display = "block";
      let activeIdx = 0;

      const img = document.createElement("img");
      img.className = "detail-hero-img";
      const firstUrl = list[0]?.url ?? "";
      img.src = isSafeHttpUrl(firstUrl) ? firstUrl : "";
      img.alt = list[0]?.caption ?? stop.name;
      img.loading = "eager";
      mediaEl.appendChild(img);

      const scrim = document.createElement("div");
      scrim.className = "detail-hero-scrim";
      mediaEl.appendChild(scrim);

      if (list.length > 1) {
        const dots = document.createElement("div");
        dots.className = "detail-hero-dots";
        const dotBtns: HTMLButtonElement[] = [];

        const showPhoto = (nextIdx: number) => {
          activeIdx = (nextIdx + list.length) % list.length;
          const item = list[activeIdx];
          if (!item) return;
          img.src = item.url;
          img.alt = item.caption ?? stop.name;
          dotBtns.forEach((b, i) => b.classList.toggle("active", i === activeIdx));
        };

        img.style.cursor = "pointer";
        img.title = "Click for next photo";
        img.addEventListener("click", () => showPhoto(activeIdx + 1));

        list.forEach((_, i) => {
          const dot = document.createElement("button");
          dot.type = "button";
          dot.className = i === 0 ? "detail-hero-dot active" : "detail-hero-dot";
          dot.setAttribute("aria-label", `Photo ${i + 1} of ${list.length}`);
          dot.addEventListener("click", (e) => {
            e.stopPropagation();
            showPhoto(i);
          });
          dotBtns.push(dot);
          dots.appendChild(dot);
        });
        mediaEl.appendChild(dots);
      }
    };

    if (stop.previewImage) {
      renderHero([{ url: stop.previewImage, caption: stop.name }]);
      return;
    }
    if (stop.linkUrl || stop.lat === null || stop.lng === null) {
      mediaEl.style.display = "none";
      heroEl.classList.remove("has-photo");
      return;
    }

    const cached = photoCache.get(key);
    if (cached) {
      renderHero(cached);
      return;
    }
    mediaEl.style.display = "none";
    heroEl.classList.remove("has-photo");
    if (photoInflight.has(key)) return;
    photoInflight.add(key);

    const params = new URLSearchParams({ name: stop.name });
    params.set("lat", String(stop.lat));
    params.set("lng", String(stop.lng));
    fetch(`/api/photos?${params.toString()}`)
      .then((r) => (r.ok ? r.json() : { photos: [] }))
      .then((data: { photos?: PlacePhoto[] }) => {
        const list = Array.isArray(data.photos) ? data.photos : [];
        photoCache.set(key, list);
        if (selectedStopId === stop.id) renderHero(list);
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
      if (p.image && isSafeHttpUrl(p.image)) {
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

  // Day Tabs & Day Note Drawer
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

  function switchDay(nextDay: number) {
    if (activeDay === nextDay) return;
    activeDay = nextDay;
    lastRouteKey = "";
    if (selectedStopId) closeDetailSheet(false);
    syncDayView({ fitMap: true });
  }

  function renderDayTabs() {
    const prevScrollLeft = dayTabsEl.scrollLeft;
    dayTabsEl.innerHTML = "";
    dayActionsEl.innerHTML = "";
    const dayCount = getDayCount();
    if (activeDay > dayCount) activeDay = dayCount;

    let activeTabEl: HTMLButtonElement | null = null;

    const ideasBtn = document.createElement("button");
    ideasBtn.type = "button";
    ideasBtn.className = activeDay === 0 ? "day-tab active" : "day-tab";
    ideasBtn.textContent = formatDayTabLabel(0);
    ideasBtn.addEventListener("click", () => switchDay(0));
    if (activeDay === 0) activeTabEl = ideasBtn;
    dayTabsEl.appendChild(ideasBtn);

    for (let d = 1; d <= dayCount; d++) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = d === activeDay ? "day-tab active" : "day-tab";
      const dot = document.createElement("span");
      dot.className = "day-dot";
      dot.style.background = DAY_COLORS[(d - 1) % DAY_COLORS.length] ?? "#ffffff";
      btn.append(dot, document.createTextNode(formatDayTabLabel(d)));
      btn.addEventListener("click", () => switchDay(d));
      if (d === activeDay) activeTabEl = btn;
      dayTabsEl.appendChild(btn);
    }

    // Preserve horizontal scroll position and keep the selected day visible
    dayTabsEl.scrollLeft = prevScrollLeft;
    if (activeTabEl) {
      activeTabEl.scrollIntoView({ inline: "nearest", block: "nearest" });
    }

    const hasNote = Boolean(currentTrip.dayNotes?.[activeDay]?.trim());
    const noteToggleBtn = document.createElement("button");
    noteToggleBtn.type = "button";
    noteToggleBtn.className = dayNoteOpen ? "day-action-btn active" : "day-action-btn";
    noteToggleBtn.title = dayNoteOpen ? "Hide day note" : "Day note";
    noteToggleBtn.setAttribute("aria-expanded", String(dayNoteOpen));
    noteToggleBtn.style.display = activeDay === 0 ? "none" : "";
    noteToggleBtn.append(createIcon("note", 13), document.createTextNode("Note"));
    if (hasNote) {
      const indicator = document.createElement("span");
      indicator.className = "note-indicator-dot";
      indicator.setAttribute("aria-hidden", "true");
      noteToggleBtn.appendChild(indicator);
    }
    noteToggleBtn.addEventListener("click", () => {
      dayNoteOpen = !dayNoteOpen;
      renderDayTabs();
      renderDayNoteDrawer();
      if (dayNoteOpen) {
        dayNoteDrawer.querySelector("textarea")?.focus();
      }
    });

    const backupCount =
      activeDay > 0 ? getDayStops(activeDay).filter((s) => isBackupStop(s)).length : 0;
    const backupToggleBtn = document.createElement("button");
    backupToggleBtn.type = "button";
    backupToggleBtn.className = showBackups
      ? "day-action-btn backup-toggle-btn active"
      : "day-action-btn backup-toggle-btn";
    backupToggleBtn.style.display = backupCount > 0 ? "" : "none";
    backupToggleBtn.title = showBackups ? "Hide backup stops" : "Show backup stops";
    backupToggleBtn.setAttribute("aria-pressed", String(showBackups));
    backupToggleBtn.textContent = `Backups ${backupCount}`;
    backupToggleBtn.addEventListener("click", () => {
      showBackups = !showBackups;
      if (!showBackups && selectedStopId) {
        const selected = getDayStops(activeDay).find((s) => s.id === selectedStopId);
        if (selected && isBackupStop(selected)) {
          closeDetailSheet(false);
        }
      }
      syncDayView({ fitMap: false });
    });

    const delDayBtn = document.createElement("button");
    delDayBtn.type = "button";
    delDayBtn.className = "day-action-btn icon-only danger";
    delDayBtn.title = `Delete Day ${activeDay}`;
    delDayBtn.setAttribute("aria-label", `Delete Day ${activeDay}`);
    delDayBtn.style.display = activeDay === 0 ? "none" : "";
    delDayBtn.append(createIcon("trash", 13));
    delDayBtn.addEventListener("click", async () => {
      const dayToDelete = activeDay;
      if (dayToDelete < 1) return;
      const count = getDayStops(dayToDelete).length;
      const choice = await showChoiceModal(
        count > 0
          ? `Delete Day ${dayToDelete} and its ${count} stop${count === 1 ? "" : "s"}? You can undo right after.`
          : `Delete Day ${dayToDelete}? You can undo right after.`,
        [
          { label: `Delete Day ${dayToDelete}`, className: "danger", value: "confirm" },
          { label: "Cancel", value: "cancel" },
        ],
      );
      if (choice !== "confirm") return;
      if (selectedStopId) closeDetailSheet(false);
      if (activeDay > 1 && activeDay === getDayCount()) {
        activeDay -= 1;
      }
      dispatchOp({ type: "deleteDay", day: dayToDelete });
      showToast(`Deleted Day ${dayToDelete}`);
    });

    dayActionsEl.append(backupToggleBtn, noteToggleBtn, delDayBtn);

    if (activeDay >= 1) {
      dayTitleRow.style.display = "flex";
      dayTitleInput.style.display = "";
      if (document.activeElement !== dayTitleInput) {
        dayTitleInput.value = currentTrip.dayTitles?.[activeDay] ?? "";
      }
      dayTitleInput.placeholder = `Day ${activeDay} — add a subtitle…`;
      linkInput.placeholder = `Search a place or paste Maps link for Day ${activeDay}…`;
    } else {
      dayTitleInput.style.display = "none";
      dayTitleRow.style.display = "none";
      linkInput.placeholder = "Search a place or paste a link for Ideas…";
    }
  }

  function renderDayNoteDrawer(preserveFocus = false) {
    const active = document.activeElement;
    if (preserveFocus && active instanceof HTMLTextAreaElement && dayNoteDrawer.contains(active)) {
      return;
    }
    dayNoteDrawer.innerHTML = "";
    if (activeDay < 1 || !dayNoteOpen) {
      dayNoteDrawer.style.display = "none";
      return;
    }
    dayNoteDrawer.style.display = "flex";

    const textarea = document.createElement("textarea");
    textarea.id = "day-note-textarea";
    textarea.className = "day-note-input";
    textarea.setAttribute("aria-label", `Day ${activeDay} note`);
    textarea.rows = 1;
    textarea.placeholder = `Add a note for Day ${activeDay} (check-in, transit, reservations)…`;
    textarea.value = currentTrip.dayNotes?.[activeDay] ?? "";
    const fitDayNote = () => {
      textarea.style.height = "auto";
      textarea.style.height = `${Math.max(24, textarea.scrollHeight)}px`;
    };
    textarea.addEventListener("input", fitDayNote);
    requestAnimationFrame(fitDayNote);
    textarea.addEventListener("change", () => {
      const prev = currentTrip.dayNotes?.[activeDay] ?? "";
      if (textarea.value !== prev) {
        dispatchOp({ type: "setDayNote", day: activeDay, note: textarea.value });
      }
    });

    dayNoteDrawer.append(textarea);
  }

  // Concurrency-limited background thumbnail loader (max 3 in flight, patches in-place)
  function prefetchThumbnails(
    targets: { stop: Stop; container: HTMLElement; insertBefore?: boolean }[],
  ) {
    const gen = thumbGeneration;
    const queue = targets.filter(({ stop }) => {
      if (stop.previewImage || stop.linkUrl) return false;
      if (stop.lat === null || stop.lng === null) return false;
      const key = `${stop.name.toLowerCase()}|${stop.lat}|${stop.lng}`;
      return !photoCache.has(key) && !photoInflight.has(key);
    });
    if (queue.length === 0) return;

    let idx = 0;
    const worker = async () => {
      while (idx < queue.length && gen === thumbGeneration) {
        const entry = queue[idx++];
        if (!entry) break;
        const { stop, container, insertBefore } = entry;
        if (stop.lat === null || stop.lng === null) continue;
        const key = `${stop.name.toLowerCase()}|${stop.lat}|${stop.lng}`;
        if (photoCache.has(key) || photoInflight.has(key)) continue;
        photoInflight.add(key);

        try {
          const params = new URLSearchParams({
            name: stop.name,
            lat: String(stop.lat),
            lng: String(stop.lng),
          });
          const res = await fetch(`/api/photos?${params.toString()}`);
          const data = res.ok ? ((await res.json()) as { photos?: PlacePhoto[] }) : { photos: [] };
          const list = Array.isArray(data.photos) ? data.photos : [];
          photoCache.set(key, list);
          const url = list[0]?.url;
          if (
            url &&
            gen === thumbGeneration &&
            container.isConnected &&
            !container.querySelector(".timeline-thumb")
          ) {
            const img = document.createElement("img");
            img.src = url;
            img.alt = "";
            img.loading = "lazy";
            img.className = "timeline-thumb thumb-fade-in";
            if (insertBefore) container.prepend(img);
            else container.appendChild(img);
          }
        } catch {
          // Silently skip failed thumbnail fetches
        } finally {
          photoInflight.delete(key);
        }
      }
    };

    const concurrency = Math.min(3, queue.length);
    for (let i = 0; i < concurrency; i++) {
      void worker();
    }
  }

  // Detail Sheet (Google Maps–style floating card)
  function openDetailSheet(stopId: string, opts?: { focusSheet?: boolean }) {
    const stop = getDayStops().find((s) => s.id === stopId);
    if (!stop) return;
    selectedStopId = stopId;
    renderedDetailStopId = null;
    mapApi?.setActiveStop(stopId);
    if (mapVisible && stop.lat !== null && stop.lng !== null) {
      mapApi?.focusStop(stopId, { offsetLeftPx: getFocusOffsetLeft() });
    }
    stopListEl.querySelectorAll(".selected").forEach((el) => el.classList.remove("selected"));
    stopListEl
      .querySelector(`[data-stop-id="${CSS.escape(stopId)}"]`)
      ?.classList.add("selected");
    renderDetailSheet({ force: true, focusClose: opts?.focusSheet ?? false });
  }

  function closeDetailSheet(restoreFocus: boolean) {
    const prevId = selectedStopId;
    selectedStopId = null;
    renderedDetailStopId = null;
    detailRefs = null;
    detailSheet.style.display = "none";
    detailSheet.innerHTML = "";
    mapApi?.setActiveStop(null);
    stopListEl.querySelectorAll(".selected").forEach((el) => el.classList.remove("selected"));
    if (restoreFocus && prevId) {
      const target = stopListEl.querySelector<HTMLElement>(
        `[data-stop-id="${CSS.escape(prevId)}"] .timeline-card, .idea-item[data-stop-id="${CSS.escape(prevId)}"]`,
      );
      target?.focus();
    }
  }

  function renderDetailSheet(opts?: { force?: boolean; focusClose?: boolean }) {
    if (!selectedStopId) {
      detailSheet.style.display = "none";
      detailRefs = null;
      return;
    }

    const dayStops = getDayStops();
    const idx = dayStops.findIndex((s) => s.id === selectedStopId);
    const stop = idx !== -1 ? dayStops[idx] : undefined;
    if (!stop) {
      closeDetailSheet(false);
      return;
    }

    const backup = isBackupStop(stop);
    const isRouted = stop.lat !== null && stop.lng !== null;
    const pinNumber = isRouted && !backup ? getStopNumber(stop.id, dayStops) : null;
    const combinedNote = [stop.description.trim(), stop.note.trim()].filter(Boolean).join("\n");

    // In-place patch when the same stop is already rendered: prevents blur/change from destroying clicked buttons or dropping focus
    if (!opts?.force && renderedDetailStopId === stop.id && detailRefs && detailRefs.stopId === stop.id) {
      if (detailRefs.idxPill) {
        if (backup && activeDay > 0) {
          detailRefs.idxPill.textContent = "Backup";
          detailRefs.idxPill.style.display = "";
        } else if (pinNumber !== null && activeDay > 0) {
          detailRefs.idxPill.textContent = `Stop ${pinNumber}`;
          detailRefs.idxPill.style.display = "";
        } else {
          detailRefs.idxPill.style.display = "none";
        }
      }
      if (document.activeElement !== detailRefs.nameInput) {
        detailRefs.nameInput.value = stop.name;
      }
      if (document.activeElement !== detailRefs.timeInput) {
        detailRefs.timeInput.value = stop.time ?? "";
      }
      if (document.activeElement !== detailRefs.daySelect) {
        detailRefs.daySelect.value = String(stop.day ?? 1);
      }
      if (document.activeElement !== detailRefs.noteInput) {
        detailRefs.noteInput.value = combinedNote;
      }
      detailRefs.plannedBtn.classList.toggle("active", !backup);
      detailRefs.plannedBtn.setAttribute("aria-pressed", String(!backup));
      detailRefs.backupBtn.classList.toggle("active", backup);
      detailRefs.backupBtn.setAttribute("aria-pressed", String(backup));
      for (const [t, btn] of detailRefs.tagButtons) {
        const isSelected = stop.tag === t;
        btn.classList.toggle("active", isSelected);
        btn.setAttribute("aria-pressed", String(isSelected));
      }
      detailRefs.upBtn.disabled = idx === 0;
      detailRefs.downBtn.disabled = idx === dayStops.length - 1;
      detailRefs.pinBtn.style.display = isRouted ? "" : "none";
      return;
    }

    renderedDetailStopId = stop.id;
    detailSheet.style.display = "flex";
    detailSheet.innerHTML = "";

    const dayCount = getDayCount();

    // Full-bleed Hero Media + Floating Controls (Apple / Google Maps place card)
    const hero = document.createElement("div");
    hero.className = "detail-hero";

    const heroMedia = document.createElement("div");
    heroMedia.className = "detail-hero-media";

    const heroControls = document.createElement("div");
    heroControls.className = "detail-hero-controls";

    const heroLeft = document.createElement("div");
    heroLeft.className = "detail-hero-left";
    const idxPill = document.createElement("span");
    idxPill.className = "detail-idx-pill";
    if (backup && activeDay > 0) {
      idxPill.textContent = "Backup";
    } else if (pinNumber !== null && activeDay > 0) {
      idxPill.textContent = `Stop ${pinNumber}`;
    } else {
      idxPill.style.display = "none";
    }
    heroLeft.appendChild(idxPill);

    const heroRight = document.createElement("div");
    heroRight.className = "detail-hero-right";

    if (isRouted || stop.sourceUrl || stop.linkUrl) {
      const mapsLink = createMapsLinkElement(stop);
      mapsLink.className = "detail-circle-btn";
      if (stop.linkUrl && isSafeHttpUrl(stop.linkUrl)) {
        mapsLink.href = stop.linkUrl;
        mapsLink.title = "Open link";
      }
      heroRight.appendChild(mapsLink);
    }

    const closeBtn = document.createElement("button");
    closeBtn.type = "button";
    closeBtn.className = "detail-circle-btn";
    closeBtn.title = "Close (Esc)";
    closeBtn.setAttribute("aria-label", "Close details");
    closeBtn.appendChild(createIcon("close", 14));
    closeBtn.addEventListener("click", () => closeDetailSheet(true));
    heroRight.appendChild(closeBtn);

    heroControls.append(heroLeft, heroRight);
    hero.append(heroMedia, heroControls);
    ensurePhotosLoaded(stop, hero, heroMedia);

    // Body
    const body = document.createElement("div");
    body.className = "detail-body";

    // Direct inline-editable Place Title (zero duplicate header + input box!)
    const nameInput = document.createElement("input");
    nameInput.id = "detail-name-input";
    nameInput.type = "text";
    nameInput.className = "detail-title-input";
    nameInput.setAttribute("aria-label", "Place name");
    nameInput.value = stop.name;
    nameInput.addEventListener("change", () => {
      const next = nameInput.value.trim();
      if (next && next !== stop.name) {
        dispatchOp({ type: "updateStop", stopId: stop.id, patch: { name: next } });
      }
    });

    // Clean aligned inline Meta Row (Day selector + Optional Time pill, equal 30px height)
    const metaStrip = document.createElement("div");
    metaStrip.className = "detail-meta-strip";

    const dayWrap = document.createElement("div");
    dayWrap.className = "detail-select-pill";
    const daySelect = document.createElement("select");
    daySelect.id = "detail-day-select";
    daySelect.setAttribute("aria-label", "Assign to day");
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
        closeDetailSheet(false);
        dispatchOp({ type: "updateStop", stopId: stop.id, patch: { day: nextDay } });
        showToast(nextDay === 0 ? "Moved to Ideas" : `Moved to Day ${nextDay}`);
      }
    });
    dayWrap.append(daySelect, createIcon("chevronDown", 12));

    const timeInput = document.createElement("input");
    timeInput.id = "detail-time-input";
    timeInput.type = "text";
    timeInput.inputMode = "numeric";
    timeInput.maxLength = 5;
    timeInput.placeholder = "+ Time";
    timeInput.setAttribute("aria-label", "Start time (24h HH:MM)");
    timeInput.className = "detail-time-pill";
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
          showToast("Use 24h time like 09:30 or 19:50", true);
          return;
        }
      }
      timeInput.value = normalized;
      if (normalized !== (stop.time ?? "")) {
        dispatchOp({ type: "updateStop", stopId: stop.id, patch: { time: normalized } });
      }
    });

    metaStrip.append(dayWrap, timeInput);

    // Segmented Planned | Backup status toggle (preserves Food/Sight category)
    const statusToggle = document.createElement("div");
    statusToggle.className = "detail-status-toggle";
    statusToggle.setAttribute("role", "group");
    statusToggle.setAttribute("aria-label", "Stop status");

    const plannedBtn = document.createElement("button");
    plannedBtn.type = "button";
    plannedBtn.className = !backup ? "detail-status-btn active" : "detail-status-btn";
    plannedBtn.setAttribute("aria-pressed", String(!backup));
    plannedBtn.textContent = "Planned";
    plannedBtn.addEventListener("click", () => {
      const latestStop = getDayStops().find((s) => s.id === stop.id);
      if (!latestStop || !isBackupStop(latestStop)) return;
      const patch =
        latestStop.tag === "backup" ? { backup: false, tag: "" } : { backup: false };
      dispatchOp({ type: "updateStop", stopId: stop.id, patch });
    });

    const backupBtn = document.createElement("button");
    backupBtn.type = "button";
    backupBtn.className = backup
      ? "detail-status-btn backup-opt active"
      : "detail-status-btn backup-opt";
    backupBtn.setAttribute("aria-pressed", String(backup));
    backupBtn.textContent = "Backup";
    backupBtn.addEventListener("click", () => {
      const latestStop = getDayStops().find((s) => s.id === stop.id);
      if (!latestStop || isBackupStop(latestStop)) return;
      showBackups = true;
      dispatchOp({ type: "updateStop", stopId: stop.id, patch: { backup: true } });
    });

    statusToggle.append(plannedBtn, backupBtn);

    // Compact single-row Category Pills (5 categories: Food, Sight, Shop, Transit, Hotel)
    const tagGrid = document.createElement("div");
    tagGrid.className = "detail-tag-grid";
    tagGrid.setAttribute("role", "group");
    tagGrid.setAttribute("aria-label", "Category");
    const tagButtons = new Map<string, HTMLButtonElement>();
    for (const t of CATEGORY_TAGS) {
      const pill = document.createElement("button");
      pill.type = "button";
      pill.className = stop.tag === t ? "tag-choice active" : "tag-choice";
      pill.setAttribute("aria-pressed", String(stop.tag === t));
      pill.textContent = TAG_LABELS[t] ?? t;
      pill.addEventListener("click", () => {
        const latestStop = getDayStops().find((s) => s.id === stop.id);
        const nextTag = latestStop?.tag === t ? "" : t;
        dispatchOp({ type: "updateStop", stopId: stop.id, patch: { tag: nextTag } });
      });
      tagButtons.set(t, pill);
      tagGrid.appendChild(pill);
    }

    // Editorial borderless Notes section
    const noteSection = document.createElement("div");
    noteSection.className = "detail-section";
    const noteLabel = document.createElement("label");
    noteLabel.className = "detail-section-label";
    noteLabel.htmlFor = "detail-note-input";
    noteLabel.textContent = "Notes";
    const noteInput = document.createElement("textarea");
    noteInput.id = "detail-note-input";
    noteInput.className = "detail-note-textarea";
    noteInput.rows = 2;
    noteInput.placeholder = "Add a note, reservation, or tip…";
    noteInput.value = combinedNote;
    const fitNote = () => {
      noteInput.style.height = "auto";
      noteInput.style.height = `${Math.max(44, noteInput.scrollHeight)}px`;
    };
    noteInput.addEventListener("input", fitNote);
    requestAnimationFrame(fitNote);
    noteInput.addEventListener("change", () => {
      if (noteInput.value !== combinedNote) {
        if (stop.description) {
          dispatchOp({ type: "updateStop", stopId: stop.id, patch: { description: "" } });
        }
        dispatchOp({ type: "setNote", stopId: stop.id, note: noteInput.value });
      }
    });
    noteSection.append(noteLabel, noteInput);

    const noteUrl = extractGoogleMapsUrl(combinedNote);
    if (noteUrl && (noteUrl.startsWith("https://") || noteUrl.startsWith("http://"))) {
      const linkCard = document.createElement("a");
      linkCard.className = "note-link-preview";
      linkCard.href = noteUrl;
      linkCard.target = "_blank";
      linkCard.rel = "noopener noreferrer";
      noteSection.appendChild(linkCard);
      ensureLinkPreview(noteUrl, linkCard);
    }

    // Progressive-disclosure Location / Maps link editor
    const addrSection = document.createElement("div");
    addrSection.className = "detail-section";

    const currentLink = stop.sourceUrl ?? stop.linkUrl ?? "";
    const addrToggle = document.createElement("button");
    addrToggle.type = "button";
    addrToggle.className = "detail-addr-trigger";
    addrToggle.append(
      createIcon("pin", 13),
      document.createTextNode(
        currentLink
          ? "Edit Maps link or location"
          : isRouted
            ? "Change location or add link"
            : "Add location pin or link",
      ),
    );

    const addrForm = document.createElement("div");
    addrForm.className = "detail-addr-form";
    addrForm.style.display = "none";

    const addrLabel = document.createElement("label");
    addrLabel.className = "detail-section-label";
    addrLabel.htmlFor = "detail-addr-input";
    addrLabel.textContent = "Address or Maps link";

    const addrRow = document.createElement("div");
    addrRow.className = "detail-addr-row";
    const addrInput = document.createElement("input");
    addrInput.id = "detail-addr-input";
    addrInput.type = "text";
    addrInput.placeholder = "Paste Google Maps link or address…";
    addrInput.value = currentLink;
    const addrSaveBtn = document.createElement("button");
    addrSaveBtn.type = "button";
    addrSaveBtn.className = "primary detail-addr-save";
    addrSaveBtn.textContent = "Save";

    const saveAddress = async () => {
      if (addrSaveBtn.disabled) return;
      const val = addrInput.value.trim();
      if (!val) {
        dispatchOp({ type: "updateStop", stopId: stop.id, patch: { sourceUrl: "", linkUrl: "" } });
        showToast("Cleared link");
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
          dispatchOp({
            type: "updateStop",
            stopId: stop.id,
            patch: {
              sourceUrl: url,
              ...(lat !== null && lng !== null ? { lat, lng, approximate } : {}),
            },
          });
          showToast("Updated stop location");
        } catch {
          showToast("Failed to resolve Maps link", true);
        }
      } else if (url) {
        dispatchOp({ type: "updateStop", stopId: stop.id, patch: { linkUrl: url } });
        showToast("Updated link");
      } else {
        const geo = await geocodeName(val);
        if (geo) {
          dispatchOp({
            type: "updateStop",
            stopId: stop.id,
            patch: { lat: geo.lat, lng: geo.lng, approximate: true, sourceUrl: "" },
          });
          showToast("Updated map pin");
        } else {
          showToast("Address not found", true);
        }
      }
      addrSaveBtn.disabled = false;
    };

    addrToggle.addEventListener("click", () => {
      addrToggle.style.display = "none";
      addrForm.style.display = "flex";
      addrInput.focus();
    });
    addrSaveBtn.addEventListener("click", () => void saveAddress());
    addrInput.addEventListener("keydown", (e) => {
      if (e.key === "Enter") {
        e.preventDefault();
        void saveAddress();
      }
    });
    addrRow.append(addrInput, addrSaveBtn);
    addrForm.append(addrLabel, addrRow);
    addrSection.append(addrToggle, addrForm);

    body.append(nameInput, metaStrip, statusToggle, tagGrid, noteSection, addrSection);

    // Quiet minimalist footer
    const footer = document.createElement("div");
    footer.className = "detail-footer";

    const upBtn = document.createElement("button");
    upBtn.type = "button";
    upBtn.className = "detail-foot-btn";
    upBtn.title = "Move stop up";
    upBtn.setAttribute("aria-label", "Move stop up");
    upBtn.style.display = activeDay === 0 ? "none" : "";
    upBtn.append(createIcon("arrowUp", 13));
    upBtn.disabled = idx === 0;
    upBtn.addEventListener("click", () => {
      const liveDayStops = getDayStops();
      const liveIdx = liveDayStops.findIndex((s) => s.id === stop.id);
      if (liveIdx <= 0) return;
      const prevTwo = liveIdx >= 2 ? liveDayStops[liveIdx - 2] : undefined;
      let afterId: string | null = null;
      if (prevTwo) {
        afterId = prevTwo.id;
      } else {
        const firstInDay = liveDayStops[0];
        const globalIdx = firstInDay ? currentTrip.stops.findIndex((s) => s.id === firstInDay.id) : 0;
        afterId = globalIdx > 0 ? (currentTrip.stops[globalIdx - 1]?.id ?? null) : null;
      }
      dispatchOp({ type: "moveStop", stopId: stop.id, afterId });
    });

    const downBtn = document.createElement("button");
    downBtn.type = "button";
    downBtn.className = "detail-foot-btn";
    downBtn.title = "Move stop down";
    downBtn.setAttribute("aria-label", "Move stop down");
    downBtn.style.display = activeDay === 0 ? "none" : "";
    downBtn.append(createIcon("arrowDown", 13));
    downBtn.disabled = idx === dayStops.length - 1;
    downBtn.addEventListener("click", () => {
      const liveDayStops = getDayStops();
      const liveIdx = liveDayStops.findIndex((s) => s.id === stop.id);
      const next = liveIdx !== -1 ? liveDayStops[liveIdx + 1] : undefined;
      if (next) {
        dispatchOp({ type: "moveStop", stopId: stop.id, afterId: next.id });
      }
    });

    const pinBtn = document.createElement("button");
    pinBtn.type = "button";
    pinBtn.className = "detail-foot-btn";
    pinBtn.style.display = isRouted ? "" : "none";
    pinBtn.append(createIcon("pin", 13), document.createTextNode("Center"));
    pinBtn.addEventListener("click", () => {
      if (!mapVisible) {
        setMapVisible(true, stop.id);
      } else if (window.innerWidth <= 900) {
        closeDetailSheet(false);
        setMapVisible(true, stop.id);
      } else {
        mapApi?.focusStop(stop.id, { offsetLeftPx: getFocusOffsetLeft() });
      }
    });

    const delBtn = document.createElement("button");
    delBtn.type = "button";
    delBtn.className = "detail-foot-btn danger detail-remove-btn";
    delBtn.append(createIcon("trash", 13), document.createTextNode("Remove"));
    delBtn.addEventListener("click", () => {
      const removedName = stop.name;
      closeDetailSheet(false);
      dispatchOp({ type: "removeStop", stopId: stop.id });
      showToast(`Removed "${removedName}"`);
    });

    footer.append(upBtn, downBtn, pinBtn, delBtn);
    detailSheet.append(hero, body, footer);

    detailRefs = {
      stopId: stop.id,
      idxPill,
      nameInput,
      daySelect,
      timeInput,
      plannedBtn,
      backupBtn,
      tagButtons,
      noteInput,
      upBtn,
      downBtn,
      pinBtn,
    };

    if (opts?.focusClose) {
      closeBtn.focus();
    }
  }

  function renderLinksSection(links: Stop[]): HTMLElement {
    const linksSection = document.createElement("section");
    linksSection.className = "ideas-links-section";
    const linksHead = document.createElement("div");
    linksHead.className = "ideas-col-header";
    const linksLabel = document.createElement("span");
    linksLabel.textContent = "Links";
    const linksCount = document.createElement("span");
    linksCount.className = "ideas-col-count";
    linksCount.textContent = String(links.length);
    linksHead.append(linksLabel, linksCount);

    const linksGrid = document.createElement("div");
    linksGrid.className = "ideas-links-grid";
    const dayCount = getDayCount();

    for (const item of links) {
      const card = document.createElement("div");
      card.className = "idea-link-card";
      const rawHref = item.linkUrl ?? item.sourceUrl ?? "";
      const targetHref = rawHref && isSafeHttpUrl(rawHref) ? rawHref : "";
      const anchor = document.createElement(targetHref ? "a" : "div");
      anchor.className = "idea-link-anchor";
      if (targetHref && anchor instanceof HTMLAnchorElement) {
        anchor.href = targetHref;
        anchor.target = "_blank";
        anchor.rel = "noopener noreferrer";
      }

      if (item.previewImage && isSafeHttpUrl(item.previewImage)) {
        const img = document.createElement("img");
        img.src = item.previewImage;
        img.alt = "";
        img.loading = "lazy";
        img.className = "idea-link-thumb";
        anchor.appendChild(img);
      }

      const meta = document.createElement("div");
      meta.className = "idea-link-meta";
      const nameEl = document.createElement("div");
      nameEl.className = "idea-link-title";
      nameEl.textContent = item.name;
      meta.appendChild(nameEl);

      if (targetHref) {
        const hostEl = document.createElement("div");
        hostEl.className = "idea-link-host";
        try {
          hostEl.textContent = new URL(targetHref).hostname.replace(/^www\./, "");
        } catch {
          hostEl.textContent = "link";
        }
        meta.appendChild(hostEl);
      }
      anchor.appendChild(meta);

      const itemDay = (item.day ?? 0) <= 0 ? 0 : (item.day ?? 0);
      const daySelect = document.createElement("select");
      daySelect.className = "idea-link-day";
      daySelect.title = "Move link to day";
      daySelect.setAttribute("aria-label", `Move ${item.name} to day`);
      const ideasOpt = document.createElement("option");
      ideasOpt.value = "0";
      ideasOpt.textContent = "Ideas";
      if (itemDay === 0) ideasOpt.selected = true;
      daySelect.appendChild(ideasOpt);
      for (let d = 1; d <= dayCount; d++) {
        const opt = document.createElement("option");
        opt.value = String(d);
        opt.textContent = `Day ${d}`;
        if (d === itemDay) opt.selected = true;
        daySelect.appendChild(opt);
      }
      daySelect.addEventListener("click", (e) => e.stopPropagation());
      daySelect.addEventListener("change", (e) => {
        e.stopPropagation();
        const nextDay = Number(daySelect.value);
        if (Number.isInteger(nextDay) && nextDay !== itemDay) {
          dispatchOp({ type: "updateStop", stopId: item.id, patch: { day: nextDay } });
          showToast(nextDay === 0 ? "Moved link to Ideas" : `Moved link to Day ${nextDay}`);
        }
      });

      const delBtn = document.createElement("button");
      delBtn.type = "button";
      delBtn.className = "idea-link-remove";
      delBtn.title = "Remove link";
      delBtn.setAttribute("aria-label", `Remove ${item.name}`);
      delBtn.appendChild(createIcon("close", 13));
      delBtn.addEventListener("click", (e) => {
        e.stopPropagation();
        dispatchOp({ type: "removeStop", stopId: item.id });
      });

      card.append(anchor, daySelect, delBtn);
      linksGrid.appendChild(card);
    }

    linksSection.append(linksHead, linksGrid);
    return linksSection;
  }

  // 2-Sided Chronological Timeline
  function renderStopList() {
    if (isDragging) {
      pendingRender = true;
      return;
    }

    thumbGeneration++;
    const prevScrollTop = timelineScroll.scrollTop;
    stopListEl.innerHTML = "";
    const dayStops = getVisibleDayStops();
    const isIdeas = activeDay === 0;
    const thumbTargets: { stop: Stop; container: HTMLElement; insertBefore?: boolean }[] = [];
    timelineAxis.style.display = isIdeas ? "none" : "";

    if (isIdeas) {
      const savedLinks = getWhiteboardStops();
      if (dayStops.length === 0 && savedLinks.length === 0) {
        const ghostGrid = document.createElement("div");
        ghostGrid.className = "ideas-grid";

        const leftGhost = document.createElement("div");
        leftGhost.className = "ghost-card";
        const lTitle = document.createElement("span");
        lTitle.className = "ghost-title";
        lTitle.textContent = "Places";
        const lSub = document.createElement("span");
        lSub.className = "ghost-sub";
        lSub.textContent = "Sights, shops, hotels";
        leftGhost.append(lTitle, lSub);

        const rightGhost = document.createElement("div");
        rightGhost.className = "ghost-card food";
        const rTitle = document.createElement("span");
        rTitle.className = "ghost-title";
        rTitle.textContent = "Food & Dining";
        const rSub = document.createElement("span");
        rSub.className = "ghost-sub";
        rSub.textContent = "Cafes, restaurants, bars";
        rightGhost.append(rTitle, rSub);

        ghostGrid.append(leftGhost, rightGhost);

        const emptyAction = document.createElement("div");
        emptyAction.className = "empty-timeline-cta";
        const hint = document.createElement("p");
        hint.textContent = "Save unscheduled places and restaurants here before assigning them to a day.";
        const ctaBtn = document.createElement("button");
        ctaBtn.type = "button";
        ctaBtn.className = "ghost-cta-btn";
        ctaBtn.append(createIcon("plus", 14), document.createTextNode("Add your first idea"));
        ctaBtn.addEventListener("click", () => linkInput.focus());
        emptyAction.append(hint, ctaBtn);

        stopListEl.append(ghostGrid, emptyAction);
        return;
      }

      const places = dayStops.filter((s) => s.tag !== "food");
      const foods = dayStops.filter((s) => s.tag === "food");
      const grid = document.createElement("div");
      grid.className = "ideas-grid";

      const buildIdeasCol = (label: string, items: Stop[]) => {
        const col = document.createElement("div");
        col.className = "ideas-col";

        const head = document.createElement("div");
        head.className = "ideas-col-header";
        const headLabel = document.createElement("span");
        headLabel.textContent = label;
        head.appendChild(headLabel);
        if (items.length > 0) {
          const cnt = document.createElement("span");
          cnt.className = "ideas-col-count";
          cnt.textContent = String(items.length);
          head.appendChild(cnt);
        }
        col.appendChild(head);

        if (items.length === 0) {
          const empty = document.createElement("div");
          empty.className = "ideas-col-empty";
          empty.textContent = "None yet";
          col.appendChild(empty);
          return col;
        }

        for (const stop of items) {
          const isRouted = stop.lat !== null && stop.lng !== null;
          const item = document.createElement("div");
          item.className = [
            "idea-item",
            stop.id === selectedStopId ? "selected" : "",
            stop.id === highlightedStopId ? "remote-highlight" : "",
          ]
            .filter(Boolean)
            .join(" ");
          item.dataset.stopId = stop.id;
          item.setAttribute("role", "button");
          item.setAttribute("tabindex", "0");
          item.setAttribute("aria-label", stop.name);

          const body = document.createElement("div");
          body.className = "timeline-card-main";
          const titleEl = document.createElement("span");
          titleEl.className = "timeline-card-title";
          titleEl.textContent = stop.name;
          body.appendChild(titleEl);

          const combinedNote = [stop.description.trim(), stop.note.trim()].filter(Boolean).join(" ");
          if (combinedNote) {
            const preview = document.createElement("div");
            preview.className = "timeline-note-preview";
            preview.textContent = combinedNote;
            body.appendChild(preview);
          }

          item.appendChild(body);

          const cacheKey = `${stop.name.toLowerCase()}|${stop.lat ?? ""}|${stop.lng ?? ""}`;
          const cachedPhotos = photoCache.get(cacheKey);
          const thumbUrl = stop.previewImage ?? cachedPhotos?.[0]?.url;
          if (thumbUrl) {
            const thumb = document.createElement("img");
            thumb.src = thumbUrl;
            thumb.alt = "";
            thumb.loading = "lazy";
            thumb.className = "timeline-thumb";
            item.appendChild(thumb);
          } else if (isRouted) {
            thumbTargets.push({ stop, container: item });
          }

          item.addEventListener("pointerenter", () => {
            if (isRouted) mapApi?.setHoveredStop(stop.id);
          });
          item.addEventListener("pointerleave", () => {
            if (isRouted) mapApi?.setHoveredStop(null);
          });
          item.addEventListener("click", () => openDetailSheet(stop.id, { focusSheet: false }));
          item.addEventListener("keydown", (e) => {
            if (e.key === "Enter" || e.key === " ") {
              e.preventDefault();
              openDetailSheet(stop.id, { focusSheet: true });
            }
          });

          col.appendChild(item);
        }
        return col;
      };

      grid.append(buildIdeasCol("Places", places), buildIdeasCol("Food & Dining", foods));
      stopListEl.appendChild(grid);

      if (savedLinks.length > 0) {
        stopListEl.appendChild(renderLinksSection(savedLinks));
      }

      timelineScroll.scrollTop = prevScrollTop;
      prefetchThumbnails(thumbTargets);
      return;
    }

    const dayLinks = getWhiteboardStops(activeDay);
    const plannedStops = dayStops.filter((s) => !isBackupStop(s));
    const backupStops = showBackups ? dayStops.filter((s) => isBackupStop(s)) : [];

    if (plannedStops.length === 0 && backupStops.length === 0) {
      const ghostRow = document.createElement("div");
      ghostRow.className = "timeline-row ghost-row";

      const leftGhost = document.createElement("div");
      leftGhost.className = "timeline-slot left";
      const leftCard = document.createElement("div");
      leftCard.className = "ghost-card";
      const leftTitle = document.createElement("span");
      leftTitle.className = "ghost-title";
      leftTitle.textContent = "Places & stays";
      const leftSub = document.createElement("span");
      leftSub.className = "ghost-sub";
      leftSub.textContent = "Sights, shops, hotels";
      leftCard.append(leftTitle, leftSub);
      leftGhost.appendChild(leftCard);

      const spine = document.createElement("div");
      spine.className = "timeline-spine ghost-spine";
      const dot = document.createElement("span");
      dot.className = "timeline-dot ghost-dot";
      dot.setAttribute("aria-hidden", "true");
      spine.appendChild(dot);

      const rightGhost = document.createElement("div");
      rightGhost.className = "timeline-slot right";
      const rightCard = document.createElement("div");
      rightCard.className = "ghost-card food";
      const rightTitle = document.createElement("span");
      rightTitle.className = "ghost-title";
      rightTitle.textContent = "Food & dining";
      const rightSub = document.createElement("span");
      rightSub.className = "ghost-sub";
      rightSub.textContent = "Cafes, restaurants, bars";
      rightCard.append(rightTitle, rightSub);
      rightGhost.appendChild(rightCard);

      ghostRow.append(leftGhost, spine, rightGhost);

      const emptyAction = document.createElement("div");
      emptyAction.className = "empty-timeline-cta";
      const hint = document.createElement("p");
      hint.textContent =
        "Paste a Google Maps link or search a place above. Tag it Food to place it on the right.";
      const ctaBtn = document.createElement("button");
      ctaBtn.type = "button";
      ctaBtn.className = "ghost-cta-btn";
      ctaBtn.append(createIcon("plus", 14), document.createTextNode("Add your first stop"));
      ctaBtn.addEventListener("click", () => linkInput.focus());
      emptyAction.append(hint, ctaBtn);

      stopListEl.append(ghostRow, emptyAction);
      if (dayLinks.length > 0) {
        stopListEl.appendChild(renderLinksSection(dayLinks));
      }
      return;
    }

    timelineAxis.style.display = plannedStops.length === 0 ? "none" : "";

    let pinNumber = 0;

    plannedStops.forEach((stop) => {
      const isRouted = stop.lat !== null && stop.lng !== null;
      if (isRouted) pinNumber++;

      const isFood = stop.tag === "food";
      const row = document.createElement("div");
      row.className = [
        "timeline-row",
        isFood ? "side-right" : "side-left",
        stop.id === selectedStopId ? "selected" : "",
        stop.id === highlightedStopId ? "remote-highlight" : "",
      ]
        .filter(Boolean)
        .join(" ");
      row.dataset.stopId = stop.id;

      // Card
      const card = document.createElement("div");
      card.className = [
        "timeline-card",
        !isRouted ? "unpinned" : "",
        stop.tag ? `tag-${stop.tag}` : "",
      ]
        .filter(Boolean)
        .join(" ");
      card.setAttribute("role", "button");
      card.setAttribute("tabindex", "0");
      card.setAttribute("aria-label", `${stop.name}${stop.time ? `, ${stop.time}` : ""}`);

      const cardTop = document.createElement("div");
      cardTop.className = "timeline-card-top";

      const main = document.createElement("div");
      main.className = "timeline-card-main";

      const titleRow = document.createElement("div");
      titleRow.className = "timeline-card-title-row";
      const titleEl = document.createElement("span");
      titleEl.className = "timeline-card-title";
      titleEl.textContent = stop.name;
      titleRow.appendChild(titleEl);
      main.appendChild(titleRow);

      if (stop.time) {
        const metaLine = document.createElement("div");
        metaLine.className = "timeline-card-meta";
        const inlineTime = document.createElement("span");
        inlineTime.className = "mobile-inline-time";
        inlineTime.textContent = stop.time;
        metaLine.appendChild(inlineTime);
        main.appendChild(metaLine);
      }

      const combinedNote = [stop.description.trim(), stop.note.trim()].filter(Boolean).join(" ");
      if (combinedNote) {
        const preview = document.createElement("div");
        preview.className = "timeline-note-preview";
        preview.textContent = combinedNote;
        main.appendChild(preview);
      }

      cardTop.appendChild(main);

      const cacheKey = `${stop.name.toLowerCase()}|${stop.lat ?? ""}|${stop.lng ?? ""}`;
      const cachedPhotos = photoCache.get(cacheKey);
      const thumbUrl = stop.previewImage ?? cachedPhotos?.[0]?.url;
      if (thumbUrl) {
        const thumb = document.createElement("img");
        thumb.src = thumbUrl;
        thumb.alt = "";
        thumb.loading = "lazy";
        thumb.className = "timeline-thumb";
        if (isFood) cardTop.prepend(thumb);
        else cardTop.appendChild(thumb);
      } else if (isRouted) {
        thumbTargets.push({ stop, container: cardTop, insertBefore: isFood });
      }

      card.appendChild(cardTop);

      // Tactile hover sync with map
      card.addEventListener("pointerenter", () => {
        row.classList.add("is-hovered");
        if (isRouted) mapApi?.setHoveredStop(stop.id);
      });
      card.addEventListener("pointerleave", () => {
        row.classList.remove("is-hovered");
        if (isRouted) mapApi?.setHoveredStop(null);
      });

      card.addEventListener("click", () => {
        openDetailSheet(stop.id, { focusSheet: false });
      });
      card.addEventListener("keydown", (e) => {
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          openDetailSheet(stop.id, { focusSheet: true });
        }
      });

      // Opposite-side time slot
      const opposite = document.createElement("div");
      opposite.className = isFood ? "timeline-opposite align-right" : "timeline-opposite align-left";
      if (stop.time) {
        const timeEl = document.createElement("span");
        timeEl.className = "timeline-time";
        timeEl.textContent = stop.time;
        opposite.appendChild(timeEl);
      }

      // Center Spine + Dot
      const spine = document.createElement("div");
      spine.className = "timeline-spine";
      const dot = document.createElement("button");
      dot.type = "button";
      dot.className = [
        "timeline-dot",
        !isRouted ? "unpinned" : "",
        isFood ? "food" : "",
        stop.approximate ? "approximate" : "",
      ]
        .filter(Boolean)
        .join(" ");
      dot.title = isRouted ? `Stop ${pinNumber}: ${stop.name}` : stop.name;
      dot.setAttribute("aria-label", `Open details for ${stop.name}`);
      dot.addEventListener("click", () => openDetailSheet(stop.id, { focusSheet: false }));
      spine.appendChild(dot);

      const leftSlot = document.createElement("div");
      leftSlot.className = "timeline-slot left";
      const rightSlot = document.createElement("div");
      rightSlot.className = "timeline-slot right";

      if (isFood) {
        leftSlot.appendChild(opposite);
        rightSlot.appendChild(card);
      } else {
        leftSlot.appendChild(card);
        rightSlot.appendChild(opposite);
      }

      row.append(leftSlot, spine, rightSlot);
      stopListEl.appendChild(row);
    });

    if (backupStops.length > 0) {
      const backupsSection = document.createElement("section");
      backupsSection.className = "day-backups-section";

      const head = document.createElement("div");
      head.className = "day-backups-header";
      const label = document.createElement("span");
      label.textContent = "Backups";
      const count = document.createElement("span");
      count.className = "ideas-col-count";
      count.textContent = String(backupStops.length);
      head.append(label, count);

      const grid = document.createElement("div");
      grid.className = "day-backups-grid";

      for (const stop of backupStops) {
        const isRouted = stop.lat !== null && stop.lng !== null;
        const card = document.createElement("div");
        card.className = [
          "backup-card",
          stop.id === selectedStopId ? "selected" : "",
          stop.id === highlightedStopId ? "remote-highlight" : "",
        ]
          .filter(Boolean)
          .join(" ");
        card.dataset.stopId = stop.id;
        card.setAttribute("role", "button");
        card.setAttribute("tabindex", "0");
        card.setAttribute("aria-label", `${stop.name} (Backup)`);

        const body = document.createElement("div");
        body.className = "backup-card-body";
        const titleEl = document.createElement("div");
        titleEl.className = "backup-card-title";
        titleEl.textContent = stop.name;
        body.appendChild(titleEl);

        const combinedNote = [stop.description.trim(), stop.note.trim()].filter(Boolean).join(" ");
        if (combinedNote) {
          const noteEl = document.createElement("div");
          noteEl.className = "backup-card-note";
          noteEl.textContent = combinedNote;
          body.appendChild(noteEl);
        }

        card.appendChild(body);

        const cacheKey = `${stop.name.toLowerCase()}|${stop.lat ?? ""}|${stop.lng ?? ""}`;
        const cachedPhotos = photoCache.get(cacheKey);
        const thumbUrl = stop.previewImage ?? cachedPhotos?.[0]?.url;
        if (thumbUrl) {
          const thumb = document.createElement("img");
          thumb.src = thumbUrl;
          thumb.alt = "";
          thumb.loading = "lazy";
          thumb.className = "timeline-thumb";
          card.appendChild(thumb);
        } else if (isRouted) {
          thumbTargets.push({ stop, container: card });
        }

        card.addEventListener("pointerenter", () => {
          if (isRouted) mapApi?.setHoveredStop(stop.id);
        });
        card.addEventListener("pointerleave", () => {
          if (isRouted) mapApi?.setHoveredStop(null);
        });
        card.addEventListener("click", () => openDetailSheet(stop.id, { focusSheet: false }));
        card.addEventListener("keydown", (e) => {
          if (e.key === "Enter" || e.key === " ") {
            e.preventDefault();
            openDetailSheet(stop.id, { focusSheet: true });
          }
        });

        grid.appendChild(card);
      }

      backupsSection.append(head, grid);
      stopListEl.appendChild(backupsSection);
    }

    if (dayLinks.length > 0) {
      stopListEl.appendChild(renderLinksSection(dayLinks));
    }

    timelineScroll.scrollTop = prevScrollTop;
    prefetchThumbnails(thumbTargets);
  }

  function syncDayView(opts?: { fitMap?: boolean; preserveFocus?: boolean }) {
    renderDayTabs();
    renderDayNoteDrawer(opts?.preserveFocus ?? false);
    renderStopList();
    if (selectedStopId) {
      renderDetailSheet();
    }
    if (mapVisible && mapApi) {
      const stops = getVisibleDayStops();
      mapApi.renderStops(stops, {
        ...(opts?.fitMap ? { fit: true } : {}),
        paddingLeftPx: getSidebarPaddingLeft(),
      });
      mapApi.setActiveStop(selectedStopId);
      refreshRoute(stops);
    }
  }

  function applyState(trip: Trip, history: HistoryEntry[]) {
    currentTrip = trip;
    historyList = history;
    undoInFlight = false;
    undoBtn.disabled = historyList.length === 0;
    if (document.activeElement !== tripTitleInput) {
      tripTitleInput.value = trip.title ?? "";
    }
    if (document.activeElement !== startDateInput) {
      startDateInput.value = trip.startDate ?? "";
    }
    document.title = trip.title ? `${trip.title} — Triplan` : "Triplan";
    const dayCount = getDayCount();
    if (activeDay > dayCount) {
      activeDay = dayCount;
    }
    syncDayView({ preserveFocus: true });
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
      if (isSelf && op.type === "undo") {
        showToast("Undid last change");
      }
      if (!isSelf) {
        highlightedStopId = extractTargetStopId(op);
        if (highlightTimer !== null) clearTimeout(highlightTimer);
        if (highlightedStopId) {
          highlightTimer = window.setTimeout(() => {
            highlightTimer = null;
            highlightedStopId = null;
            renderStopList();
          }, 1500);
        }
      }
      applyState(trip, history);
    },
    onPresence(count) {
      presenceText.textContent = String(count);
      const label = `${count} online`;
      presenceBadge.title = label;
      presenceBadge.setAttribute("aria-label", label);
    },
    onStatus(text, isError) {
      if (isError) {
        undoInFlight = false;
        undoBtn.disabled = historyList.length === 0;
        showToast(text, true);
      } else if (text === "Reconnecting...") {
        presenceText.textContent = "…";
        presenceBadge.title = "Reconnecting…";
        presenceBadge.setAttribute("aria-label", "Reconnecting");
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
