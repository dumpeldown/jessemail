import { GitHubMediaClient, GitHubSyncClient, normalizeCollection, parseGpxToFeatures } from "./github-sync.js";

const SESSION_TOKEN_KEY = "jessemail_travel_pat_session";
const LOCAL_TOKEN_KEY = "jessemail_travel_pat_local";
const GEOJSON_URL = "/data/visited.geojson";
const REPO_GEOJSON_PATH = "src/data/visited.geojson";
const DEFAULT_BLOG_URL = "/travel/";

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

class TravelMapApp {
  constructor(root) {
    this.root = root;
    this.collection = normalizeCollection({ type: "FeatureCollection", profiles: {}, features: [] });
    this.activeProfile = "Jurek";
    this.filters = {
      profile: "__ALL__",
      category: "all",
      photosOnly: false,
      hideOthers: false
    };
    this.drawMode = null;
    this.draftPoints = [];
    this.draftMarker = null;
    this.draftPolyline = null;
    this.draftPhotos = [];
    this.selectedFeatureId = null;
    this.map = null;
    this.featureLayerGroup = null;
    this.draftLayerGroup = null;

    this.mediaClient = null;
    this.mediaRepoKey = "";
    this.availableImages = [];
    this.selectedPickerImages = [];
    this.blogLookupCache = new Map();
    this.lbPhotos = [];
    this.lbIndex = 0;

    this.bindElements();
    this.loadSavedToken();
    this.initMap();
    this.bindEvents();
    this.renderDraftPhotosList();
    this.loadInitialData();
  }

  bindElements() {
    this.activeProfileSelect = this.root.querySelector("[data-active-profile]");
    this.filterProfileSelect = this.root.querySelector("[data-filter-profile]");
    this.categoryFilterButtons = [...this.root.querySelectorAll("[data-category]")];
    this.photosOnlyCheckbox = this.root.querySelector("[data-filter-photos]");
    this.hideOthersCheckbox = this.root.querySelector("[data-filter-hide-others]");
    this.anonymousHint = this.root.querySelector("[data-anonymous-hint]");
    this.toggleHideOthersBtn = this.root.querySelector("[data-toggle-hide-others]");
    this.statsEl = this.root.querySelector("[data-map-stats]");
    this.legendEl = this.root.querySelector("[data-map-legend]");

    this.modeTabs = [...this.root.querySelectorAll("[data-mode-tab]")];
    this.workspaceEl = this.root.querySelector(".tmap-workspace");
    this.editorPanel = this.root.querySelector("[data-editor-panel]");

    this.ownerInput = this.root.querySelector("[data-gh-owner]");
    this.repoInput = this.root.querySelector("[data-gh-repo]");
    this.branchInput = this.root.querySelector("[data-gh-branch]");
    this.tokenInput = this.root.querySelector("[data-gh-token]");
    this.rememberCheckbox = this.root.querySelector("[data-gh-remember]");
    this.verifyBtn = this.root.querySelector("[data-gh-verify]");
    this.clearTokenBtn = this.root.querySelector("[data-gh-clear]");
    this.ghStatusEl = this.root.querySelector("[data-gh-status]");

    this.newProfileNameInput = this.root.querySelector("[data-new-profile-name]");
    this.newProfileColorInput = this.root.querySelector("[data-new-profile-color]");
    this.addProfileBtn = this.root.querySelector("[data-add-profile]");

    this.drawModeButtons = [...this.root.querySelectorAll("[data-draw-mode]")];
    this.drawCancelBtn = this.root.querySelector("[data-draw-cancel]");
    this.finishStreetBtn = this.root.querySelector("[data-finish-street]");
    this.drawHintEl = this.root.querySelector("[data-draw-hint]");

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

    this.gpxToleranceSelect = this.root.querySelector("[data-gpx-tolerance]");
    this.gpxFilesInput = this.root.querySelector("[data-gpx-files]");

    this.commitMsgInput = this.root.querySelector("[data-commit-msg]");
    this.pushBtn = this.root.querySelector("[data-gh-push]");
    this.exportBtn = this.root.querySelector("[data-export-geojson]");
    this.pushStatusEl = this.root.querySelector("[data-push-status]");

    if (this.dateInput && !this.dateInput.value) {
      this.dateInput.value = new Date().toISOString().slice(0, 10);
    }
  }

