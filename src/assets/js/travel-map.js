import {
  DEFAULT_GEOJSON_URL,
  DEFAULT_REPO_BRANCH,
  DEFAULT_REPO_GEOJSON_PATH,
  DEFAULT_REPO_NAME,
  DEFAULT_REPO_OWNER,
  GitHubMediaClient,
  GitHubSyncClient,
  normalizeCollection,
  parseGpxToFeatures,
  resolveGeoJsonSource,
  serializeCollection,
  slugifyProfileId,
  validateGeoJson
} from "./github-sync.js";
import { initMapSearch } from "./map-search.js";

const SESSION_TOKEN_KEY = "jessemail_travel_pat_session";
const LOCAL_TOKEN_KEY = "jessemail_travel_pat_local";
const CUSTOM_GEOJSON_URL_KEY = "jessemail_travel_geojson_url";
const DEFAULT_BLOG_URL = "/travel/";
const FEATURE_QUERY_PARAM = "feature";

function sanitizeSafeUrl(rawUrl) {
  const value = String(rawUrl || "").trim();
  if (!value) return "";
  try {
    const parsed = new URL(value, window.location.origin);
    if (parsed.protocol === "https:" || parsed.protocol === "http:") {
      return value.startsWith("/") ? value : parsed.href;
    }
  } catch {
    return "";
  }
  return "";
}

function getSupportedBlogUrl(rawUrl) {
  const url = sanitizeSafeUrl(rawUrl) || DEFAULT_BLOG_URL;
  const hashIndex = url.indexOf("#");
  const directiveIndex = hashIndex < 0 ? -1 : url.indexOf(":~:", hashIndex);
  return directiveIndex >= 0 && !("fragmentDirective" in document)
    ? url.slice(0, directiveIndex)
    : url;
}

function attachImageFallback(img, rawUrl, onLoadDone, onErrorDone) {
  const safeFallback = sanitizeSafeUrl(rawUrl);
  img.addEventListener("load", () => {
    if (onLoadDone) onLoadDone();
  });
  img.addEventListener("error", () => {
    if (safeFallback && img.dataset.fallbackTried !== "1") {
      img.dataset.fallbackTried = "1";
      img.src = safeFallback;
      return;
    }
    if (onErrorDone) onErrorDone();
  });
}

function createElement(tag, className, textContent) {
  const el = document.createElement(tag);
  if (className) el.className = className;
  if (typeof textContent === "string") el.textContent = textContent;
  return el;
}

function readFeatureIdFromUrl() {
  try {
    const params = new URLSearchParams(window.location.search);
    return (params.get(FEATURE_QUERY_PARAM) || params.get("id") || "").trim();
  } catch {
    return "";
  }
}

function writeFeatureIdToUrl(featureId) {
  try {
    const url = new URL(window.location.href);
    const cleanId = String(featureId || "").trim();
    if (cleanId) {
      url.searchParams.set(FEATURE_QUERY_PARAM, cleanId);
    } else {
      url.searchParams.delete(FEATURE_QUERY_PARAM);
    }
    window.history.replaceState(window.history.state, "", `${url.pathname}${url.search}${url.hash}`);
  } catch {
    // Ignore History API errors
  }
}

class TravelMapApp {
  constructor(root) {
    this.root = root;
    this.isEditMode = root.getAttribute("data-map-mode") === "edit";
    this.geoJsonSource = resolveGeoJsonSource("");
    this.collection = normalizeCollection({ type: "FeatureCollection", profiles: {}, features: [] });
    this.uploadBaselineFeatures = null;
    this.uploadBaselineCollection = null;
    this.uploadOriginalCollection = null;
    this.activeProfile = "Jurek";
    this.selectedFilterProfile = "__ALL__";
    this.drawMode = null;
    this.draftPoints = [];
    this.draftMarker = null;
    this.draftPolyline = null;
    this.draftPhotos = [];
    this.selectedFeatureId = null;
    this.pendingInitialFeatureId = readFeatureIdFromUrl();
    this.activeFocusFeatureId = null;
    this.renderedFeatureItems = [];
    this.geometryDraft = null;
    this.geometryEditing = false;
    this.geometryMarkers = [];
    this.selectedPointIndex = null;
    this.geometryPreview = null;
    this.map = null;
    this.featureLayerGroup = null;
    this.draftLayerGroup = null;

    this.mediaClient = null;
    this.mediaRepoKey = "";
    this.availableImages = [];
    this.selectedPickerImages = [];
    this.blogLookupCache = new Map();
    this.pickerBlogMatches = null;
    this.pickerLoadVersion = 0;
    this.pickerBlogIndexLoading = false;
    this.pickerBlogResolveVersion = 0;
    this.lbPhotos = [];
    this.lbIndex = 0;
    this._toastTimer = null;
    this.isUploading = false;
    this._initialProfilePickerShown = false;

    this.bindElements();
    this.loadSavedToken();
    this.loadSavedGeoJsonSource();
    this.initMap();
    this.bindEvents();
    this.renderDraftPhotosList();
    this.loadInitialData();
  }

  bindElements() {
    // Public view profile pills
    this.profileFilterPillsEl = this.root.querySelector("[data-profile-filter-pills]");

    // GeoJSON data source settings popover
    this.sourceControlEl = this.root.querySelector("[data-source-control]");
    this.openSourceSettingsBtn = this.root.querySelector("[data-open-source-settings]");
    this.sourceBadgeEl = this.root.querySelector("[data-source-badge]");
    this.sourcePopoverEl = this.root.querySelector("[data-source-popover]");
    this.closeSourceSettingsBtns = [...this.root.querySelectorAll("[data-close-source-settings]")];
    this.sourceCurrentEl = this.root.querySelector("[data-source-current]");
    this.sourceFormEl = this.root.querySelector("[data-source-form]");
    this.sourceUrlInput = this.root.querySelector("[data-source-url-input]");
    this.sourceStatusEl = this.root.querySelector("[data-source-status]");
    this.sourceResetBtn = this.root.querySelector("[data-source-reset]");
    this.sourceReadonlyBannerEl = this.root.querySelector("[data-source-readonly-banner]");
    this.sourceReadonlyTextEl = this.root.querySelector("[data-source-readonly-text]");
    this.sourceResetInlineBtn = this.root.querySelector("[data-source-reset-inline]");

    // Editor toolbar & overlays
    this.openProfilePickerBtn = this.root.querySelector("[data-open-profile-picker]");
    this.activeProfileNameEl = this.root.querySelector("[data-active-profile-name]");
    this.activeProfileColorEl = this.root.querySelector("[data-active-profile-color]");
    this.drawModeButtons = [...this.root.querySelectorAll("[data-draw-mode]")];
    this.gpxFilesInput = this.root.querySelector("[data-gpx-files]");
    this.openGhModalBtn = this.root.querySelector("[data-open-gh-modal]");
    this.ghBadgeEl = this.root.querySelector("[data-gh-badge]");
    this.pushBtn = this.root.querySelector("[data-gh-push]");
    this.exportBtn = this.root.querySelector("[data-export-geojson]");
    this.uploadConfirmation = this.root.querySelector("[data-upload-confirmation]");
    this.uploadStatsEl = this.root.querySelector("[data-upload-stats]");
    this.uploadChangesEl = this.root.querySelector("[data-upload-changes]");
    this.uploadProfileListEl = this.root.querySelector("[data-upload-profile-list]");
    this.uploadCancelBtn = this.root.querySelector("[data-upload-cancel]");
    this.confirmUploadBtn = this.root.querySelector("[data-confirm-upload]");

    // Floating draw banner & toast
    this.drawBannerEl = this.root.querySelector("[data-draw-banner]");
    this.drawHintEl = this.root.querySelector("[data-draw-hint]");
    this.finishStreetBtn = this.root.querySelector("[data-finish-street]");
    this.drawCancelBtn = this.root.querySelector("[data-draw-cancel]");
    this.toastEl = this.root.querySelector("[data-toast]");

    // Slide-over entry drawer
    this.entryDrawer = this.root.querySelector("[data-entry-drawer]");
    this.drawerTitleEl = this.root.querySelector("[data-drawer-title]");
    this.closeDrawerBtn = this.root.querySelector("[data-close-drawer]");
    this.titleInput = this.root.querySelector("[data-feature-title]");
    this.categorySelect = this.root.querySelector("[data-feature-category]");
    this.dateInput = this.root.querySelector("[data-feature-date]");
    this.notesInput = this.root.querySelector("[data-feature-notes]");
    this.photoInput = this.root.querySelector("[data-feature-photo]");
    this.openPhotoPickerBtn = this.root.querySelector("[data-open-photo-picker]");
    this.featurePhotoCountEl = this.root.querySelector("[data-feature-photo-count]");
    this.featurePhotosListEl = this.root.querySelector("[data-feature-photos-list]");
    this.saveFeatureBtn = this.root.querySelector("[data-save-feature]");
    this.deleteSelectedBtn = this.root.querySelector("[data-delete-selected]");
    this.geometryControl = this.root.querySelector("[data-geometry-control]");
    this.editGeometryBtn = this.root.querySelector("[data-edit-geometry]");
    this.geometryDraftHint = this.root.querySelector("[data-geometry-draft-hint]");
    this.geometryToolbar = this.root.querySelector("[data-geometry-toolbar]");
    this.geometryStatus = this.root.querySelector("[data-geometry-status]");
    this.deletePointBtn = this.root.querySelector("[data-delete-point]");
    this.cancelGeometryBtn = this.root.querySelector("[data-cancel-geometry]");
    this.finishGeometryBtn = this.root.querySelector("[data-finish-geometry]");

    // GitHub settings modal
    this.ghModal = this.root.querySelector("[data-gh-modal]");
    this.closeGhModalBtns = [...this.root.querySelectorAll("[data-close-gh-modal]")];
    this.ghSourceWarningEl = this.root.querySelector("[data-gh-source-warning]");
    this.ownerInput = this.root.querySelector("[data-gh-owner]");
    this.repoInput = this.root.querySelector("[data-gh-repo]");
    this.branchInput = this.root.querySelector("[data-gh-branch]");
    this.tokenInput = this.root.querySelector("[data-gh-token]");
    this.rememberCheckbox = this.root.querySelector("[data-gh-remember]");
    this.gpxToleranceSelect = this.root.querySelector("[data-gpx-tolerance]");
    this.commitMsgInput = this.root.querySelector("[data-commit-msg]");
    this.verifyBtn = this.root.querySelector("[data-gh-verify]");
    this.clearTokenBtn = this.root.querySelector("[data-gh-clear]");
    this.ghStatusEl = this.root.querySelector("[data-gh-status]");

    // Profile picker
    this.profilePicker = this.root.querySelector("[data-profile-picker]");
    this.profilePickerGrid = this.root.querySelector("[data-profile-picker-grid]");
    this.profileCreateForm = this.root.querySelector("[data-profile-create-form]");
    this.profilePickerContinueBtn = this.root.querySelector("[data-profile-picker-continue]");
    this.newProfileNameInput = this.root.querySelector("[data-new-profile-name]");
    this.newProfileColorInput = this.root.querySelector("[data-new-profile-color]");

    // Photo picker modal
    this.pickerModal = this.root.querySelector("[data-photo-picker-modal]");
    this.pickerSearchInput = this.root.querySelector("[data-picker-search]");
    this.pickerReloadBtn = this.root.querySelector("[data-picker-reload]");
    this.pickerStatusEl = this.root.querySelector("[data-picker-status]");
    this.pickerGridEl = this.root.querySelector("[data-picker-grid]");
    this.pickerBlogSelect = this.root.querySelector("[data-picker-blog-select]");
    this.pickerBlogCustomInput = this.root.querySelector("[data-picker-blog-custom]");
    this.pickerCloseBtn = this.root.querySelector("[data-picker-close]");
    this.pickerCancelBtn = this.root.querySelector("[data-picker-cancel]");
    this.pickerApplyBtn = this.root.querySelector("[data-picker-apply]");

    // Lightbox modal
    this.lightboxModal = this.root.querySelector("[data-lightbox-modal]");
    this.lightboxTitleEl = this.root.querySelector("[data-lightbox-title]");
    this.lightboxCloseBtn = this.root.querySelector("[data-lightbox-close]");
    this.lightboxImgEl = this.root.querySelector("[data-lightbox-img]");
    this.lightboxNavEl = this.root.querySelector("[data-lightbox-nav]");
    this.lightboxPrevBtn = this.root.querySelector("[data-lightbox-prev]");
    this.lightboxNextBtn = this.root.querySelector("[data-lightbox-next]");
    this.lightboxCounterEl = this.root.querySelector("[data-lightbox-counter]");
    this.lightboxCaptionEl = this.root.querySelector("[data-lightbox-caption]");
    this.lightboxBlogLinkEl = this.root.querySelector("[data-lightbox-blog-link]");

    if (this.dateInput && !this.dateInput.value) {
      this.dateInput.value = new Date().toISOString().slice(0, 10);
    }
  }

