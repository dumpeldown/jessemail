import { GitHubSyncClient, normalizeCollection, parseGpxToFeatures } from "./github-sync.js";

const SESSION_TOKEN_KEY = "jessemail_travel_pat_session";
const LOCAL_TOKEN_KEY = "jessemail_travel_pat_local";
const GEOJSON_URL = "/data/visited.geojson";
const REPO_GEOJSON_PATH = "src/data/visited.geojson";

function sanitizeImageUrl(rawUrl) {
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
    this.selectedFeatureId = null;
    this.map = null;
    this.featureLayerGroup = null;
    this.draftLayerGroup = null;

    this.bindElements();
    this.loadSavedToken();
    this.initMap();
    this.bindEvents();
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
    this.saveFeatureBtn = this.root.querySelector("[data-save-feature]");
    this.deleteSelectedBtn = this.root.querySelector("[data-delete-selected]");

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

  getFilteredFeatures() {
    return this.collection.features.filter((feat) => {
      const props = feat.properties || {};
      const profile = props.profile || "Anonym";
      const category = props.category || (feat.geometry.type === "LineString" ? "street" : "place");
      const hasPhoto = Boolean(props.photo && String(props.photo).trim());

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
      const popup = this.buildPopupNode(feat, color);

      if (feat.geometry.type === "Point") {
        const [lon, lat] = feat.geometry.coordinates;
        if (!Number.isFinite(lat) || !Number.isFinite(lon)) return;
        const marker = window.L.circleMarker([lat, lon], {
          radius: 8,
          fillColor: color,
          color: "#0f172a",
          weight: 2,
          opacity: 1,
          fillOpacity: 0.9
        });
        marker.bindPopup(popup);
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
        line.bindPopup(popup);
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
    const wrap = createElement("div", "tmap-popup");
    const title = createElement("strong", null, props.title || "Eintrag");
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
    const safePhotoUrl = sanitizeImageUrl(props.photo);
    if (safePhotoUrl) {
      const img = document.createElement("img");
      img.src = safePhotoUrl;
      img.alt = props.title || "Foto";
      img.loading = "lazy";
      img.referrerPolicy = "no-referrer";
      img.style.maxWidth = "220px";
      img.style.maxHeight = "140px";
      img.style.borderRadius = "6px";
      img.style.marginTop = "6px";
      wrap.appendChild(img);
    }
    return wrap;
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
    this.photoInput.value = props.photo || "";
  }

  clearFeatureForm() {
    this.titleInput.value = "";
    this.categorySelect.value = "place";
    this.dateInput.value = new Date().toISOString().slice(0, 10);
    this.notesInput.value = "";
    this.photoInput.value = "";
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
    const photo = this.photoInput.value.trim();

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

      const newFeat = {
        type: "Feature",
        id: `feat-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
        geometry,
        properties: {
          title,
          category: effectiveCategory,
          profile,
          color,
          date,
          notes,
          photo
        }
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
      existing.properties = {
        ...existing.properties,
        title,
        category: effectiveCategory,
        profile,
        color,
        date,
        notes,
        photo
      };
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