  loadSavedToken() {
    const localToken = window.localStorage.getItem(LOCAL_TOKEN_KEY);
    const sessionToken = window.sessionStorage.getItem(SESSION_TOKEN_KEY);
    if (localToken) {
      this.tokenInput.value = localToken;
      this.rememberCheckbox.checked = true;
    } else if (sessionToken) {
      this.tokenInput.value = sessionToken;
      this.rememberCheckbox.checked = false;
    }
  }

  persistToken() {
    const token = this.tokenInput.value.trim();
    if (!token) {
      window.sessionStorage.removeItem(SESSION_TOKEN_KEY);
      window.localStorage.removeItem(LOCAL_TOKEN_KEY);
      return;
    }
    if (this.rememberCheckbox.checked) {
      window.localStorage.setItem(LOCAL_TOKEN_KEY, token);
      window.sessionStorage.removeItem(SESSION_TOKEN_KEY);
    } else {
      window.sessionStorage.setItem(SESSION_TOKEN_KEY, token);
      window.localStorage.removeItem(LOCAL_TOKEN_KEY);
    }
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

    this.map.on("click", (e) => this.handleMapClick(e));
    this.map.on("dblclick", (e) => this.handleMapDoubleClick(e));
  }

  bindEvents() {
    this.modeTabs.forEach((btn) => {
      btn.addEventListener("click", () => {
        const mode = btn.getAttribute("data-mode-tab");
        this.setMode(mode);
      });
    });

    this.activeProfileSelect.addEventListener("change", () => {
      this.activeProfile = this.activeProfileSelect.value;
      this.updateAnonymousHint();
      this.renderMapAndLegend();
    });

    this.filterProfileSelect.addEventListener("change", () => {
      this.filters.profile = this.filterProfileSelect.value;
      this.renderMapAndLegend();
    });

    this.categoryFilterButtons.forEach((btn) => {
      btn.addEventListener("click", () => {
        const cat = btn.getAttribute("data-category");
        this.filters.category = cat;
        this.categoryFilterButtons.forEach((b) => {
          b.classList.toggle("tmap-chip--active", b === btn);
        });
        this.renderMapAndLegend();
      });
    });

    this.photosOnlyCheckbox.addEventListener("change", () => {
      this.filters.photosOnly = this.photosOnlyCheckbox.checked;
      this.renderMapAndLegend();
    });

    this.hideOthersCheckbox.addEventListener("change", () => {
      this.filters.hideOthers = this.hideOthersCheckbox.checked;
      this.updateAnonymousHint();
      this.renderMapAndLegend();
    });

    this.toggleHideOthersBtn.addEventListener("click", () => {
      this.filters.hideOthers = !this.filters.hideOthers;
      this.hideOthersCheckbox.checked = this.filters.hideOthers;
      this.updateAnonymousHint();
      this.renderMapAndLegend();
    });

    this.tokenInput.addEventListener("change", () => this.persistToken());
    this.rememberCheckbox.addEventListener("change", () => this.persistToken());

    this.clearTokenBtn.addEventListener("click", () => {
      this.tokenInput.value = "";
      window.sessionStorage.removeItem(SESSION_TOKEN_KEY);
      window.localStorage.removeItem(LOCAL_TOKEN_KEY);
      this.ghStatusEl.textContent = "Token entfernt.";
    });

    this.verifyBtn.addEventListener("click", () => this.verifyGitHub());
    this.addProfileBtn.addEventListener("click", () => this.addProfile());

    this.drawModeButtons.forEach((btn) => {
      btn.addEventListener("click", () => {
        const mode = btn.getAttribute("data-draw-mode");
        this.startDrawMode(mode);
      });
    });

    this.drawCancelBtn.addEventListener("click", () => this.cancelDrawMode());
    this.finishStreetBtn.addEventListener("click", () => this.finishStreetDrawing());
    this.saveFeatureBtn.addEventListener("click", () => this.saveFeatureFromForm());
    this.deleteSelectedBtn.addEventListener("click", () => this.deleteSelectedFeature());

    this.gpxFilesInput.addEventListener("change", (e) => this.handleGpxFiles(e.target.files));
    this.pushBtn.addEventListener("click", () => this.pushToGitHub());
    this.exportBtn.addEventListener("click", () => this.exportGeoJsonFile());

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
      if (this.lightboxModal && !this.lightboxModal.hidden) {
        this.closeLightbox();
      } else if (this.pickerModal && !this.pickerModal.hidden) {
        this.closePhotoPicker();
      }
    });
  }

  setMode(mode) {
    const isEdit = mode === "edit";
    this.modeTabs.forEach((tab) => {
      const active = tab.getAttribute("data-mode-tab") === mode;
      tab.classList.toggle("tmap-btn--active", active);
      tab.setAttribute("aria-selected", String(active));
    });
    this.editorPanel.hidden = !isEdit;
    this.workspaceEl.classList.toggle("tmap-workspace--with-editor", isEdit);
    if (!isEdit) {
      this.cancelDrawMode();
    }
    if (this.map) {
      setTimeout(() => this.map.invalidateSize(), 100);
    }
  }

  async loadInitialData() {
    try {
      const res = await fetch(GEOJSON_URL, { cache: "no-store" });
      if (res.ok) {
        const raw = await res.json();
        this.collection = normalizeCollection(raw);
      } else {
        this.collection = normalizeCollection({ type: "FeatureCollection", profiles: {}, features: [] });
      }
    } catch {
      this.collection = normalizeCollection({ type: "FeatureCollection", profiles: {}, features: [] });
    }
    this.syncProfileSelects();
    this.updateAnonymousHint();
    this.renderMapAndLegend();
  }

  syncProfileSelects() {
    const profileNames = Object.keys(this.collection.profiles);
    if (!profileNames.includes("Jurek")) {
      this.collection.profiles.Jurek = { color: "#f97316" };
      profileNames.unshift("Jurek");
    }
    if (!profileNames.includes("Anonym")) {
      this.collection.profiles.Anonym = { color: "#64748b" };
      profileNames.push("Anonym");
    }

    const currentActive = this.activeProfileSelect.value || this.activeProfile || "Jurek";
    this.activeProfileSelect.textContent = "";
    profileNames.forEach((name) => {
      const opt = createElement("option", null, name);
      opt.value = name;
      this.activeProfileSelect.appendChild(opt);
    });
    this.activeProfile = profileNames.includes(currentActive) ? currentActive : "Jurek";
    this.activeProfileSelect.value = this.activeProfile;

    const currentFilter = this.filterProfileSelect.value || "__ALL__";
    this.filterProfileSelect.textContent = "";
    const allOpt = createElement("option", null, "Alle Profile");
    allOpt.value = "__ALL__";
    this.filterProfileSelect.appendChild(allOpt);
    profileNames.forEach((name) => {
      const opt = createElement("option", null, name);
      opt.value = name;
      this.filterProfileSelect.appendChild(opt);
    });
    this.filterProfileSelect.value =
      currentFilter === "__ALL__" || profileNames.includes(currentFilter) ? currentFilter : "__ALL__";
    this.filters.profile = this.filterProfileSelect.value;
  }

  updateAnonymousHint() {
    const hasAnonymousOrOther = this.collection.features.some((f) => {
      const p = f.properties?.profile || "Anonym";
      return p === "Anonym" || p !== this.activeProfile;
    });
    this.anonymousHint.hidden = !(hasAnonymousOrOther || this.filters.hideOthers);
    this.toggleHideOthersBtn.textContent = this.filters.hideOthers
      ? "Alle Profile wieder einblenden"
      : "Fremde/Anonyme Einträge ausblenden";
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
    return this.collection.features.filter((feat) => {
      const props = feat.properties || {};
      const profile = props.profile || "Anonym";
      const category = props.category || (feat.geometry.type === "LineString" ? "street" : "place");
      const hasPhoto = this.getFeaturePhotos(feat).length > 0;

      if (this.filters.hideOthers && (profile === "Anonym" || profile !== this.activeProfile)) {
        return false;
      }
      if (this.filters.profile !== "__ALL__" && profile !== this.filters.profile) {
        return false;
      }
      if (this.filters.category !== "all" && category !== this.filters.category) {
        return false;
      }
      if (this.filters.photosOnly && !hasPhoto) {
        return false;
      }
      return true;
    });
  }

  getFeatureColor(feat) {
    const profile = feat.properties?.profile || "Anonym";
    if (feat.properties?.color) {
      return feat.properties.color;
    }
    return this.collection.profiles[profile]?.color || "#2563eb";
  }

  createPhotoMarkerIcon(photos, locationName, color) {
    const count = photos.length;
    const firstPhoto = photos[0];
    const isMulti = count > 1;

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
      badge.title = `${count} Fotos an diesem Ort`;
      wrapper.appendChild(badge);
    }

    return window.L.divIcon({
      html: wrapper,
      className: "tmap-photo-marker-wrapper",
      iconSize: [44, 44],
      iconAnchor: [22, 22],
      popupAnchor: [0, -24]
    });
  }

  renderMapAndLegend() {
    if (!this.map || !this.featureLayerGroup) {
      return;
    }
    this.featureLayerGroup.clearLayers();
    const visible = this.getFilteredFeatures();
    this.statsEl.textContent = `${visible.length} von ${this.collection.features.length} Einträgen sichtbar`;

    const bounds = [];

    visible.forEach((feat) => {
      const color = this.getFeatureColor(feat);
      const props = feat.properties || {};
      const photos = this.getFeaturePhotos(feat);

      if (feat.geometry.type === "Point") {
        const [lon, lat] = feat.geometry.coordinates;
        if (!Number.isFinite(lat) || !Number.isFinite(lon)) return;
        const marker = photos.length > 0
          ? window.L.marker([lat, lon], {
              icon: this.createPhotoMarkerIcon(photos, props.title || "Ort", color)
            })
          : window.L.circleMarker([lat, lon], {
              radius: 8,
              fillColor: color,
              color: "#0f172a",
              weight: 2,
              opacity: 1,
              fillOpacity: 0.9
            });
        marker.bindPopup(() => this.buildPopupNode(feat, color));
        marker.on("click", () => this.selectFeature(feat.id));
        marker.addTo(this.featureLayerGroup);
        bounds.push([lat, lon]);
      } else if (feat.geometry.type === "LineString") {
        const latLngs = feat.geometry.coordinates
          .map(([lon, lat]) => [lat, lon])
          .filter(([lat, lon]) => Number.isFinite(lat) && Number.isFinite(lon));
        if (latLngs.length < 2) return;
        const line = window.L.polyline(latLngs, {
          color,
          weight: 5,
          opacity: 0.85
        });
        line.bindPopup(() => this.buildPopupNode(feat, color));
        line.on("click", () => this.selectFeature(feat.id));
        line.addTo(this.featureLayerGroup);
        latLngs.forEach((pt) => bounds.push(pt));
      }
    });

    if (bounds.length > 0 && !this.drawMode) {
      this.map.fitBounds(bounds, { padding: [32, 32], maxZoom: 15 });
    }

    this.renderLegend();
  }

  buildPopupNode(feat, color) {
    const props = feat.properties || {};
    const photos = this.getFeaturePhotos(feat);
    const locationName = props.title || "Eintrag";

    const wrap = createElement("div", "tmap-popup");
    let badgeText = props.category === "street" ? "Straßenzug" : "Ort";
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
      `Profil: ${props.profile || "Anonym"} · Typ: ${props.category === "street" ? "Straßenzug" : "Ort"}`
    );
    meta.style.color = color;
    wrap.appendChild(title);
    wrap.appendChild(createElement("br"));
    wrap.appendChild(meta);

    if (props.date) {
      wrap.appendChild(createElement("div", null, `Datum: ${props.date}`));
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

    const targetBlogUrl = sanitizeSafeUrl(photo.blogUrl) || DEFAULT_BLOG_URL;
    this.lightboxBlogLinkEl.href = targetBlogUrl;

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

  renderLegend() {
    this.legendEl.textContent = "";
    Object.entries(this.collection.profiles).forEach(([name, cfg]) => {
      const item = createElement("span", "tmap-legend-item");
      const swatch = createElement("span", "tmap-swatch");
      swatch.style.backgroundColor = cfg.color || "#2563eb";
      item.appendChild(swatch);
      item.appendChild(createElement("span", null, name));
      this.legendEl.appendChild(item);
    });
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

      const removeBtn = createElement("button", "tmap-btn tmap-btn--ghost", "Entfernen");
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
    this.selectedFeatureId = featureId;
    const feat = this.collection.features.find((f) => f.id === featureId);
    this.deleteSelectedBtn.disabled = !feat;
    if (!feat) return;
    const props = feat.properties || {};
    this.titleInput.value = props.title || "";
    this.categorySelect.value = props.category || (feat.geometry.type === "LineString" ? "street" : "place");
    this.dateInput.value = props.date || new Date().toISOString().slice(0, 10);
    this.notesInput.value = props.notes || "";

    this.draftPhotos = Array.isArray(props.photos) ? props.photos.map((p) => ({ ...p })) : [];
    this.renderDraftPhotosList();
    this.photoInput.value = this.draftPhotos.length > 0 ? "" : (props.photo || "");
  }

  clearFeatureForm() {
    this.titleInput.value = "";
    this.categorySelect.value = "place";
    this.dateInput.value = new Date().toISOString().slice(0, 10);
    this.notesInput.value = "";
    this.photoInput.value = "";
    this.draftPhotos = [];
    this.renderDraftPhotosList();
  }

  startDrawMode(mode) {
    this.cancelDrawMode();
    this.selectedFeatureId = null;
    this.deleteSelectedBtn.disabled = true;
    this.drawMode = mode;
    this.categorySelect.value = mode === "street" ? "street" : "place";
    if (mode === "place") {
      this.drawHintEl.textContent = "Klicke auf die Karte, um den Ort (Point) zu setzen.";
      this.finishStreetBtn.hidden = true;
    } else {
      this.drawHintEl.textContent = "Klicke mehrere Punkte für den Straßenzug. Doppelklick oder „Straßenzug abschließen“ beendet ihn.";
      this.finishStreetBtn.hidden = false;
    }
  }

  cancelDrawMode() {
    this.drawMode = null;
    this.draftPoints = [];
    this.draftMarker = null;
    this.draftPolyline = null;
    this.finishStreetBtn.hidden = true;
    this.drawHintEl.textContent = "Wähle „Ort setzen“ und klicke auf die Karte oder „Straßenzug zeichnen“ und klicke mehrere Punkte.";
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
      this.drawHintEl.textContent = `Ort gesetzt (${coord[1]}, ${coord[0]}). Jetzt Titel eintragen und „Eintrag übernehmen“ klicken.`;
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
      this.drawHintEl.textContent = `${this.draftPoints.length} Punkte erfasst. Weitere Punkte klicken oder abschließen.`;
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
      this.drawHintEl.textContent = "Bitte mindestens 2 Punkte für einen Straßenzug setzen.";
      return;
    }
    this.drawMode = null;
    this.finishStreetBtn.hidden = true;
    this.drawHintEl.textContent = `Straßenzug mit ${this.draftPoints.length} Punkten bereit. Titel eintragen und „Eintrag übernehmen“ klicken.`;
  }

  getProfileColor(profile) {
    return this.collection.profiles[profile]?.color || "#2563eb";
  }

  addProfile() {
    const name = this.newProfileNameInput.value.trim();
    const color = this.newProfileColorInput.value || "#2563eb";
    if (!name) {
      this.ghStatusEl.textContent = "Bitte einen Profilnamen eingeben.";
      return;
    }
    this.collection.profiles[name] = { color };
    this.activeProfile = name;
    this.newProfileNameInput.value = "";
    this.syncProfileSelects();
    this.activeProfileSelect.value = name;
    this.updateAnonymousHint();
    this.renderMapAndLegend();
  }

  saveFeatureFromForm() {
    const title = this.titleInput.value.trim();
    if (!title) {
      this.drawHintEl.textContent = "Bitte zuerst einen Titel eingeben.";
      return;
    }

    const profile = this.activeProfile || "Jurek";
    const color = this.getProfileColor(profile);
    const category = this.categorySelect.value === "street" ? "street" : "place";
    const date = this.dateInput.value || new Date().toISOString().slice(0, 10);
    const notes = this.notesInput.value.trim();
    const manualPhoto = this.photoInput.value.trim();
    const linkedPhotos = this.draftPhotos.map((p) => ({ ...p }));
    const primaryPhoto = manualPhoto || linkedPhotos[0]?.url || "";

    if (this.draftPoints.length > 0) {
      if (category === "street" && this.draftPoints.length < 2) {
        this.drawHintEl.textContent = "Ein Straßenzug benötigt mindestens 2 Punkte auf der Karte.";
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
        category: effectiveCategory,
        profile,
        color,
        date,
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
      this.selectedFeatureId = newFeat.id;
      this.deleteSelectedBtn.disabled = false;
      this.cancelDrawMode();
    } else if (this.selectedFeatureId) {
      const existing = this.collection.features.find((f) => f.id === this.selectedFeatureId);
      if (!existing) return;
      const effectiveCategory = existing.geometry?.type === "LineString" ? "street" : "place";
      this.categorySelect.value = effectiveCategory;
      const updatedProps = {
        ...existing.properties,
        title,
        category: effectiveCategory,
        profile,
        color,
        date,
        notes,
        photo: primaryPhoto
      };
      if (linkedPhotos.length > 0) {
        updatedProps.photos = linkedPhotos;
      } else {
        delete updatedProps.photos;
      }
      existing.properties = updatedProps;
    } else {
      this.drawHintEl.textContent = "Bitte zuerst einen Ort oder Straßenzug auf der Karte einzeichnen oder einen Eintrag auswählen.";
      return;
    }

    this.updateAnonymousHint();
    this.renderMapAndLegend();
  }

  deleteSelectedFeature() {
    if (!this.selectedFeatureId) return;
    this.collection.features = this.collection.features.filter((f) => f.id !== this.selectedFeatureId);
    this.selectedFeatureId = null;
    this.deleteSelectedBtn.disabled = true;
    this.clearFeatureForm();
    this.updateAnonymousHint();
    this.renderMapAndLegend();
  }

  async handleGpxFiles(fileList) {
    if (!fileList || fileList.length === 0) return;
    const tolerance = Number.parseFloat(this.gpxToleranceSelect.value) || 0.00005;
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
        this.pushStatusEl.textContent = `GPX-Fehler (${file.name}): ${err.message}`;
      }
    }

    if (addedCount > 0) {
      this.pushStatusEl.textContent = `${addedCount} GeoJSON-Features aus GPX importiert (Profil: ${profile}).`;
      this.updateAnonymousHint();
      this.renderMapAndLegend();
    }
    this.gpxFilesInput.value = "";
  }

  createMediaClient() {
    const owner = this.ownerInput.value.trim() || "dumpeldown";
    const repo = this.repoInput.value.trim() || "jessemail";
    const branch = this.branchInput.value.trim() || "main";
    const token = this.tokenInput.value.trim();
    const repoKey = `${owner}/${repo}@${branch}:${Boolean(token)}`;

    if (!this.mediaClient || this.mediaRepoKey !== repoKey) {
      this.mediaRepoKey = repoKey;
      this.availableImages = [];
      this.blogLookupCache.clear();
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
    if (!forceRefresh && this.availableImages.length > 0) {
      this.renderPickerGrid(this.pickerSearchInput?.value || "");
      return;
    }

    this.pickerStatusEl.textContent = "Lade Fotos aus dem Repository...";
    this.pickerGridEl.textContent = "";
    try {
      if (forceRefresh) {
        this.blogLookupCache.clear();
      }
      this.availableImages = await client.listImages();
      this.pickerStatusEl.textContent = `${this.availableImages.length} Foto(s) gefunden.`;
      this.renderPickerGrid(this.pickerSearchInput?.value || "");
    } catch (err) {
      this.pickerStatusEl.textContent = `Fehler beim Laden der Fotos: ${err.message}`;
    }
  }

  async getCachedBlogMatches(image) {
    const client = this.createMediaClient();
    const cacheKey = `${client.owner}/${client.repo}@${client.branch}:${image.name}`;
    if (this.blogLookupCache.has(cacheKey)) {
      return this.blogLookupCache.get(cacheKey);
    }
    const promise = client.findTravelBlogLinksForImage(image.name).catch(() => []);
    this.blogLookupCache.set(cacheKey, promise);
    return promise;
  }

  async resolveBlogMatchesForImage(image) {
    if (!this.pickerBlogSelect || !this.pickerBlogCustomInput) return;
    this.pickerBlogSelect.textContent = "";

    const fallbackOpt = createElement("option", null, `Standard: ${DEFAULT_BLOG_URL}`);
    fallbackOpt.value = DEFAULT_BLOG_URL;
    this.pickerBlogSelect.appendChild(fallbackOpt);

    try {
      const matches = await this.getCachedBlogMatches(image);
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
    } catch {
      this.pickerBlogCustomInput.value = DEFAULT_BLOG_URL;
    }
  }

  renderPickerGrid(filterText = "") {
    if (!this.pickerGridEl) return;
    this.pickerGridEl.textContent = "";
    const q = filterText.trim().toLowerCase();
    const filtered = this.availableImages.filter((img) => !q || img.name.toLowerCase().includes(q));

    if (filtered.length === 0) {
      this.pickerGridEl.appendChild(
        createElement("p", "tmap-card__hint", "Keine passenden Fotos gefunden.")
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

      const subLabel = createElement("div", "tmap-picker-card__sub", "Blog-Link prüfen...");
      card.appendChild(subLabel);

      this.getCachedBlogMatches(img).then((matches) => {
        if (matches.length > 0) {
          subLabel.textContent = matches[0].h1Text || matches[0].postTitle;
          subLabel.classList.add("has-match");
        } else {
          subLabel.textContent = DEFAULT_BLOG_URL;
        }
      });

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
        }
      });

      this.pickerGridEl.appendChild(card);
    });
  }

  async openPhotoPicker() {
    if (!this.pickerModal) return;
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

  createClient() {
    this.persistToken();
    return new GitHubSyncClient({
      owner: this.ownerInput.value.trim() || "dumpeldown",
      repo: this.repoInput.value.trim() || "jessemail",
      branch: this.branchInput.value.trim() || "main",
      token: this.tokenInput.value.trim(),
      path: REPO_GEOJSON_PATH
    });
  }

  async verifyGitHub() {
    this.ghStatusEl.textContent = "Prüfe Verbindung...";
    try {
      const info = await this.createClient().verifyConnection();
      this.ghStatusEl.textContent = `Verbunden mit ${info.fullName} (Push-Recht: ${info.canPush ? "ja" : "unbestätigt/nein"}).`;
    } catch (err) {
      this.ghStatusEl.textContent = err.message;
    }
  }

  async pushToGitHub() {
    this.pushStatusEl.textContent = "Pushe nach GitHub...";
    try {
      const client = this.createClient();
      const res = await client.pushGeoJson(
        this.collection,
        this.commitMsgInput.value.trim() || "feat(travel): update visited locations and tracks"
      );
      this.pushStatusEl.textContent = res.commitUrl
        ? `Erfolgreich gepusht: ${res.commitUrl}`
        : "Erfolgreich nach GitHub gepusht.";
    } catch (err) {
      this.pushStatusEl.textContent = err.message;
    }
  }

  exportGeoJsonFile() {
    const blob = new Blob([JSON.stringify(this.collection, null, 2) + "\n"], {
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