  loadSavedGeoJsonSource() {
    let savedValue = "";
    try {
      savedValue = window.localStorage.getItem(CUSTOM_GEOJSON_URL_KEY) || "";
    } catch {
      savedValue = "";
    }

    if (!savedValue) {
      this.applyGeoJsonSource(resolveGeoJsonSource(""), { persist: false, syncGitHubInputs: true });
      return;
    }

    try {
      const source = resolveGeoJsonSource(savedValue);
      if (this.sourceUrlInput) {
        this.sourceUrlInput.value = source.isCustom ? source.rawInput : "";
      }
      this.applyGeoJsonSource(source, { persist: false, syncGitHubInputs: true });
    } catch {
      try {
        window.localStorage.removeItem(CUSTOM_GEOJSON_URL_KEY);
      } catch {
        // Ignore storage errors
      }
      if (this.sourceUrlInput) {
        this.sourceUrlInput.value = "";
      }
      this.applyGeoJsonSource(resolveGeoJsonSource(""), { persist: false, syncGitHubInputs: true });
    }
  }

  applyGeoJsonSource(source, { persist = true, syncGitHubInputs = true } = {}) {
    this.geoJsonSource = source;
    if (persist) {
      try {
        if (source.isCustom) {
          window.localStorage.setItem(CUSTOM_GEOJSON_URL_KEY, source.rawInput);
        } else {
          window.localStorage.removeItem(CUSTOM_GEOJSON_URL_KEY);
        }
      } catch {
        // Ignore storage errors
      }
    }

    if (syncGitHubInputs && source.repoTarget) {
      if (this.ownerInput) this.ownerInput.value = source.repoTarget.owner;
      if (this.repoInput) this.repoInput.value = source.repoTarget.repo;
      if (this.branchInput) this.branchInput.value = source.repoTarget.branch;
    }

    this.updateSourceUI();
    this.updateUploadAvailability();
  }

  updateSourceUI() {
    const isCustom = Boolean(this.geoJsonSource?.isCustom);
    if (this.sourceBadgeEl) {
      this.sourceBadgeEl.hidden = !isCustom;
    }
    if (this.openSourceSettingsBtn) {
      this.openSourceSettingsBtn.classList.toggle("is-active", isCustom);
    }
    if (this.sourceCurrentEl) {
      this.sourceCurrentEl.textContent = isCustom
        ? `Aktiv (Custom): ${this.geoJsonSource.displayLabel} (${this.geoJsonSource.fetchUrl})`
        : `Aktiv: ${DEFAULT_REPO_OWNER}/${DEFAULT_REPO_NAME} (${DEFAULT_REPO_GEOJSON_PATH} · Standard)`;
    }
    if (this.sourceResetBtn) {
      this.sourceResetBtn.disabled = !isCustom;
    }
  }

  toggleSourceSettings(forceOpen) {
    if (!this.sourcePopoverEl || !this.openSourceSettingsBtn) return;
    const nextOpen = typeof forceOpen === "boolean" ? forceOpen : this.sourcePopoverEl.hidden;
    this.sourcePopoverEl.hidden = !nextOpen;
    this.openSourceSettingsBtn.setAttribute("aria-expanded", String(nextOpen));
    if (nextOpen) {
      if (this.sourceUrlInput) {
        this.sourceUrlInput.value = this.geoJsonSource?.isCustom ? this.geoJsonSource.rawInput : "";
        this.sourceUrlInput.focus();
      }
    }
  }

  closeSourceSettings() {
    if (!this.sourcePopoverEl || !this.openSourceSettingsBtn) return;
    this.sourcePopoverEl.hidden = true;
    this.openSourceSettingsBtn.setAttribute("aria-expanded", "false");
  }

  hasUnsavedChanges() {
    if (!this.uploadOriginalCollection || !this.uploadBaselineCollection) return false;
    return JSON.stringify(serializeCollection(
      this.collection,
      this.uploadOriginalCollection,
      this.uploadBaselineCollection
    )) !== JSON.stringify(this.uploadOriginalCollection);
  }

  getEditWriteProtectionState() {
    if (!this.isEditMode || !this.geoJsonSource?.isCustom) {
      return { blocked: false, message: "" };
    }
    if (this.geoJsonSource.isExternalReadOnly || !this.geoJsonSource.repoTarget) {
      return {
        blocked: true,
        message: "Externe GeoJSON-Quelle aktiv (Read-Only): Upload nach GitHub ist deaktiviert."
      };
    }
    const target = this.getGitHubTarget();
    const expected = this.geoJsonSource.repoTarget;
    const matchesTarget =
      target.owner === expected.owner &&
      target.repo === expected.repo &&
      target.branch === expected.branch &&
      target.path === expected.path;
    if (!matchesTarget) {
      return {
        blocked: true,
        message: `Aktive GeoJSON-Quelle (${expected.owner}/${expected.repo}@${expected.branch}) weicht vom konfigurierten GitHub-Ziel (${target.owner}/${target.repo}@${target.branch}) ab. Upload ist gesperrt.`
      };
    }
    return { blocked: false, message: "" };
  }

  async handleSourceSubmit(event) {
    event.preventDefault();
    const rawValue = this.sourceUrlInput?.value || "";
    let nextSource;
    try {
      nextSource = resolveGeoJsonSource(rawValue);
    } catch (err) {
      if (this.sourceStatusEl) {
        this.sourceStatusEl.textContent = err.message;
      }
      return;
    }

    if (
      this.isEditMode &&
      this.hasUnsavedChanges() &&
      !window.confirm("Es gibt ungespeicherte Änderungen. Datenquelle trotzdem wechseln und lokale Änderungen verwerfen?")
    ) {
      return;
    }

    if (this.sourceStatusEl) {
      this.sourceStatusEl.textContent = "Lade GeoJSON-Datenquelle...";
    }

    this.applyGeoJsonSource(nextSource, { persist: true, syncGitHubInputs: true });
    this.selectedFilterProfile = "__ALL__";
    if (this.entryDrawer && !this.entryDrawer.hidden) {
      this.closeDrawer();
    } else {
      this.cancelDrawMode();
      this.selectedFeatureId = null;
    }

    const loaded = await this.loadInitialData();
    if (loaded) {
      if (this.sourceUrlInput) {
        this.sourceUrlInput.value = nextSource.isCustom ? nextSource.rawInput : "";
      }
      if (this.sourceStatusEl) {
        this.sourceStatusEl.textContent = nextSource.isCustom
          ? `Custom-Quelle geladen: ${nextSource.displayLabel}`
          : `Standard-Quelle (${DEFAULT_REPO_OWNER}/${DEFAULT_REPO_NAME}) aktiv.`;
      }
      this.closeSourceSettings();
      this.showToast(
        nextSource.isCustom
          ? `Datenquelle gewechselt: ${nextSource.displayLabel}`
          : `Standard-Datenquelle (${DEFAULT_REPO_OWNER}/${DEFAULT_REPO_NAME}) geladen.`
      );
    }
  }

  async resetGeoJsonSource() {
    if (
      this.isEditMode &&
      this.hasUnsavedChanges() &&
      !window.confirm("Es gibt ungespeicherte Änderungen. Auf Standard-Quelle zurücksetzen und lokale Änderungen verwerfen?")
    ) {
      return;
    }

    if (this.sourceUrlInput) {
      this.sourceUrlInput.value = "";
    }
    const defaultSource = resolveGeoJsonSource("");
    this.applyGeoJsonSource(defaultSource, { persist: true, syncGitHubInputs: true });
    this.selectedFilterProfile = "__ALL__";
    if (this.entryDrawer && !this.entryDrawer.hidden) {
      this.closeDrawer();
    } else {
      this.cancelDrawMode();
      this.selectedFeatureId = null;
    }

    const loaded = await this.loadInitialData();
    if (loaded) {
      if (this.sourceStatusEl) {
        this.sourceStatusEl.textContent = `Auf Standard (${DEFAULT_REPO_OWNER}/${DEFAULT_REPO_NAME}) zurückgesetzt.`;
      }
      this.closeSourceSettings();
      this.showToast(`Standard-Datenquelle (${DEFAULT_REPO_OWNER}/${DEFAULT_REPO_NAME}) wiederhergestellt.`);
    }
  }

  showToast(message) {
    if (!this.toastEl) return;
    this.toastEl.textContent = message;
    this.toastEl.hidden = false;
    clearTimeout(this._toastTimer);
    this._toastTimer = setTimeout(() => {
      this.toastEl.hidden = true;
    }, 5000);
  }

  loadSavedToken() {
    if (!this.tokenInput || !this.rememberCheckbox) return;
    const localToken = window.localStorage.getItem(LOCAL_TOKEN_KEY);
    const sessionToken = window.sessionStorage.getItem(SESSION_TOKEN_KEY);
    if (localToken) {
      this.tokenInput.value = localToken;
      this.rememberCheckbox.checked = true;
    } else if (sessionToken) {
      this.tokenInput.value = sessionToken;
      this.rememberCheckbox.checked = false;
    }
    this.updateGhBadge();
  }

  persistToken() {
    if (!this.tokenInput || !this.rememberCheckbox) return;
    const token = this.tokenInput.value.trim();
    if (!token) {
      window.sessionStorage.removeItem(SESSION_TOKEN_KEY);
      window.localStorage.removeItem(LOCAL_TOKEN_KEY);
      this.updateGhBadge();
      return;
    }
    if (this.rememberCheckbox.checked) {
      window.localStorage.setItem(LOCAL_TOKEN_KEY, token);
      window.sessionStorage.removeItem(SESSION_TOKEN_KEY);
    } else {
      window.sessionStorage.setItem(SESSION_TOKEN_KEY, token);
      window.localStorage.removeItem(LOCAL_TOKEN_KEY);
    }
    this.updateGhBadge();
  }

  updateGhBadge() {
    if (!this.openGhModalBtn || !this.ghBadgeEl) return;
    const hasToken = Boolean(this.tokenInput?.value.trim());
    this.ghBadgeEl.textContent = hasToken ? "GitHub ✓" : "GitHub";
    this.openGhModalBtn.classList.toggle("tmap-pill--synced", hasToken);
  }

  initMap() {
    const canvas = this.root.querySelector("#travel-map-canvas");
    if (!window.L) {
      if (canvas) {
        canvas.textContent = "";
        const msg = createElement(
          "p",
          "tmap-status",
          "Karte konnte nicht geladen werden (Leaflet-Bibliothek nicht verfügbar)."
        );
        msg.style.padding = "1rem";
        canvas.appendChild(msg);
      }
      return;
    }
    this.map = window.L.map("travel-map-canvas", {
      center: [50.1109, 8.6821],
      zoom: 5
    });

    window.L.tileLayer("https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png", {
      maxZoom: 19,
      attribution: "&copy; OpenStreetMap contributors"
    }).addTo(this.map);

    this.featureLayerGroup = window.L.layerGroup().addTo(this.map);
    this.draftLayerGroup = window.L.layerGroup().addTo(this.map);

    this.map.on("popupclose", () => {
      if (this.activeFocusFeatureId) {
        this.clearFeatureFocus({ clearUrl: true });
      }
    });

    if (!this.isEditMode) {
      this.map.on("click", () => {
        if (this.activeFocusFeatureId) {
          this.clearFeatureFocus({ clearUrl: true });
        }
      });
    }

    if (this.isEditMode) {
      initMapSearch(this.root, this.map);
      this.map.on("click", (e) => this.handleMapClick(e));
      this.map.on("dblclick", (e) => this.handleMapDoubleClick(e));
    }
  }

  bindEvents() {
    // Public profile pills (event delegation)
    this.profileFilterPillsEl?.addEventListener("click", (e) => {
      const btn = e.target.closest("[data-profile-pill]");
      if (!btn) return;
      this.selectedFilterProfile = btn.getAttribute("data-profile-pill") || "__ALL__";
      this.renderProfileFilterPills();
      this.renderMap();
    });

    // GeoJSON data source settings popover
    this.openSourceSettingsBtn?.addEventListener("click", (e) => {
      e.stopPropagation();
      this.toggleSourceSettings();
    });
    this.closeSourceSettingsBtns.forEach((btn) => {
      btn.addEventListener("click", () => this.closeSourceSettings());
    });
    this.sourceFormEl?.addEventListener("submit", (e) => this.handleSourceSubmit(e));
    this.sourceResetBtn?.addEventListener("click", () => this.resetGeoJsonSource());
    this.sourceResetInlineBtn?.addEventListener("click", () => this.resetGeoJsonSource());
    document.addEventListener("click", (e) => {
      if (
        this.sourcePopoverEl &&
        !this.sourcePopoverEl.hidden &&
        this.sourceControlEl &&
        !this.sourceControlEl.contains(e.target)
      ) {
        this.closeSourceSettings();
      }
    });

    // Editor toolbar
    this.openProfilePickerBtn?.addEventListener("click", () => {
      this.renderProfilePicker();
      if (this.profilePicker) this.profilePicker.hidden = false;
      this.newProfileNameInput?.focus();
    });
    this.profileCreateForm?.addEventListener("submit", (e) => {
      e.preventDefault();
      this.addProfile();
    });
    this.profilePickerContinueBtn?.addEventListener("click", () => this.closeProfilePicker());

    // GitHub modal
    this.openGhModalBtn?.addEventListener("click", () => {
      this.updateUploadAvailability();
      if (this.ghModal) this.ghModal.hidden = false;
    });
    this.closeGhModalBtns.forEach((btn) => {
      btn.addEventListener("click", () => {
        if (this.ghModal) this.ghModal.hidden = true;
      });
    });
    this.ghModal?.addEventListener("click", (e) => {
      if (e.target === this.ghModal) this.ghModal.hidden = true;
    });
    this.ownerInput?.addEventListener("input", () => this.updateUploadAvailability());
    this.repoInput?.addEventListener("input", () => this.updateUploadAvailability());
    this.branchInput?.addEventListener("input", () => this.updateUploadAvailability());
    this.tokenInput?.addEventListener("change", () => this.persistToken());
    this.rememberCheckbox?.addEventListener("change", () => this.persistToken());
    this.clearTokenBtn?.addEventListener("click", () => {
      if (this.tokenInput) this.tokenInput.value = "";
      window.sessionStorage.removeItem(SESSION_TOKEN_KEY);
      window.localStorage.removeItem(LOCAL_TOKEN_KEY);
      this.updateGhBadge();
      if (this.ghStatusEl) this.ghStatusEl.textContent = "Token entfernt.";
    });
    this.verifyBtn?.addEventListener("click", () => this.verifyGitHub());

    // Drawing & entry drawer
    this.drawModeButtons.forEach((btn) => {
      btn.addEventListener("click", () => {
        const mode = btn.getAttribute("data-draw-mode");
        this.startDrawMode(mode);
      });
    });
    this.drawCancelBtn?.addEventListener("click", () => this.cancelDrawMode());
    this.finishStreetBtn?.addEventListener("click", () => this.finishStreetDrawing());
    this.closeDrawerBtn?.addEventListener("click", () => this.closeDrawer());
    this.saveFeatureBtn?.addEventListener("click", () => this.saveFeatureFromForm());
    this.deleteSelectedBtn?.addEventListener("click", () => this.deleteSelectedFeature());
    this.editGeometryBtn?.addEventListener("click", () => this.startGeometryEditing());
    this.deletePointBtn?.addEventListener("click", () => this.deleteGeometryPoint());
    this.cancelGeometryBtn?.addEventListener("click", () => this.finishGeometryEditing(true));
    this.finishGeometryBtn?.addEventListener("click", () => this.finishGeometryEditing(false));

    this.gpxFilesInput?.addEventListener("change", (e) => this.handleGpxFiles(e.target.files));
    this.pushBtn?.addEventListener("click", () => this.openUploadConfirmation());
    this.uploadCancelBtn?.addEventListener("click", () => {
      if (this.uploadConfirmation) this.uploadConfirmation.hidden = true;
    });
    this.confirmUploadBtn?.addEventListener("click", () => {
      if (this.uploadConfirmation) this.uploadConfirmation.hidden = true;
      this.pushToGitHub();
    });
    this.uploadConfirmation?.addEventListener("click", (e) => {
      if (e.target === this.uploadConfirmation) this.uploadConfirmation.hidden = true;
    });
    this.exportBtn?.addEventListener("click", () => this.exportGeoJsonFile());

    // Photo picker modal
    this.openPhotoPickerBtn?.addEventListener("click", () => this.openPhotoPicker());
    this.pickerSearchInput?.addEventListener("input", (e) => this.renderPickerGrid(e.target.value));
    this.pickerReloadBtn?.addEventListener("click", () => this.loadMediaImages(true));
    this.pickerBlogSelect?.addEventListener("change", (e) => {
      if (this.pickerBlogCustomInput) {
        this.pickerBlogCustomInput.value = e.target.value;
      }
    });
    this.pickerCloseBtn?.addEventListener("click", () => this.closePhotoPicker());
    this.pickerCancelBtn?.addEventListener("click", () => this.closePhotoPicker());
    this.pickerApplyBtn?.addEventListener("click", () => this.applyPhotoPickerSelection());
    this.pickerModal?.addEventListener("click", (e) => {
      if (e.target === this.pickerModal) this.closePhotoPicker();
    });

    // Lightbox modal
    this.lightboxCloseBtn?.addEventListener("click", () => this.closeLightbox());
    this.lightboxPrevBtn?.addEventListener("click", () => {
      if (this.lbIndex > 0) {
        this.lbIndex -= 1;
        this.updateLightboxView();
      }
    });
    this.lightboxNextBtn?.addEventListener("click", () => {
      if (this.lbIndex < this.lbPhotos.length - 1) {
        this.lbIndex += 1;
        this.updateLightboxView();
      }
    });
    this.lightboxModal?.addEventListener("click", (e) => {
      if (e.target === this.lightboxModal) this.closeLightbox();
    });

    document.addEventListener("keydown", (e) => {
      if (e.key !== "Escape") return;
      if (this.sourcePopoverEl && !this.sourcePopoverEl.hidden) {
        this.closeSourceSettings();
        this.openSourceSettingsBtn?.focus();
      } else if (this.lightboxModal && !this.lightboxModal.hidden) {
        this.closeLightbox();
      } else if (this.pickerModal && !this.pickerModal.hidden) {
        this.closePhotoPicker();
      } else if (this.ghModal && !this.ghModal.hidden) {
        this.ghModal.hidden = true;
      } else if (this.uploadConfirmation && !this.uploadConfirmation.hidden) {
        this.uploadConfirmation.hidden = true;
      } else if (this.profilePicker && !this.profilePicker.hidden) {
        this.closeProfilePicker();
      } else if (this.geometryEditing) {
        this.finishGeometryEditing(true);
      } else if (this.entryDrawer && !this.entryDrawer.hidden) {
        this.closeDrawer();
      } else if (this.activeFocusFeatureId) {
        this.clearFeatureFocus({ clearUrl: true, closePopup: true });
      }
    });
  }

  async loadInitialData() {
    const source = this.geoJsonSource || resolveGeoJsonSource("");
    this.uploadOriginalCollection = null;
    this.uploadBaselineCollection = null;
    this.uploadBaselineFeatures = null;

    let loaded = false;
    try {
      const res = await fetch(source.fetchUrl, { cache: "no-store" });
      if (!res.ok) {
        throw new Error(`HTTP ${res.status} beim Laden von ${source.fetchUrl}`);
      }
      const raw = await res.json();
      validateGeoJson(raw);
      this.collection = normalizeCollection(raw);
      this.uploadOriginalCollection = JSON.parse(JSON.stringify(raw));
      loaded = true;
    } catch (err) {
      this.collection = normalizeCollection({ type: "FeatureCollection", profiles: {}, features: [] });
      const errorMsg = `GeoJSON konnte nicht geladen werden (${source.displayLabel}): ${err.message}`;
      if (this.sourceStatusEl) {
        this.sourceStatusEl.textContent = errorMsg;
      }
      this.showToast(errorMsg);
    }

    this.syncProfileControls();
    if (this.uploadOriginalCollection) {
      this.uploadBaselineCollection = JSON.parse(JSON.stringify(this.collection));
      this.uploadBaselineFeatures = this.uploadBaselineCollection.features;
    }
    this.updateUploadAvailability();
    this.renderMap(true);
    if (this.isEditMode && this.profilePicker && !this._initialProfilePickerShown) {
      this._initialProfilePickerShown = true;
      this.profilePicker.hidden = false;
    }
    return loaded;
  }

  resolveFeatureProfileName(feat) {
    const props = feat?.properties || {};
    const rawName =
      (typeof props.profileName === "string" && props.profileName.trim()) ||
      (typeof props.profile === "string" && props.profile.trim()) ||
      "";
    const rawId = typeof props.profileId === "string" && props.profileId.trim()
      ? slugifyProfileId(props.profileId.trim())
      : "";

    if (rawName && this.collection.profiles[rawName]) {
      return rawName;
    }

    if (rawId) {
      const matchedEntry = Object.entries(this.collection.profiles).find(
        ([name, cfg]) => slugifyProfileId(cfg?.id || name) === rawId
      );
      if (matchedEntry) {
        return matchedEntry[0];
      }
    }

    if (rawName) {
      return rawName;
    }
    if (props.profileId && String(props.profileId).trim()) {
      return String(props.profileId).trim();
    }
    return "Anonym";
  }

  getProfileNames() {
    const names = Object.keys(this.collection.profiles);
    const hasAnonymousFeatures = this.collection.features.some(
      (f) => this.resolveFeatureProfileName(f) === "Anonym"
    );

    if (!names.includes("Jurek") && names.length === 0) {
      this.collection.profiles.Jurek = { id: "jurek", color: "#f97316" };
      names.unshift("Jurek");
    }

    if (hasAnonymousFeatures && !names.includes("Anonym")) {
      this.collection.profiles.Anonym = { id: "anonym", color: "#64748b" };
      names.push("Anonym");
    }

    return names;
  }

  syncProfileControls() {
    const profileNames = this.getProfileNames();
    this.activeProfile = profileNames.includes(this.activeProfile)
      ? this.activeProfile
      : (profileNames.includes("Jurek") ? "Jurek" : (profileNames[0] || "Jurek"));

    if (this.selectedFilterProfile !== "__ALL__" && !profileNames.includes(this.selectedFilterProfile)) {
      this.selectedFilterProfile = "__ALL__";
    }
    this.updateActiveProfileButton();
    this.renderProfilePicker();
    this.renderProfileFilterPills();
    this.updateUploadAvailability();
  }

  updateActiveProfileButton() {
    if (this.activeProfileNameEl) this.activeProfileNameEl.textContent = this.activeProfile;
    if (this.activeProfileColorEl) {
      this.activeProfileColorEl.style.backgroundColor = this.getProfileColor(this.activeProfile);
    }
    if (this.profilePickerContinueBtn) {
      this.profilePickerContinueBtn.textContent = `Weiter als ${this.activeProfile} →`;
    }
  }

  renderProfilePicker() {
    if (!this.profilePickerGrid) return;
    this.profilePickerGrid.textContent = "";

    this.getProfileNames().forEach((name) => {
      const color = this.getProfileColor(name);
      const card = createElement("article", "tmap-profile-card");
      const selectBtn = createElement("button", "tmap-profile-card__select");
      selectBtn.type = "button";
      selectBtn.setAttribute("aria-label", `${name} auswählen`);
      selectBtn.setAttribute("aria-pressed", String(name === this.activeProfile));
      selectBtn.addEventListener("click", () => this.setActiveProfile(name));

      const avatar = createElement("span", "tmap-profile-card__avatar");
      avatar.style.backgroundColor = color;
      avatar.textContent = name
        .split(/\s+/)
        .filter(Boolean)
        .slice(0, 2)
        .map((part) => part.charAt(0).toUpperCase())
        .join("");
      const profileName = createElement("span", "tmap-profile-card__name", name);
      const selectedLabel = createElement(
        "span",
        "tmap-profile-card__selected",
        name === this.activeProfile ? "Aktiv" : "Profil auswählen"
      );
      selectBtn.append(avatar, profileName, selectedLabel);
      if (name === this.activeProfile) card.classList.add("is-active");

      const colorLabel = createElement("label", "tmap-profile-card__color");
      colorLabel.appendChild(createElement("span", null, "Track-Farbe"));
      const colorInput = document.createElement("input");
      colorInput.type = "color";
      colorInput.value = color;
      colorInput.setAttribute("aria-label", `Track-Farbe für ${name}`);
      colorInput.addEventListener("input", () => this.updateProfileColor(name, colorInput.value));
      colorLabel.appendChild(colorInput);

      card.append(selectBtn, colorLabel);
      this.profilePickerGrid.appendChild(card);
    });
    this.updateActiveProfileButton();
  }

  setActiveProfile(name) {
    if (!this.getProfileNames().includes(name)) return;
    this.activeProfile = name;
    this.selectedFeatureId = null;
    this.activeFocusFeatureId = null;
    this.cancelDrawMode();
    this.clearFeatureForm();
    if (this.entryDrawer) this.entryDrawer.hidden = true;
    if (this.deleteSelectedBtn) this.deleteSelectedBtn.disabled = true;
    this.updateActiveProfileButton();
    this.renderProfilePicker();
    this.renderMap();
    this.closeProfilePicker();
  }

  closeProfilePicker() {
    if (this.profilePicker) this.profilePicker.hidden = true;
  }

  updateProfileColor(name, color) {
    const profile = this.collection.profiles[name];
    if (!profile) return;
    profile.color = color;
    this.collection.features.forEach((feat) => {
      if (!this.isFeatureOwnedByProfile(feat, name)) return;
      feat.properties = { ...feat.properties, color, profileColor: color };
    });
    this.updateActiveProfileButton();
    this.updateUploadAvailability();
    this.renderMap();
  }

  renderProfileFilterPills() {
    if (!this.profileFilterPillsEl) return;
    const profileNames = this.getProfileNames();
    this.profileFilterPillsEl.textContent = "";

    const allBtn = createElement(
      "button",
      `tmap-pill${this.selectedFilterProfile === "__ALL__" ? " is-active" : ""}`,
      "Alle"
    );
    allBtn.type = "button";
    allBtn.setAttribute("data-profile-pill", "__ALL__");
    this.profileFilterPillsEl.appendChild(allBtn);

    profileNames.forEach((name) => {
      const color = this.getProfileColor(name);
      const isActive = this.selectedFilterProfile === name;
      const btn = createElement("button", `tmap-pill${isActive ? " is-active" : ""}`);
      btn.type = "button";
      btn.setAttribute("data-profile-pill", name);

      const dot = createElement("span", "tmap-pill-dot");
      dot.style.backgroundColor = color;
      btn.appendChild(dot);
      btn.appendChild(document.createTextNode(name));
      this.profileFilterPillsEl.appendChild(btn);
    });
  }

  getFeaturePhotos(feat) {
    const props = feat?.properties || {};
    const list = [];
    if (Array.isArray(props.photos)) {
      props.photos.forEach((p) => {
        if (!p || typeof p !== "object") return;
        const url = sanitizeSafeUrl(p.url || p.rawUrl);
        if (!url) return;
        list.push({
          path: p.path || "",
          url,
          rawUrl: sanitizeSafeUrl(p.rawUrl),
          name: p.name || props.title || "Foto",
          blogUrl: sanitizeSafeUrl(p.blogUrl),
          blogTitle: p.blogTitle || ""
        });
      });
    }
    const manualUrl = sanitizeSafeUrl(props.photo);
    if (manualUrl && !list.some((p) => p.url === manualUrl || p.rawUrl === manualUrl)) {
      list.push({
        path: "",
        url: manualUrl,
        rawUrl: "",
        name: props.title || "Foto",
        blogUrl: "",
        blogTitle: ""
      });
    }
    return list;
  }

  getFilteredFeatures() {
    if (this.isEditMode) {
      return this.collection.features.filter((feat) => this.isFeatureOwnedByActiveProfile(feat));
    }
    if (this.selectedFilterProfile === "__ALL__") {
      return this.collection.features;
    }
    return this.collection.features.filter((feat) => {
      const profile = this.resolveFeatureProfileName(feat);
      return profile === this.selectedFilterProfile;
    });
  }

  isFeatureOwnedByProfile(feat, profileName) {
    return this.resolveFeatureProfileName(feat) === profileName;
  }

  isFeatureOwnedByActiveProfile(feat) {
    return this.isFeatureOwnedByProfile(feat, this.activeProfile);
  }

  getFeatureColor(feat) {
    const props = feat?.properties || {};
    const profile = this.resolveFeatureProfileName(feat);
    if (typeof props.profileColor === "string" && props.profileColor.trim()) {
      return props.profileColor.trim();
    }
    if (typeof props.color === "string" && props.color.trim()) {
      return props.color.trim();
    }
    return this.getProfileColor(profile);
  }

  createPhotoMarkerIcon(photos, locationName, color) {
    const count = photos.length;
    const firstPhoto = photos[0];
    const isMulti = count > 1;
    const size = 32 + Math.min(8, Math.floor(Math.log2(count)) * 2);

    const wrapper = createElement("div", `tmap-photo-pin${isMulti ? " is-multi" : ""}`);
    wrapper.style.borderColor = color;

    if (isMulti) {
      wrapper.appendChild(createElement("span", "tmap-photo-pin__stack"));
    }

    const inner = createElement("div", "tmap-photo-pin__inner");
    const img = document.createElement("img");
    img.alt = locationName || firstPhoto.name || "Foto-Marker";
    img.loading = "lazy";
    img.referrerPolicy = "no-referrer";
    attachImageFallback(img, firstPhoto.rawUrl);
    img.src = firstPhoto.url;
    inner.appendChild(img);
    wrapper.appendChild(inner);

    if (isMulti) {
      const badge = createElement("span", "tmap-photo-pin__badge", `${count}×`);
      badge.title = `${count} Fotos`;
      wrapper.appendChild(badge);
    }

    return window.L.divIcon({
      html: wrapper,
      className: "tmap-photo-marker-wrapper",
      iconSize: [size, size],
      iconAnchor: [size / 2, size / 2],
      popupAnchor: [0, -size / 2]
    });
  }

  getTrackMidpoint(points) {
    const projected = points.map((point) => this.map.project(point, 0));
    const distances = projected.slice(1).map((point, index) => point.distanceTo(projected[index]));
    const total = distances.reduce((sum, distance) => sum + distance, 0);
    if (total === 0) return points[0];
    let remaining = total / 2;
    for (let i = 0; i < distances.length; i += 1) {
      if (remaining <= distances[i] && distances[i] > 0) {
        const ratio = remaining / distances[i];
        const start = projected[i];
        const point = start.add(projected[i + 1].subtract(start).multiplyBy(ratio));
        return this.map.unproject(point, 0);
      }
      remaining -= distances[i];
    }
    return points[points.length - 1];
  }

  findFeatureByReferenceId(referenceId) {
    const targetId = String(referenceId || "").trim();
    if (!targetId) return null;
    return this.collection.features.find((feat) => {
      const propId = typeof feat?.properties?.id === "string" ? feat.properties.id.trim() : "";
      const featId = typeof feat?.id === "string" ? feat.id.trim() : String(feat?.id || "").trim();
      return propId === targetId || featId === targetId;
    }) || null;
  }

  getFeatureLinkId(feat) {
    if (!feat) return "";
    const propId = typeof feat.properties?.id === "string" ? feat.properties.id.trim() : "";
    if (propId) return propId;
    return typeof feat.id === "string" ? feat.id.trim() : String(feat.id || "").trim();
  }

  setFeatureUrlParam(feat) {
    writeFeatureIdToUrl(this.getFeatureLinkId(feat));
  }

  applyFeatureFocusState(targetFeatureId = null) {
    const focusId = String(targetFeatureId || "").trim();
    this.activeFocusFeatureId = focusId || null;
    const hasFocus = Boolean(this.activeFocusFeatureId);

    this.renderedFeatureItems.forEach((item) => {
      const isFocused = hasFocus && item.id === this.activeFocusFeatureId;
      const isDimmed = hasFocus && !isFocused;

      if (item.polyline && typeof item.polyline.setStyle === "function") {
        if (!hasFocus) {
          item.polyline.setStyle(item.baseLineStyle);
        } else if (isFocused) {
          item.polyline.setStyle({
            ...item.baseLineStyle,
            weight: Math.max((item.baseLineStyle.weight || 5) + 2, 7),
            opacity: 0.96
          });
        } else {
          item.polyline.setStyle({
            ...item.baseLineStyle,
            weight: Math.max((item.baseLineStyle.weight || 5) - 2, 3),
            opacity: 0.22
          });
        }
      }

      if (item.circleMarker && typeof item.circleMarker.setStyle === "function") {
        if (!hasFocus) {
          item.circleMarker.setStyle(item.baseCircleStyle);
        } else if (isFocused) {
          item.circleMarker.setStyle({
            ...item.baseCircleStyle,
            radius: Math.max((item.baseCircleStyle.radius || 8) + 2, 10),
            opacity: 1,
            fillOpacity: 1
          });
        } else {
          item.circleMarker.setStyle({
            ...item.baseCircleStyle,
            opacity: 0.25,
            fillOpacity: 0.22
          });
        }
      }

      item.markers.forEach((marker) => {
        const el = marker?.getElement?.();
        if (el?.classList) {
          el.classList.toggle("tmap-focus-dimmed", isDimmed);
          el.classList.toggle("tmap-focus-active", isFocused);
        }
      });

      if (isFocused) {
        if (item.polyline && typeof item.polyline.bringToFront === "function") {
          item.polyline.bringToFront();
        }
        if (item.circleMarker && typeof item.circleMarker.bringToFront === "function") {
          item.circleMarker.bringToFront();
        }
        item.markers.forEach((marker) => {
          if (typeof marker.setZIndexOffset === "function") {
            marker.setZIndexOffset(500);
          }
        });
      } else {
        item.markers.forEach((marker) => {
          if (typeof marker.setZIndexOffset === "function") {
            marker.setZIndexOffset(0);
          }
        });
      }
    });
  }

  focusFeature(feat, { updateUrl = true } = {}) {
    if (!feat) return;
    if (updateUrl) {
      this.setFeatureUrlParam(feat);
    }
    this.applyFeatureFocusState(feat.id);
  }

  clearFeatureFocus({ clearUrl = true, closePopup = false } = {}) {
    this.activeFocusFeatureId = null;
    this.applyFeatureFocusState(null);
    if (clearUrl) {
      writeFeatureIdToUrl("");
    }
    if (closePopup && this.map) {
      this.map.closePopup();
    }
  }

  renderMap(fitBounds = true) {
    if (!this.map || !this.featureLayerGroup) {
      return;
    }
    this.featureLayerGroup.clearLayers();
    this.renderedFeatureItems = [];

    const initialTargetId = this.pendingInitialFeatureId;
    if (initialTargetId) {
      this.pendingInitialFeatureId = "";
    }

    const initialTargetFeature = initialTargetId
      ? this.findFeatureByReferenceId(initialTargetId)
      : null;

    if (initialTargetFeature) {
      if (this.isEditMode) {
        const targetProfile = this.resolveFeatureProfileName(initialTargetFeature);
        if (targetProfile && this.collection.profiles[targetProfile] && this.activeProfile !== targetProfile) {
          this.activeProfile = targetProfile;
          this.updateActiveProfileButton();
          this.renderProfilePicker();
        }
      } else if (this.selectedFilterProfile !== "__ALL__") {
        const targetProfile = this.resolveFeatureProfileName(initialTargetFeature);
        if (targetProfile !== this.selectedFilterProfile) {
          this.selectedFilterProfile = "__ALL__";
          this.renderProfileFilterPills();
        }
      }
    }

    const visible = this.getFilteredFeatures();
    const bounds = [];
    let focusedTarget = null;

    visible.forEach((feat) => {
      if (this.geometryDraft && feat.id === this.selectedFeatureId) return;
      const color = this.getFeatureColor(feat);
      const props = feat.properties || {};
      const photos = this.getFeaturePhotos(feat);
      const isInitialTarget = Boolean(initialTargetFeature && feat === initialTargetFeature);
      const renderedItem = {
        id: feat.id,
        polyline: null,
        baseLineStyle: null,
        circleMarker: null,
        baseCircleStyle: null,
        markers: []
      };

      const handleFeatureSelect = () => {
        this.focusFeature(feat, { updateUrl: true });
        if (this.isEditMode) {
          this.selectFeature(feat.id);
        }
      };

      if (feat.geometry.type === "Point") {
        const [lon, lat] = feat.geometry.coordinates;
        if (!Number.isFinite(lat) || !Number.isFinite(lon)) return;
        let popupOpenTarget = null;
        if (photos.length > 0) {
          const marker = window.L.marker([lat, lon], {
            icon: this.createPhotoMarkerIcon(photos, props.title || props.name || "Location", color)
          });
          marker.bindPopup(() => this.buildPopupNode(feat, color));
          marker.on("click", handleFeatureSelect);
          marker.addTo(this.featureLayerGroup);
          renderedItem.markers.push(marker);
          popupOpenTarget = marker;
        } else {
          const baseCircleStyle = {
            radius: 8,
            fillColor: color,
            color: "#0f172a",
            weight: 2,
            opacity: 1,
            fillOpacity: 0.9
          };
          const circle = window.L.circleMarker([lat, lon], baseCircleStyle);
          circle.bindPopup(() => this.buildPopupNode(feat, color));
          circle.on("click", handleFeatureSelect);
          circle.addTo(this.featureLayerGroup);
          renderedItem.circleMarker = circle;
          renderedItem.baseCircleStyle = baseCircleStyle;
          popupOpenTarget = circle;
        }
        this.renderedFeatureItems.push(renderedItem);
        bounds.push([lat, lon]);
        if (isInitialTarget) {
          focusedTarget = { feat, layer: popupOpenTarget, bounds: [[lat, lon]] };
        }
      } else if (feat.geometry.type === "LineString") {
        const latLngs = feat.geometry.coordinates
          .map(([lon, lat]) => [lat, lon])
          .filter(([lat, lon]) => Number.isFinite(lat) && Number.isFinite(lon));
        if (latLngs.length < 2) return;
        const baseLineStyle = {
          color,
          weight: 5,
          opacity: 0.85
        };
        const line = window.L.polyline(latLngs, baseLineStyle);
        line.bindPopup(() => this.buildPopupNode(feat, color));
        line.on("click", handleFeatureSelect);
        line.addTo(this.featureLayerGroup);
        renderedItem.polyline = line;
        renderedItem.baseLineStyle = baseLineStyle;
        let focusLayer = line;
        if (photos.length > 0) {
          const marker = window.L.marker(this.getTrackMidpoint(latLngs), {
            icon: this.createPhotoMarkerIcon(photos, props.title || props.name || "Track", color)
          });
          marker.bindPopup(() => this.buildPopupNode(feat, color));
          marker.on("click", handleFeatureSelect);
          marker.addTo(this.featureLayerGroup);
          renderedItem.markers.push(marker);
          focusLayer = marker;
        }
        this.renderedFeatureItems.push(renderedItem);
        latLngs.forEach((pt) => bounds.push(pt));
        if (isInitialTarget) {
          focusedTarget = { feat, layer: focusLayer, bounds: latLngs };
        }
      }
    });

    if (focusedTarget) {
      if (focusedTarget.bounds.length === 1) {
        this.map.setView(focusedTarget.bounds[0], Math.max(this.map.getZoom(), 15));
      } else {
        this.map.fitBounds(focusedTarget.bounds, { padding: [48, 48], maxZoom: 15 });
      }
      this.focusFeature(focusedTarget.feat, { updateUrl: true });
      focusedTarget.layer.openPopup();
    } else {
      if (initialTargetId) {
        this.showToast("Referenzierter Eintrag wurde nicht gefunden.");
      }
      if (this.activeFocusFeatureId) {
        this.applyFeatureFocusState(this.activeFocusFeatureId);
      }
      if (fitBounds && bounds.length > 0 && !this.drawMode) {
        this.map.fitBounds(bounds, { padding: [32, 32], maxZoom: 15 });
      }
    }
  }

  buildPopupNode(feat, color) {
    const props = feat.properties || {};
    const photos = this.getFeaturePhotos(feat);
    const locationName = props.title || props.name || "Eintrag";
    const profileName = this.resolveFeatureProfileName(feat);

    const wrap = createElement("div", "tmap-popup");
    let badgeText = props.category === "street" ? "Track" : "Location";
    if (photos.length > 1) {
      badgeText = `${photos.length} Fotos`;
    } else if (photos.length === 1) {
      badgeText = "Foto";
    }
    wrap.appendChild(createElement("span", "tmap-popup__badge", badgeText));
    wrap.appendChild(createElement("br"));

    const title = createElement("strong", null, locationName);
    const meta = createElement(
      "div",
      null,
      `Profil: ${profileName} · Typ: ${props.category === "street" ? "Track" : "Location"}`
    );
    meta.style.color = color;
    wrap.appendChild(title);
    wrap.appendChild(createElement("br"));
    wrap.appendChild(meta);

    const displayDate = props.date || props.visitedAt || "";
    if (displayDate) {
      wrap.appendChild(createElement("div", null, `Datum: ${displayDate}`));
    }
    if (props.notes) {
      wrap.appendChild(createElement("p", null, props.notes));
    }

    if (photos.length > 0) {
      const gallery = createElement("div", "tmap-popup__gallery");
      photos.forEach((photo, idx) => {
        const btn = createElement("button", "tmap-popup__thumb-btn");
        btn.type = "button";
        btn.title = "Klicken zum Vergrößern";

        const img = document.createElement("img");
        img.alt = photo.name || locationName;
        img.loading = "lazy";
        img.referrerPolicy = "no-referrer";
        attachImageFallback(img, photo.rawUrl);
        img.src = photo.url;

        btn.appendChild(img);
        btn.addEventListener("click", (e) => {
          e.stopPropagation();
          this.openLightbox(photos, idx, locationName);
        });
        gallery.appendChild(btn);
      });
      wrap.appendChild(gallery);
      wrap.appendChild(
        createElement("div", "tmap-popup__hint", "Bild anklicken zum Vergrößern & für den Blog-Link.")
      );
    }

    return wrap;
  }

  openLightbox(photos, startIndex = 0, locationName = "") {
    if (!this.lightboxModal || !Array.isArray(photos) || photos.length === 0) return;
    this.lbPhotos = photos.map((p) => ({ ...p, locationName }));
    this.lbIndex = Math.max(0, Math.min(startIndex, this.lbPhotos.length - 1));
    this.updateLightboxView();
    this.lightboxModal.hidden = false;
  }

  updateLightboxView() {
    const photo = this.lbPhotos[this.lbIndex];
    if (!photo) return;

    this.lightboxImgEl.dataset.fallbackTried = "";
    this.lightboxImgEl.referrerPolicy = "no-referrer";
    attachImageFallback(this.lightboxImgEl, photo.rawUrl);
    this.lightboxImgEl.src = photo.url;
    this.lightboxImgEl.alt = photo.name || photo.locationName || "Verknüpftes Foto";

    this.lightboxTitleEl.textContent = photo.locationName || photo.name || "Fotoansicht";
    this.lightboxCaptionEl.textContent = photo.blogTitle ? `Eintrag: ${photo.blogTitle}` : (photo.name || "");

    this.lightboxBlogLinkEl.href = getSupportedBlogUrl(photo.blogUrl);

    if (this.lbPhotos.length > 1) {
      this.lightboxNavEl.hidden = false;
      this.lightboxCounterEl.textContent = `Bild ${this.lbIndex + 1} von ${this.lbPhotos.length}`;
      this.lightboxPrevBtn.disabled = this.lbIndex === 0;
      this.lightboxNextBtn.disabled = this.lbIndex === this.lbPhotos.length - 1;
    } else {
      this.lightboxNavEl.hidden = true;
    }
  }

  closeLightbox() {
    if (!this.lightboxModal) return;
    this.lightboxModal.hidden = true;
    this.lightboxImgEl.src = "";
  }

  openDrawer(headingText) {
    if (!this.entryDrawer) return;
    if (this.drawerTitleEl && headingText) {
      this.drawerTitleEl.textContent = headingText;
    }
    this.entryDrawer.hidden = false;
  }

  closeDrawer() {
    if (!this.entryDrawer) return;
    this.entryDrawer.hidden = true;
    const hadGeometryDraft = Boolean(this.geometryDraft);
    this.cancelDrawMode();
    this.selectedFeatureId = null;
    this.clearFeatureFocus({ clearUrl: true, closePopup: false });
    if (this.deleteSelectedBtn) this.deleteSelectedBtn.disabled = true;
    if (hadGeometryDraft) this.renderMap(false);
  }

  renderDraftPhotosList() {
    if (!this.featurePhotosListEl || !this.featurePhotoCountEl) return;
    this.featurePhotoCountEl.textContent = String(this.draftPhotos.length);
    this.featurePhotosListEl.textContent = "";

    if (this.draftPhotos.length === 0) {
      this.featurePhotosListEl.appendChild(
        createElement("p", "tmap-card__hint", "Noch keine Fotos verknüpft.")
      );
      return;
    }

    this.draftPhotos.forEach((photo, index) => {
      const item = createElement("div", "tmap-photo-item");

      const img = document.createElement("img");
      img.alt = photo.name || "Foto";
      img.loading = "lazy";
      img.referrerPolicy = "no-referrer";
      attachImageFallback(img, photo.rawUrl);
      img.src = sanitizeSafeUrl(photo.url) || sanitizeSafeUrl(photo.rawUrl);
      item.appendChild(img);

      const meta = createElement("div", "tmap-photo-item__meta");
      const titleText = photo.blogTitle ? `${photo.name} (${photo.blogTitle})` : photo.name;
      meta.appendChild(createElement("div", "tmap-photo-item__title", titleText || "Foto"));
      meta.appendChild(
        createElement("div", "tmap-photo-item__url", photo.blogUrl || DEFAULT_BLOG_URL)
      );
      item.appendChild(meta);

      const removeBtn = createElement("button", "tmap-pill tmap-pill--ghost", "Entfernen");
      removeBtn.type = "button";
      removeBtn.addEventListener("click", () => {
        this.draftPhotos.splice(index, 1);
        this.renderDraftPhotosList();
      });
      item.appendChild(removeBtn);

      this.featurePhotosListEl.appendChild(item);
    });
  }

  selectFeature(featureId) {
    if (!this.isEditMode || this.geometryEditing) return;
    const feat = this.collection.features.find((f) => f.id === featureId);
    if (!feat || !this.isFeatureOwnedByActiveProfile(feat)) return;
    const hadGeometryDraft = Boolean(this.geometryDraft);
    this.cancelDrawMode();
    if (hadGeometryDraft) this.renderMap(false);
    this.selectedFeatureId = featureId;
    this.focusFeature(feat, { updateUrl: true });
    if (this.deleteSelectedBtn) this.deleteSelectedBtn.disabled = !feat;

    const props = feat.properties || {};

    this.titleInput.value = props.title || props.name || "";
    this.categorySelect.value = props.category || (feat.geometry.type === "LineString" ? "street" : "place");
    this.dateInput.value = props.date || props.visitedAt || new Date().toISOString().slice(0, 10);
    this.notesInput.value = props.notes || "";

    this.draftPhotos = Array.isArray(props.photos) ? props.photos.map((p) => ({ ...p })) : [];
    this.renderDraftPhotosList();
    this.photoInput.value = this.draftPhotos.length > 0 ? "" : (props.photo || "");
    if (this.geometryControl) {
      this.geometryControl.hidden = !["Point", "LineString"].includes(feat.geometry?.type);
    }
    if (this.editGeometryBtn) {
      this.editGeometryBtn.textContent = feat.geometry?.type === "Point" ? "Position bearbeiten" : "Punkte bearbeiten";
    }
    this.openDrawer("Eintrag bearbeiten");
  }

  startGeometryEditing() {
    const feat = this.collection.features.find((f) => f.id === this.selectedFeatureId);
    if (!this.map || !this.draftLayerGroup || !feat || !this.isFeatureOwnedByActiveProfile(feat)) return;
    if (!this.geometryDraft) {
      const type = feat.geometry?.type;
      const points = type === "Point" ? [feat.geometry.coordinates] :
        (type === "LineString" ? feat.geometry.coordinates : null);
      if (!Array.isArray(points) || points.length < (type === "Point" ? 1 : 2) ||
          points.some((point) => !Array.isArray(point) || !Number.isFinite(point[0]) || !Number.isFinite(point[1]))) {
        this.showToast("Die Koordinaten dieses Eintrags können nicht bearbeitet werden.");
        return;
      }
      this.geometryDraft = { type, points: points.map((point) => [...point]) };
    }

    this.geometryEditing = true;
    this.selectedPointIndex = null;
    if (this.entryDrawer) this.entryDrawer.hidden = true;
    if (this.geometryToolbar) this.geometryToolbar.hidden = false;
    this.map.closePopup();
    this.renderMap(false);
    this.renderGeometryDraft();
  }

  renderGeometryDraft() {
    if (!this.geometryDraft || !this.draftLayerGroup) return;
    this.draftLayerGroup.clearLayers();
    this.geometryMarkers = [];
    this.geometryPreview = null;
    const points = this.geometryDraft.points;
    const latLngs = points.map(([lng, lat]) => [lat, lng]);
    const color = this.getProfileColor(this.activeProfile);

    if (this.geometryDraft.type === "LineString") {
      this.geometryPreview = window.L.polyline(latLngs, {
        color, weight: 5, opacity: 0.9, dashArray: "6 4", interactive: false
      }).addTo(this.draftLayerGroup);
    } else if (!this.geometryEditing) {
      window.L.circleMarker(latLngs[0], {
        radius: 8, color, fillColor: color, fillOpacity: 0.9, interactive: false
      }).addTo(this.draftLayerGroup);
    }

    if (this.geometryEditing) {
      points.forEach(([lng, lat], index) => {
        const marker = window.L.marker([lat, lng], {
          draggable: true,
          title: this.geometryDraft.type === "Point" ? "Location verschieben" : `Punkt ${index + 1} auswählen oder verschieben`,
          icon: window.L.divIcon({
            className: "tmap-geometry-point",
            html: "<span></span>",
            iconSize: [28, 28],
            iconAnchor: [14, 14]
          })
        });
        marker.on("click", () => this.selectGeometryPoint(index));
        marker.on("dragstart", () => this.selectGeometryPoint(index));
        marker.on("drag", () => {
          const position = marker.getLatLng();
          const point = this.geometryDraft.points[index];
          point[0] = Number(position.lng.toFixed(6));
          point[1] = Number(position.lat.toFixed(6));
          if (this.geometryPreview) {
            this.geometryPreview.setLatLngs(this.geometryDraft.points.map(([lon, latitude]) => [latitude, lon]));
          }
        });
        marker.addTo(this.draftLayerGroup);
        this.geometryMarkers.push(marker);
      });
    }
    this.updateGeometryControls();
  }

  selectGeometryPoint(index) {
    if (!this.geometryEditing || !this.geometryDraft || !this.geometryDraft.points[index]) return;
    this.selectedPointIndex = index;
    this.geometryMarkers.forEach((marker, markerIndex) => {
      marker.getElement()?.classList.toggle("is-selected", markerIndex === index);
    });
    this.updateGeometryControls();
  }

  updateGeometryControls() {
    if (!this.geometryDraft) return;
    const isTrack = this.geometryDraft.type === "LineString";
    const count = this.geometryDraft.points.length;
    if (this.geometryStatus) {
      if (!isTrack) {
        this.geometryStatus.textContent = "Location auf der Karte an die richtige Position ziehen.";
      } else if (this.selectedPointIndex === null) {
        this.geometryStatus.textContent = `${count} Punkte. Punkt antippen oder ziehen; zum Auswählen gegebenenfalls heranzoomen.`;
      } else if (count <= 2) {
        this.geometryStatus.textContent = `Punkt ${this.selectedPointIndex + 1} von ${count}. Ein Track benötigt mindestens zwei Punkte.`;
      } else {
        this.geometryStatus.textContent = `Punkt ${this.selectedPointIndex + 1} von ${count} ausgewählt. Zum Verschieben ziehen.`;
      }
    }
    if (this.deletePointBtn) {
      this.deletePointBtn.hidden = !isTrack;
      this.deletePointBtn.disabled = this.selectedPointIndex === null || count <= 2;
    }
  }

  deleteGeometryPoint() {
    if (!this.geometryEditing || this.geometryDraft?.type !== "LineString" || this.selectedPointIndex === null) return;
    if (this.geometryDraft.points.length <= 2) {
      this.showToast("Ein Track benötigt mindestens zwei Punkte.");
      return;
    }
    this.geometryDraft.points.splice(this.selectedPointIndex, 1);
    this.selectedPointIndex = null;
    this.renderGeometryDraft();
  }

  finishGeometryEditing(discard) {
    if (!this.geometryEditing || !this.geometryDraft) return;
    this.geometryEditing = false;
    if (this.geometryToolbar) this.geometryToolbar.hidden = true;
    const feat = this.collection.features.find((f) => f.id === this.selectedFeatureId);
    const coordinates = this.geometryDraft.type === "Point" ? this.geometryDraft.points[0] : this.geometryDraft.points;
    if (discard || !feat || JSON.stringify(coordinates) === JSON.stringify(feat.geometry.coordinates)) {
      this.geometryDraft = null;
      this.draftLayerGroup?.clearLayers();
      this.renderMap(false);
    } else {
      this.renderGeometryDraft();
    }
    if (this.geometryDraftHint) this.geometryDraftHint.hidden = !this.geometryDraft;
    if (this.entryDrawer) this.entryDrawer.hidden = false;
  }

  clearFeatureForm() {
    if (!this.titleInput) return;
    this.titleInput.value = "";
    this.categorySelect.value = "place";
    this.dateInput.value = new Date().toISOString().slice(0, 10);
    this.notesInput.value = "";
    this.photoInput.value = "";
    this.draftPhotos = [];
    if (this.geometryControl) this.geometryControl.hidden = true;
    this.renderDraftPhotosList();
  }

  startDrawMode(mode) {
    const hadGeometryDraft = Boolean(this.geometryDraft);
    this.cancelDrawMode();
    this.selectedFeatureId = null;
    this.clearFeatureFocus({ clearUrl: true, closePopup: true });
    if (hadGeometryDraft) this.renderMap(false);
    if (this.deleteSelectedBtn) this.deleteSelectedBtn.disabled = true;
    this.clearFeatureForm();
    if (this.entryDrawer) this.entryDrawer.hidden = true;

    this.drawMode = mode;
    this.drawModeButtons.forEach((btn) => {
      btn.classList.toggle("is-active", btn.getAttribute("data-draw-mode") === mode);
    });
    if (this.categorySelect) {
      this.categorySelect.value = mode === "street" ? "street" : "place";
    }
    if (this.drawBannerEl) this.drawBannerEl.hidden = false;
    if (mode === "place") {
      if (this.drawHintEl) this.drawHintEl.textContent = "Klicke auf die Karte, um die Location zu setzen.";
      if (this.finishStreetBtn) this.finishStreetBtn.hidden = true;
    } else {
      if (this.drawHintEl) {
        this.drawHintEl.textContent = "Punkte auf der Karte klicken · Doppelklick oder „Abschließen“.";
      }
      if (this.finishStreetBtn) this.finishStreetBtn.hidden = false;
    }
  }

  cancelDrawMode() {
    this.drawMode = null;
    this.draftPoints = [];
    this.draftMarker = null;
    this.draftPolyline = null;
    this.geometryDraft = null;
    this.geometryEditing = false;
    this.geometryMarkers = [];
    this.selectedPointIndex = null;
    this.geometryPreview = null;
    if (this.geometryToolbar) this.geometryToolbar.hidden = true;
    if (this.geometryDraftHint) this.geometryDraftHint.hidden = true;
    this.drawModeButtons.forEach((btn) => btn.classList.remove("is-active"));
    if (this.finishStreetBtn) this.finishStreetBtn.hidden = true;
    if (this.drawBannerEl) this.drawBannerEl.hidden = true;
    if (this.draftLayerGroup) {
      this.draftLayerGroup.clearLayers();
    }
  }

  handleMapClick(e) {
    if (!this.drawMode || !this.draftLayerGroup) return;
    const { lat, lng } = e.latlng;
    const coord = [Number(lng.toFixed(6)), Number(lat.toFixed(6))];

    if (this.drawMode === "place") {
      this.draftLayerGroup.clearLayers();
      this.draftPoints = [coord];
      this.draftMarker = window.L.circleMarker([lat, lng], {
        radius: 8,
        color: this.getProfileColor(this.activeProfile),
        fillColor: this.getProfileColor(this.activeProfile),
        fillOpacity: 0.9
      }).addTo(this.draftLayerGroup);
      this.drawMode = null;
      this.drawModeButtons.forEach((btn) => btn.classList.remove("is-active"));
      if (this.drawBannerEl) this.drawBannerEl.hidden = true;
      this.openDrawer("Neue Location");
      this.titleInput?.focus();
    } else if (this.drawMode === "street") {
      this.draftPoints.push(coord);
      const latLngs = this.draftPoints.map(([lo, la]) => [la, lo]);
      if (!this.draftPolyline) {
        this.draftPolyline = window.L.polyline(latLngs, {
          color: this.getProfileColor(this.activeProfile),
          weight: 5,
          dashArray: "6 4"
        }).addTo(this.draftLayerGroup);
      } else {
        this.draftPolyline.setLatLngs(latLngs);
      }
      if (this.drawHintEl) {
        this.drawHintEl.textContent = `${this.draftPoints.length} Punkte · weiter klicken oder „Abschließen“.`;
      }
    }
  }

  handleMapDoubleClick(e) {
    if (this.drawMode === "street" && this.draftPoints.length >= 2) {
      window.L.DomEvent.stopPropagation(e);
      this.finishStreetDrawing();
    }
  }

  finishStreetDrawing() {
    if (this.draftPoints.length < 2) {
      this.showToast("Bitte mindestens 2 Punkte für einen Track setzen.");
      return;
    }
    this.drawMode = null;
    this.drawModeButtons.forEach((btn) => btn.classList.remove("is-active"));
    if (this.finishStreetBtn) this.finishStreetBtn.hidden = true;
    if (this.drawBannerEl) this.drawBannerEl.hidden = true;
    this.openDrawer("Neuer Track");
    this.titleInput?.focus();
  }

  getProfileColor(profile) {
    if (this.collection.profiles[profile]?.color) {
      return this.collection.profiles[profile].color;
    }
    const slug = slugifyProfileId(profile);
    const matched = Object.entries(this.collection.profiles).find(
      ([name, cfg]) => slugifyProfileId(cfg?.id || name) === slug
    );
    return matched?.[1]?.color || "#2563eb";
  }

  getProfileId(profile) {
    return this.collection.profiles[profile]?.id || slugifyProfileId(profile) || "anonym";
  }

  addProfile() {
    const name = this.newProfileNameInput?.value.trim() || "";
    const color = this.newProfileColorInput?.value || "#2563eb";
    if (!name) {
      this.showToast("Bitte einen Profilnamen eingeben.");
      return;
    }
    if (this.collection.profiles[name]) {
      this.showToast("Ein Profil mit diesem Namen existiert bereits.");
      this.newProfileNameInput?.focus();
      return;
    }
    const id = slugifyProfileId(name) || `profile-${Date.now()}`;
    this.collection.profiles[name] = { id, color };
    if (this.newProfileNameInput) this.newProfileNameInput.value = "";
    this.syncProfileControls();
    this.setActiveProfile(name);
    this.showToast(`Profil „${name}“ hinzugefügt.`);
  }

  saveFeatureFromForm() {
    const title = this.titleInput.value.trim();
    if (!title) {
      this.showToast("Bitte zuerst einen Titel eingeben.");
      this.titleInput.focus();
      return;
    }

    const profile = this.activeProfile || "Jurek";
    const profileId = this.getProfileId(profile);
    const color = this.getProfileColor(profile);
    const category = this.categorySelect.value === "street" ? "street" : "place";
    const date = this.dateInput.value || new Date().toISOString().slice(0, 10);
    const notes = this.notesInput.value.trim();
    const manualPhoto = this.photoInput.value.trim();
    const linkedPhotos = this.draftPhotos.map((p) => ({ ...p }));
    const primaryPhoto = manualPhoto || linkedPhotos[0]?.url || "";

    if (this.draftPoints.length > 0) {
      if (category === "street" && this.draftPoints.length < 2) {
        this.showToast("Ein Track benötigt mindestens 2 Punkte auf der Karte.");
        return;
      }

      const isStreet = this.draftPoints.length >= 2;
      const geometry = isStreet
        ? { type: "LineString", coordinates: [...this.draftPoints] }
        : { type: "Point", coordinates: this.draftPoints[0] };
      const effectiveCategory = isStreet ? "street" : "place";
      this.categorySelect.value = effectiveCategory;

      const props = {
        title,
        name: title,
        category: effectiveCategory,
        profile,
        profileId,
        profileName: profile,
        color,
        profileColor: color,
        date,
        visitedAt: date,
        notes,
        photo: primaryPhoto
      };
      if (linkedPhotos.length > 0) {
        props.photos = linkedPhotos;
      }

      const newFeat = {
        type: "Feature",
        id: `feat-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
        geometry,
        properties: props
      };
      this.collection.features.push(newFeat);
      this.cancelDrawMode();
      this.selectedFeatureId = null;
      this.clearFeatureFocus({ clearUrl: true, closePopup: false });
      if (this.entryDrawer) this.entryDrawer.hidden = true;
      this.showToast("Eintrag übernommen (noch nicht gepusht).");
    } else if (this.selectedFeatureId) {
      const existing = this.collection.features.find((f) => f.id === this.selectedFeatureId);
      if (!existing || !this.isFeatureOwnedByActiveProfile(existing)) {
        this.showToast("Der Eintrag gehört nicht zum aktiven Profil oder ist nicht mehr vorhanden.");
        return;
      }
      const effectiveCategory = existing.geometry?.type === "LineString" ? "street" : "place";
      this.categorySelect.value = effectiveCategory;
      const updatedProps = {
        ...existing.properties,
        title,
        name: title,
        category: effectiveCategory,
        profile,
        profileId,
        profileName: profile,
        color,
        profileColor: color,
        date,
        visitedAt: date,
        notes,
        photo: primaryPhoto
      };
      if (linkedPhotos.length > 0) {
        updatedProps.photos = linkedPhotos;
      } else {
        delete updatedProps.photos;
      }
      existing.properties = updatedProps;
      if (this.geometryDraft) {
        const coordinates = this.geometryDraft.type === "Point"
          ? [...this.geometryDraft.points[0]]
          : this.geometryDraft.points.map((point) => [...point]);
        existing.geometry = { ...existing.geometry, coordinates };
      }
      this.cancelDrawMode();
      this.selectedFeatureId = null;
      this.clearFeatureFocus({ clearUrl: true, closePopup: false });
      if (this.entryDrawer) this.entryDrawer.hidden = true;
      this.showToast("Änderung übernommen (noch nicht gepusht).");
    } else {
      this.showToast("Bitte zuerst eine Location oder einen Track einzeichnen oder auf der Karte auswählen.");
      return;
    }

    this.syncProfileControls();
    this.renderMap();
  }

  deleteSelectedFeature() {
    if (!this.selectedFeatureId) return;
    const feat = this.collection.features.find((f) => f.id === this.selectedFeatureId);
    if (!feat || !this.isFeatureOwnedByActiveProfile(feat)) {
      this.showToast("Der Eintrag gehört nicht zum aktiven Profil oder ist nicht mehr vorhanden.");
      return;
    }
    const deletedLinkId = this.getFeatureLinkId(feat);
    const currentUrlId = readFeatureIdFromUrl();
    if (currentUrlId && (currentUrlId === feat.id || currentUrlId === deletedLinkId)) {
      writeFeatureIdToUrl("");
    }
    this.collection.features = this.collection.features.filter((f) => f.id !== this.selectedFeatureId);
    this.cancelDrawMode();
    this.selectedFeatureId = null;
    this.activeFocusFeatureId = null;
    if (this.deleteSelectedBtn) this.deleteSelectedBtn.disabled = true;
    this.clearFeatureForm();
    if (this.entryDrawer) this.entryDrawer.hidden = true;
    this.syncProfileControls();
    this.renderMap();
    this.showToast("Eintrag gelöscht (noch nicht gepusht).");
  }

  async handleGpxFiles(fileList) {
    if (!fileList || fileList.length === 0) return;
    const tolerance = Number.parseFloat(this.gpxToleranceSelect?.value) || 0.00005;
    const profile = this.activeProfile || "Jurek";
    const color = this.getProfileColor(profile);
    let addedCount = 0;

    for (const file of fileList) {
      try {
        const xml = await file.text();
        const fallbackName = file.name.replace(/\.gpx$/i, "") || "GPX Import";
        const feats = parseGpxToFeatures(xml, { profile, color, tolerance, fallbackName });
        this.collection.features.push(...feats);
        addedCount += feats.length;
      } catch (err) {
        this.showToast(`GPX-Fehler (${file.name}): ${err.message}`);
      }
    }

    if (addedCount > 0) {
      this.syncProfileControls();
      this.renderMap();
      this.showToast(`${addedCount} GPX-Einträge importiert (Profil: ${profile}).`);
    }
    this.gpxFilesInput.value = "";
  }

  createMediaClient() {
    const owner = this.ownerInput?.value.trim() || DEFAULT_REPO_OWNER;
    const repo = this.repoInput?.value.trim() || DEFAULT_REPO_NAME;
    const branch = this.branchInput?.value.trim() || DEFAULT_REPO_BRANCH;
    const token = this.tokenInput?.value.trim() || "";
    const repoKey = `${owner}/${repo}@${branch}:${Boolean(token)}`;

    if (!this.mediaClient || this.mediaRepoKey !== repoKey) {
      this.mediaRepoKey = repoKey;
      this.availableImages = [];
      this.blogLookupCache.clear();
      this.pickerBlogMatches = null;
      this.mediaClient = new GitHubMediaClient({
        owner,
        repo,
        branch,
        folderPath: "src/assets/img/uploads",
        publicBaseUrl: "/assets/img/optimized",
        travelFolder: "src/travel",
        blogBaseUrl: "/travel",
        token
      });
    }
    return this.mediaClient;
  }

  async loadMediaImages(forceRefresh = false) {
    if (!this.pickerStatusEl || !this.pickerGridEl) return;
    const client = this.createMediaClient();
    const version = ++this.pickerLoadVersion;
    if (!forceRefresh && this.availableImages.length > 0 && this.pickerBlogMatches) {
      this.pickerStatusEl.textContent = `${this.availableImages.length} Foto(s) gefunden.`;
      this.renderPickerGrid(this.pickerSearchInput?.value || "");
      return;
    }

    this.pickerStatusEl.textContent = "Lade Fotos aus dem Repository...";
    this.pickerGridEl.textContent = "";
    this.pickerBlogMatches = null;
    this.pickerBlogIndexLoading = true;
    try {
      if (forceRefresh) {
        this.blogLookupCache.clear();
      }
      const images = forceRefresh || this.availableImages.length === 0
        ? await client.listImages()
        : this.availableImages;
      if (version !== this.pickerLoadVersion) return;
      this.availableImages = images;
      this.pickerStatusEl.textContent = `${images.length} Foto(s) gefunden. Blogsuche wird geladen...`;
      this.renderPickerGrid(this.pickerSearchInput?.value || "");
      await client.getTravelPosts(forceRefresh);
      if (version !== this.pickerLoadVersion) return;
      const matches = await Promise.all(images.map((image) => this.getCachedBlogMatches(image, client)));
      if (version !== this.pickerLoadVersion) return;
      this.pickerBlogMatches = new Map(images.map((image, index) => [image.name, matches[index]]));
      this.pickerBlogIndexLoading = false;
      this.pickerStatusEl.textContent = `${images.length} Foto(s) gefunden.`;
      this.renderPickerGrid(this.pickerSearchInput?.value || "");
    } catch (err) {
      if (version !== this.pickerLoadVersion) return;
      this.pickerBlogIndexLoading = false;
      this.pickerStatusEl.textContent = `Fotos oder Blogsuche konnten nicht vollständig geladen werden: ${err.message}`;
      this.renderPickerGrid(this.pickerSearchInput?.value || "");
    }
  }

  async getCachedBlogMatches(image, client = this.createMediaClient()) {
    const cacheKey = `${client.owner}/${client.repo}@${client.branch}:${image.name}`;
    let promise = this.blogLookupCache.get(cacheKey);
    if (!promise) {
      promise = client.findTravelBlogLinksForImage(image.name);
      this.blogLookupCache.set(cacheKey, promise);
    }
    try {
      return await promise;
    } catch (error) {
      if (this.blogLookupCache.get(cacheKey) === promise) this.blogLookupCache.delete(cacheKey);
      throw error;
    }
  }

  async resolveBlogMatchesForImage(image) {
    if (!this.pickerBlogSelect || !this.pickerBlogCustomInput) return;
    const version = ++this.pickerBlogResolveVersion;
    if (this.pickerApplyBtn) this.pickerApplyBtn.disabled = true;
    this.pickerBlogSelect.textContent = "";

    const fallbackOpt = createElement("option", null, `Standard: ${DEFAULT_BLOG_URL}`);
    fallbackOpt.value = DEFAULT_BLOG_URL;
    this.pickerBlogSelect.appendChild(fallbackOpt);
    this.pickerBlogCustomInput.value = DEFAULT_BLOG_URL;

    try {
      const matches = await this.getCachedBlogMatches(image);
      if (version !== this.pickerBlogResolveVersion) return;
      matches.forEach((m) => {
        const opt = createElement("option", null, `${m.label} (${m.url})`);
        opt.value = m.url;
        opt.dataset.blogTitle = m.label;
        this.pickerBlogSelect.appendChild(opt);
      });

      if (matches.length > 0) {
        this.pickerBlogSelect.value = matches[0].url;
        this.pickerBlogCustomInput.value = matches[0].url;
      } else {
        this.pickerBlogSelect.value = DEFAULT_BLOG_URL;
        this.pickerBlogCustomInput.value = DEFAULT_BLOG_URL;
      }
    } catch (error) {
      if (version === this.pickerBlogResolveVersion && this.pickerStatusEl) {
        this.pickerStatusEl.textContent = `Blog-Zuordnung konnte nicht geladen werden: ${error.message}`;
      }
    } finally {
      if (version === this.pickerBlogResolveVersion && this.pickerApplyBtn) {
        this.pickerApplyBtn.disabled = false;
      }
    }
  }

  renderPickerGrid(filterText = "") {
    if (!this.pickerGridEl) return;
    this.pickerGridEl.textContent = "";
    const q = filterText.trim().toLowerCase();
    const filtered = this.availableImages.filter((img) => {
      if (!q || img.name.toLowerCase().includes(q)) return true;
      const matches = this.pickerBlogMatches?.get(img.name) || [];
      return matches.some((match) => [match.h1Text, match.postTitle].some(
        (text) => typeof text === "string" && text.toLowerCase().includes(q)
      ));
    });

    if (filtered.length === 0) {
      this.pickerGridEl.appendChild(
        createElement("p", "tmap-card__hint", this.pickerBlogIndexLoading && q
          ? "Blogsuche wird geladen..."
          : "Keine passenden Fotos gefunden.")
      );
      return;
    }

    filtered.forEach((img) => {
      const isSelected = this.selectedPickerImages.some((s) => s.name === img.name);
      const card = createElement("button", `tmap-picker-card${isSelected ? " is-selected" : ""}`);
      card.type = "button";

      const thumbBox = createElement("div", "tmap-thumb-box is-loading");
      const thumb = document.createElement("img");
      thumb.alt = img.name;
      thumb.loading = "lazy";
      thumb.decoding = "async";
      thumb.referrerPolicy = "no-referrer";

      const fallback = createElement("div", "tmap-thumb-fallback", "Vorschau lädt...");
      attachImageFallback(
        thumb,
        img.rawUrl,
        () => thumbBox.classList.remove("is-loading", "is-error"),
        () => {
          thumbBox.classList.remove("is-loading");
          thumbBox.classList.add("is-error");
          fallback.textContent = "Keine Vorschau";
        }
      );

      thumb.src = img.publicUrl;
      if (thumb.complete && thumb.naturalWidth > 0) {
        thumbBox.classList.remove("is-loading", "is-error");
      }

      thumbBox.appendChild(thumb);
      thumbBox.appendChild(fallback);
      card.appendChild(thumbBox);

      card.appendChild(createElement("div", "tmap-picker-card__name", img.name));

      const matches = this.pickerBlogMatches?.get(img.name);
      const subLabel = createElement(
        "div",
        "tmap-picker-card__sub",
        matches?.length ? (matches[0].h1Text || matches[0].postTitle) :
          (this.pickerBlogIndexLoading ? "Blog-Link wird geladen..." : DEFAULT_BLOG_URL)
      );
      if (matches?.length) subLabel.classList.add("has-match");
      card.appendChild(subLabel);

      card.addEventListener("click", async () => {
        const existingIdx = this.selectedPickerImages.findIndex((s) => s.name === img.name);
        if (existingIdx >= 0) {
          this.selectedPickerImages.splice(existingIdx, 1);
        } else {
          this.selectedPickerImages.push({ ...img });
        }
        this.renderPickerGrid(this.pickerSearchInput?.value || "");
        if (this.selectedPickerImages.length > 0) {
          await this.resolveBlogMatchesForImage(
            this.selectedPickerImages[this.selectedPickerImages.length - 1]
          );
        } else {
          this.pickerBlogResolveVersion += 1;
          if (this.pickerApplyBtn) this.pickerApplyBtn.disabled = false;
          if (this.pickerBlogCustomInput) this.pickerBlogCustomInput.value = DEFAULT_BLOG_URL;
          if (this.pickerBlogSelect) {
            this.pickerBlogSelect.textContent = "";
            const opt = createElement("option", null, `Standard: ${DEFAULT_BLOG_URL}`);
            opt.value = DEFAULT_BLOG_URL;
            this.pickerBlogSelect.appendChild(opt);
          }
        }
      });

      this.pickerGridEl.appendChild(card);
    });
  }

  async openPhotoPicker() {
    if (!this.pickerModal) return;
    this.pickerBlogResolveVersion += 1;
    if (this.pickerApplyBtn) this.pickerApplyBtn.disabled = false;
    this.selectedPickerImages = [];
    if (this.pickerSearchInput) this.pickerSearchInput.value = "";
    if (this.pickerBlogCustomInput) this.pickerBlogCustomInput.value = DEFAULT_BLOG_URL;
    if (this.pickerBlogSelect) {
      this.pickerBlogSelect.textContent = "";
      const opt = createElement("option", null, `Standard: ${DEFAULT_BLOG_URL}`);
      opt.value = DEFAULT_BLOG_URL;
      this.pickerBlogSelect.appendChild(opt);
    }
    this.pickerModal.hidden = false;
    await this.loadMediaImages(false);
  }

  closePhotoPicker() {
    if (!this.pickerModal) return;
    this.pickerModal.hidden = true;
    this.selectedPickerImages = [];
    this.pickerBlogResolveVersion += 1;
    if (this.pickerApplyBtn) this.pickerApplyBtn.disabled = false;
  }

  applyPhotoPickerSelection() {
    if (this.selectedPickerImages.length === 0) {
      if (this.pickerStatusEl) {
        this.pickerStatusEl.textContent = "Bitte mindestens ein Foto auswählen.";
      }
      return;
    }

    const customUrl = sanitizeSafeUrl(this.pickerBlogCustomInput?.value) || DEFAULT_BLOG_URL;
    const selectedOpt = this.pickerBlogSelect?.options?.[this.pickerBlogSelect.selectedIndex];
    const blogTitle = selectedOpt && selectedOpt.value === customUrl
      ? (selectedOpt.dataset?.blogTitle || "")
      : "";

    this.selectedPickerImages.forEach((img) => {
      const entry = {
        path: img.path,
        url: img.publicUrl,
        rawUrl: img.rawUrl || "",
        name: img.name,
        blogUrl: customUrl,
        blogTitle
      };
      if (!this.draftPhotos.some((p) => p.name === entry.name && p.url === entry.url)) {
        this.draftPhotos.push(entry);
      }
    });

    this.renderDraftPhotosList();
    this.closePhotoPicker();
  }

  getGitHubTarget() {
    return {
      owner: this.ownerInput?.value.trim() || DEFAULT_REPO_OWNER,
      repo: this.repoInput?.value.trim() || DEFAULT_REPO_NAME,
      branch: this.branchInput?.value.trim() || DEFAULT_REPO_BRANCH,
      path: this.geoJsonSource?.repoTarget?.path || DEFAULT_REPO_GEOJSON_PATH
    };
  }

  createClient() {
    this.persistToken();
    const target = this.getGitHubTarget();
    return new GitHubSyncClient({
      owner: target.owner,
      repo: target.repo,
      branch: target.branch,
      token: this.tokenInput?.value.trim() || "",
      path: target.path
    });
  }

  openUploadConfirmation() {
    this.updateUploadAvailability();
    const writeProtection = this.getEditWriteProtectionState();
    if (writeProtection.blocked) {
      this.showToast(writeProtection.message);
      return;
    }
    if (!this.uploadConfirmation || this.pushBtn?.disabled) return;
    this.renderUploadSummary();
    this.uploadConfirmation.hidden = false;
  }

  updateUploadAvailability() {
    const writeProtection = this.getEditWriteProtectionState();
    if (this.sourceReadonlyBannerEl) {
      this.sourceReadonlyBannerEl.hidden = !writeProtection.blocked;
    }
    if (this.sourceReadonlyTextEl) {
      this.sourceReadonlyTextEl.textContent = writeProtection.message;
    }
    if (this.ghSourceWarningEl) {
      this.ghSourceWarningEl.hidden = !writeProtection.blocked;
      this.ghSourceWarningEl.textContent = writeProtection.message;
    }

    if (!this.pushBtn && !this.confirmUploadBtn) return;
    const hasBaseline = Boolean(this.uploadOriginalCollection && this.uploadBaselineCollection);
    const hasChanges = this.hasUnsavedChanges();
    const disabled = this.isUploading || writeProtection.blocked || !hasChanges;
    const title = this.isUploading ? "Upload läuft" :
      (writeProtection.blocked ? writeProtection.message :
        (!hasBaseline ? "Daten konnten nicht geladen werden – bitte Seite neu laden" :
          (hasChanges ? "Änderungen hochladen" : "Keine Änderungen zum Hochladen")));
    if (this.pushBtn) {
      this.pushBtn.disabled = disabled;
      this.pushBtn.title = title;
    }
    if (this.confirmUploadBtn) {
      this.confirmUploadBtn.disabled = disabled;
      this.confirmUploadBtn.title = title;
    }
  }

  getPendingFeatureChanges() {
    if (!this.uploadBaselineFeatures) return null;
    const previous = new Map(this.uploadBaselineFeatures.map((feat) => [feat.id, feat]));
    const current = new Map(this.collection.features.map((feat) => [feat.id, feat]));
    return {
      added: this.collection.features.filter((feat) => !previous.has(feat.id)),
      edited: this.collection.features.filter((feat) =>
        previous.has(feat.id) && JSON.stringify(feat) !== JSON.stringify(previous.get(feat.id))
      ),
      deleted: this.uploadBaselineFeatures.filter((feat) => !current.has(feat.id))
    };
  }

  discardFeatureChange(featureId, changeType) {
    if (this.isUploading) return;
    const changes = this.getPendingFeatureChanges();
    const feature = changes?.[changeType]?.find((item) => item.id === featureId);
    if (!feature) {
      this.showToast("Die Änderung ist nicht mehr vorhanden.");
      this.renderUploadSummary();
      this.updateUploadAvailability();
      return;
    }

    const title = feature.properties?.title || feature.properties?.name || "Eintrag";
    const action = changeType === "added"
      ? "Der hinzugefügte Eintrag wird entfernt."
      : (changeType === "deleted"
        ? "Der gelöschte Eintrag wird wiederhergestellt."
        : "Der Eintrag wird auf seinen vorherigen Stand zurückgesetzt.");
    const draftWarning = this.selectedFeatureId === featureId && this.entryDrawer && !this.entryDrawer.hidden
      ? "\nEin offener Bearbeitungsentwurf für diesen Eintrag wird ebenfalls verworfen."
      : "";
    if (!window.confirm(`Änderung an „${title}“ verwerfen?\n${action}${draftWarning}`)) return;

    if (this.selectedFeatureId === featureId) this.closeDrawer();
    const index = this.collection.features.findIndex((item) => item.id === featureId);
    if (changeType === "added") {
      this.collection.features.splice(index, 1);
    } else {
      const baselineIndex = this.uploadBaselineFeatures.findIndex((item) => item.id === featureId);
      const restored = JSON.parse(JSON.stringify(this.uploadBaselineFeatures[baselineIndex]));
      if (changeType === "edited") {
        this.collection.features.splice(index, 1, restored);
      } else {
        const laterIds = new Set(this.uploadBaselineFeatures.slice(baselineIndex + 1).map((item) => item.id));
        const insertAt = this.collection.features.findIndex((item) => laterIds.has(item.id));
        this.collection.features.splice(insertAt < 0 ? this.collection.features.length : insertAt, 0, restored);
      }
    }

    this.syncProfileControls();
    this.renderMap(false);
    this.renderUploadSummary();
    this.uploadChangesEl?.focus();
    this.showToast(`Änderung an „${title}“ verworfen.`);
  }

  renderUploadChanges() {
    if (!this.uploadChangesEl) return;
    this.uploadChangesEl.textContent = "";
    const changes = this.getPendingFeatureChanges();
    if (!changes) {
      this.uploadChangesEl.appendChild(createElement(
        "p",
        "tmap-upload-changes__empty",
        "Der ursprüngliche Stand konnte noch nicht geladen werden. Die Änderungen können nicht zuverlässig ermittelt werden."
      ));
      return;
    }

    const groups = [
      ["Hinzugefügt", changes.added, "added"],
      ["Bearbeitet", changes.edited, "edited"],
      ["Gelöscht", changes.deleted, "deleted"]
    ];
    if (groups.every(([, features]) => features.length === 0)) {
      this.uploadChangesEl.appendChild(createElement(
        "p",
        "tmap-upload-changes__empty",
        "Keine Änderungen an Locations oder Tracks. Profiländerungen können trotzdem hochgeladen werden."
      ));
      return;
    }

    groups.forEach(([heading, features, changeType]) => {
      if (features.length === 0) return;
      const group = createElement("div", "tmap-upload-change-group");
      group.appendChild(createElement("h4", null, `${heading} (${features.length})`));
      const list = createElement("ul", "tmap-upload-change-list");
      features.forEach((feat) => {
        const props = feat.properties || {};
        const item = createElement("li", "tmap-upload-change");
        const title = props.title || props.name || "Eintrag";
        const type = feat.geometry?.type === "Point" ? "Location" :
          (feat.geometry?.type === "LineString" ? "Track" : "Eintrag");
        const date = props.date || props.visitedAt || "";
        const formattedDate = /^\d{4}-\d{2}-\d{2}$/.test(date)
          ? date.split("-").reverse().join(".")
          : date;
        const photoCount = this.getFeaturePhotos(feat).length;
        const details = [
          type,
          this.resolveFeatureProfileName(feat),
          formattedDate || "Kein Datum",
          `${photoCount} ${photoCount === 1 ? "Foto" : "Fotos"}`
        ];
        item.append(
          createElement("strong", "tmap-upload-change__title", title),
          createElement("span", "tmap-upload-change__details", details.join(" · "))
        );
        const discardBtn = createElement("button", "tmap-upload-change__discard", "Änderung verwerfen");
        discardBtn.type = "button";
        discardBtn.setAttribute("aria-label", `Änderung an ${title} verwerfen`);
        discardBtn.addEventListener("click", () => this.discardFeatureChange(feat.id, changeType));
        item.appendChild(discardBtn);
        list.appendChild(item);
      });
      group.appendChild(list);
      this.uploadChangesEl.appendChild(group);
    });
  }

  renderUploadSummary() {
    const features = this.collection.features;
    const places = features.filter((feat) => feat.geometry?.type === "Point").length;
    const routes = features.filter((feat) => feat.geometry?.type === "LineString").length;
    const photoCount = features.reduce((count, feat) => count + this.getFeaturePhotos(feat).length, 0);
    const numberFormat = new Intl.NumberFormat("de-DE");
    const stats = [
      ["Einträge im Bestand", features.length],
      ["Locations", places],
      ["Tracks", routes],
      ["Verknüpfte Fotos", photoCount]
    ];

    if (this.uploadStatsEl) {
      this.uploadStatsEl.textContent = "";
      stats.forEach(([label, count]) => {
        const item = createElement("div", "tmap-upload-stat");
        item.append(
          createElement("span", "tmap-upload-stat__label", label),
          createElement("strong", "tmap-upload-stat__count", numberFormat.format(count))
        );
        this.uploadStatsEl.appendChild(item);
      });
    }

    this.renderUploadChanges();

    if (this.uploadProfileListEl) {
      const profileCounts = new Map(this.getProfileNames().map((name) => [name, 0]));
      features.forEach((feat) => {
        const name = this.resolveFeatureProfileName(feat);
        profileCounts.set(name, (profileCounts.get(name) || 0) + 1);
      });
      this.uploadProfileListEl.textContent = "";

      profileCounts.forEach((count, name) => {
        const item = createElement("li", "tmap-upload-profile");
        const label = createElement("span", "tmap-upload-profile__name");
        const dot = createElement("span", "tmap-pill-dot");
        dot.style.backgroundColor = this.getProfileColor(name);
        label.append(dot, document.createTextNode(name));
        item.append(
          label,
          createElement("strong", "tmap-upload-profile__count", `${numberFormat.format(count)} Einträge`)
        );
        this.uploadProfileListEl.appendChild(item);
      });
    }
  }

  async verifyGitHub() {
    if (this.ghStatusEl) this.ghStatusEl.textContent = "Prüfe Verbindung...";
    try {
      const info = await this.createClient().verifyConnection();
      if (this.ghStatusEl) {
        this.ghStatusEl.textContent = `Verbunden mit ${info.fullName} (Push-Recht: ${info.canPush ? "ja" : "unbestätigt/nein"}).`;
      }
    } catch (err) {
      if (this.ghStatusEl) this.ghStatusEl.textContent = err.message;
    }
  }

  async pushToGitHub() {
    if (this.isUploading) return;
    const writeProtection = this.getEditWriteProtectionState();
    if (writeProtection.blocked) {
      this.showToast(writeProtection.message);
      return;
    }
    const token = this.tokenInput?.value.trim();
    if (!token) {
      if (this.ghModal) this.ghModal.hidden = false;
      if (this.ghStatusEl) this.ghStatusEl.textContent = "Bitte zuerst einen GitHub PAT eingeben.";
      this.tokenInput?.focus();
      return;
    }
    this.isUploading = true;
    this.updateUploadAvailability();
    this.showToast("Lade nach GitHub hoch...");
    try {
      const client = this.createClient();
      const uploadedCollection = JSON.parse(JSON.stringify(this.collection));
      const serializedCollection = serializeCollection(
        uploadedCollection,
        this.uploadOriginalCollection,
        this.uploadBaselineCollection
      );
      const res = await client.pushGeoJson(
        serializedCollection,
        this.commitMsgInput?.value.trim() || "feat(travel): update visited locations and tracks",
        this.uploadOriginalCollection
      );
      this.uploadOriginalCollection = serializedCollection;
      this.uploadBaselineCollection = uploadedCollection;
      this.uploadBaselineFeatures = uploadedCollection.features;
      this.showToast(
        res.unchanged
          ? "Keine Änderungen zum Hochladen vorhanden."
          : res.commitSha
          ? `Erfolgreich hochgeladen (Commit ${res.commitSha.slice(0, 7)}).`
          : "Erfolgreich nach GitHub hochgeladen."
      );
    } catch (err) {
      this.showToast(`Upload fehlgeschlagen: ${err.message}`);
    } finally {
      this.isUploading = false;
      this.updateUploadAvailability();
    }
  }

  exportGeoJsonFile() {
    const data = serializeCollection(this.collection, this.uploadOriginalCollection, this.uploadBaselineCollection);
    const blob = new Blob([JSON.stringify(data, null, 2) + "\n"], {
      type: "application/geo+json;charset=utf-8"
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = "visited.geojson";
    a.click();
    URL.revokeObjectURL(url);
  }
}

document.querySelectorAll("[data-travel-map-root]").forEach((root) => {
  new TravelMapApp(root);
});
