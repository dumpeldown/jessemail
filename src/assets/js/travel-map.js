import {
  ANONYMOUS_PROFILE,
  DEFAULT_PROFILE_COLORS,
  GitHubGeoJsonClient,
  GitHubMediaClient,
  isAnonymousProfile,
  normalizeCollection,
  normalizeHexColor,
  parseGpxToFeatures,
  resolveFeatureProfile,
  slugifyProfileId
} from "./github-sync.js";

const GH_SESSION_STORAGE_KEY = "jessemail_travel_gh_session_v1";
const MEDIA_CONFIG_STORAGE_KEY = "jessemail_travel_media_cfg_v1";
const ACTIVE_PROFILE_STORAGE_KEY = "jessemail_travel_active_profile_v1";
const SESSION_TTL_MS = 90 * 24 * 60 * 60 * 1000;

const pageEl = document.querySelector(".travel-map-page");
const mode = pageEl?.dataset.mapMode || "public";

const state = {
  collection: { type: "FeatureCollection", profiles: [], features: [] },
  sha: null,
  dirty: false,
  selectedProfileId: "all",
  selectedCategory: "all",
  activeProfile: null,
  editingFeatureIndex: null,
  pendingGeometry: null,
  pendingCategory: null,
  pendingPhotoMarkerMode: false,
  images: [],
  selectedPickerPhoto: null,
  selectedBlogUrl: "",
  selectedBlogTitle: "",
  lightboxPhotos: [],
  lightboxIndex: 0,
  ghConfig: {
    owner: "dumpeldown",
    repo: "jessemail",
    branch: "main",
    filePath: "src/data/visited.geojson",
    token: "",
    persist: true
  },
  mediaConfig: {
    owner: "dumpeldown",
    repo: "jessemail",
    branch: "main",
    folderPath: "src/assets/img/uploads",
    publicBaseUrl: "https://jessemail.de/assets/img/uploads",
    token: ""
  }
};

let map = null;
let dataLayer = null;
let drawTempLayer = null;
let activePolylineDraft = null;

function setStatus(message, type = "info") {
  const banner = document.getElementById("status-banner");
  if (!banner) return;
  banner.textContent = message || "";
  banner.dataset.statusType = type;
  banner.hidden = !message;
}

function sanitizeSafeUrl(url, fallback = "/travel/") {
  if (!url || typeof url !== "string") return fallback;
  const trimmed = url.trim();
  if (!trimmed) return fallback;
  if (trimmed.startsWith("/")) return trimmed;
  try {
    const parsed = new URL(trimmed, window.location.origin);
    if (parsed.protocol === "https:" || parsed.protocol === "http:") {
      return parsed.href;
    }
  } catch {
    return fallback;
  }
  return fallback;
}

function loadSavedConfigs() {
  try {
    const rawLocal = localStorage.getItem(GH_SESSION_STORAGE_KEY);
    const rawSession = sessionStorage.getItem(GH_SESSION_STORAGE_KEY);
    const parsed = rawLocal ? JSON.parse(rawLocal) : rawSession ? JSON.parse(rawSession) : null;
    if (parsed) {
      const expired = parsed.savedAt && Date.now() - parsed.savedAt > SESSION_TTL_MS;
      if (expired) {
        localStorage.removeItem(GH_SESSION_STORAGE_KEY);
      } else {
        state.ghConfig = {
          ...state.ghConfig,
          owner: parsed.owner || state.ghConfig.owner,
          repo: parsed.repo || state.ghConfig.repo,
          branch: parsed.branch || state.ghConfig.branch,
          filePath: parsed.filePath || state.ghConfig.filePath,
          token: parsed.token || "",
          persist: parsed.persist !== undefined ? Boolean(parsed.persist) : true
        };
      }
    }
  } catch {
    // Storage-Fehler ignorieren
  }

  try {
    const rawMedia = localStorage.getItem(MEDIA_CONFIG_STORAGE_KEY);
    if (rawMedia) {
      const parsedMedia = JSON.parse(rawMedia);
      state.mediaConfig = { ...state.mediaConfig, ...parsedMedia };
    }
  } catch {
    // Storage-Fehler ignorieren
  }

  try {
    const savedProfileId = localStorage.getItem(ACTIVE_PROFILE_STORAGE_KEY);
    if (savedProfileId) {
      state.selectedActiveProfileId = savedProfileId;
    }
  } catch {
    // Storage-Fehler ignorieren
  }
}

function saveGhConfig() {
  const payload = {
    owner: state.ghConfig.owner,
    repo: state.ghConfig.repo,
    branch: state.ghConfig.branch,
    filePath: state.ghConfig.filePath,
    token: state.ghConfig.token,
    persist: Boolean(state.ghConfig.persist),
    savedAt: Date.now()
  };
  try {
    if (state.ghConfig.persist) {
      localStorage.setItem(GH_SESSION_STORAGE_KEY, JSON.stringify(payload));
      sessionStorage.removeItem(GH_SESSION_STORAGE_KEY);
    } else {
      sessionStorage.setItem(GH_SESSION_STORAGE_KEY, JSON.stringify(payload));
      localStorage.removeItem(GH_SESSION_STORAGE_KEY);
    }
  } catch {
    // Storage-Fehler ignorieren
  }
}

function clearSavedGhToken() {
  state.ghConfig.token = "";
  try {
    localStorage.removeItem(GH_SESSION_STORAGE_KEY);
    sessionStorage.removeItem(GH_SESSION_STORAGE_KEY);
  } catch {
    // Storage-Fehler ignorieren
  }
}

function saveMediaConfig() {
  try {
    localStorage.setItem(MEDIA_CONFIG_STORAGE_KEY, JSON.stringify(state.mediaConfig));
  } catch {
    // Storage-Fehler ignorieren
  }
}

function saveActiveProfileId(profileId) {
  try {
    if (profileId) {
      localStorage.setItem(ACTIVE_PROFILE_STORAGE_KEY, profileId);
    } else {
      localStorage.removeItem(ACTIVE_PROFILE_STORAGE_KEY);
    }
  } catch {
    // Storage-Fehler ignorieren
  }
}

function getAllProfiles() {
  const profiles = Array.isArray(state.collection.profiles) ? [...state.collection.profiles] : [];
  const hasAnonFeature = state.collection.features.some(
    (f) => resolveFeatureProfile(f.properties, profiles).isAnonymous
  );
  const hasAnonProfile = profiles.some((p) => isAnonymousProfile(p.id || p.name));
  if ((hasAnonFeature || mode === "edit") && !hasAnonProfile) {
    profiles.push({ ...ANONYMOUS_PROFILE });
  }
  return profiles;
}

function isFeatureOwnedByActiveProfile(feature) {
  if (!state.activeProfile) return false;
  const resolved = resolveFeatureProfile(feature?.properties || {}, state.collection.profiles);
  if (state.activeProfile.id === ANONYMOUS_PROFILE.id) {
    return resolved.isAnonymous;
  }
  return !resolved.isAnonymous && resolved.id === state.activeProfile.id;
}

function getVisibleFeatures() {
  const all = Array.isArray(state.collection.features) ? state.collection.features : [];
  if (mode === "edit") {
    if (!state.activeProfile) return [];
    return all.filter((f) => isFeatureOwnedByActiveProfile(f));
  }

  return all.filter((f) => {
    const props = f.properties || {};
    const resolved = resolveFeatureProfile(props, state.collection.profiles);
    if (state.selectedProfileId !== "all") {
      if (state.selectedProfileId === ANONYMOUS_PROFILE.id) {
        if (!resolved.isAnonymous) return false;
      } else if (resolved.isAnonymous || resolved.id !== state.selectedProfileId) {
        return false;
      }
    }

    const photos = Array.isArray(props.photos) ? props.photos : [];
    if (state.selectedCategory === "photos") {
      return photos.length > 0;
    }
    if (state.selectedCategory === "place") {
      return props.category === "place" || f.geometry?.type === "Point";
    }
    if (state.selectedCategory === "street") {
      return props.category === "street" || f.geometry?.type === "LineString";
    }
    return true;
  });
}

function openLightbox(photos, startIndex = 0, featureName = "") {
  if (!Array.isArray(photos) || photos.length === 0) return;
  const backdrop = document.getElementById("photo-lightbox");
  if (!backdrop) return;

  state.lightboxPhotos = photos;
  state.lightboxIndex = Math.max(0, Math.min(startIndex, photos.length - 1));
  state.lightboxFeatureName = featureName;

  renderLightboxSlide();
  backdrop.hidden = false;
}

function renderLightboxSlide() {
  const photo = state.lightboxPhotos[state.lightboxIndex];
  if (!photo) return;

  const imgEl = document.getElementById("lightbox-image");
  const captionEl = document.getElementById("lightbox-caption");
  const counterEl = document.getElementById("lightbox-counter");
  const blogLinkEl = document.getElementById("lightbox-blog-link");

  if (imgEl) {
    const safeUrl = sanitizeSafeUrl(photo.url || photo.path, "/travel/");
    imgEl.src = safeUrl;
    imgEl.alt = photo.name || state.lightboxFeatureName || "Reisefoto";
  }

  if (captionEl) {
    const parts = [];
    if (state.lightboxFeatureName) parts.push(state.lightboxFeatureName);
    if (photo.name) parts.push(photo.name);
    if (photo.blogTitle) parts.push(`Eintrag: ${photo.blogTitle}`);
    captionEl.textContent = parts.join(" • ");
  }

  if (counterEl) {
    counterEl.textContent =
      state.lightboxPhotos.length > 1
        ? `Foto ${state.lightboxIndex + 1} von ${state.lightboxPhotos.length}`
        : "";
  }

  if (blogLinkEl) {
    if (photo.blogUrl) {
      blogLinkEl.href = sanitizeSafeUrl(photo.blogUrl, "/travel/");
      blogLinkEl.hidden = false;
    } else {
      blogLinkEl.href = "/travel/";
      blogLinkEl.hidden = false;
    }
  }
}

function closeLightbox() {
  const backdrop = document.getElementById("photo-lightbox");
  if (backdrop) {
    backdrop.hidden = true;
  }
}

function createPopupContent(feature) {
  const props = feature.properties || {};
  const profile = resolveFeatureProfile(props, state.collection.profiles);
  const photos = Array.isArray(props.photos) ? props.photos : [];

  const container = document.createElement("div");
  container.className = "map-popup";

  const title = document.createElement("h3");
  title.className = "map-popup-title";
  title.textContent = props.name || "Unbenannter Eintrag";
  container.appendChild(title);

  const meta = document.createElement("div");
  meta.className = "map-popup-meta";
  const badge = document.createElement("span");
  badge.className = "profile-tag";
  badge.textContent = profile.name;
  badge.style.setProperty("--profile-color", profile.color);
  meta.appendChild(badge);

  if (props.visitedAt) {
    const dateSpan = document.createElement("span");
    dateSpan.textContent = props.visitedAt;
    meta.appendChild(dateSpan);
  }
  container.appendChild(meta);

  if (props.notes) {
    const notesEl = document.createElement("p");
    notesEl.className = "map-popup-notes";
    notesEl.textContent = props.notes;
    container.appendChild(notesEl);
  }

  if (photos.length > 0) {
    const gallery = document.createElement("div");
    gallery.className = "popup-photo-grid";
    photos.forEach((ph, idx) => {
      const thumb = document.createElement("img");
      thumb.className = "popup-photo-thumb";
      thumb.src = sanitizeSafeUrl(ph.url || ph.path, "/travel/");
      thumb.alt = ph.name || props.name || "Foto";
      thumb.loading = "lazy";
      thumb.addEventListener("click", (e) => {
        e.preventDefault();
        e.stopPropagation();
        openLightbox(photos, idx, props.name || "");
      });
      gallery.appendChild(thumb);
    });
    container.appendChild(gallery);
  }

  if (mode === "edit" && isFeatureOwnedByActiveProfile(feature)) {
    const globalIdx = state.collection.features.indexOf(feature);
    if (globalIdx !== -1) {
      const editBtn = document.createElement("button");
      editBtn.type = "button";
      editBtn.className = "btn btn-secondary btn-compact map-popup-edit-btn";
      editBtn.textContent = "Bearbeiten";
      editBtn.addEventListener("click", () => {
        selectFeatureForEdit(globalIdx);
      });
      container.appendChild(editBtn);
    }
  }

  return container;
}

function buildPhotoMarkerIcon(photos, color) {
  const firstPhoto = photos[0];
  const imgUrl = sanitizeSafeUrl(firstPhoto?.url || firstPhoto?.path, "");
  const count = photos.length;
  const badgeHtml = count > 1 ? `<span class="photo-pin-badge">${count}&times;</span>` : "";
  const imgHtml = imgUrl
    ? `<img src="${imgUrl}" alt="" loading="lazy" />`
    : `<span class="photo-pin-fallback">&#128247;</span>`;

  return window.L.divIcon({
    className: "photo-pin-wrapper",
    html: `<div class="photo-pin" style="border-color:${normalizeHexColor(color, "#f97316")}">${imgHtml}${badgeHtml}</div>`,
    iconSize: [44, 44],
    iconAnchor: [22, 22],
    popupAnchor: [0, -22]
  });
}

function renderMapFeatures() {
  if (!map || !dataLayer || !window.L) return;
  dataLayer.clearLayers();

  const visibleFeatures = getVisibleFeatures();
  const bounds = [];

  visibleFeatures.forEach((feature) => {
    const props = feature.properties || {};
    const profile = resolveFeatureProfile(props, state.collection.profiles);
    const photos = Array.isArray(props.photos) ? props.photos : [];
    const geom = feature.geometry;
    if (!geom) return;

    if (geom.type === "Point" && Array.isArray(geom.coordinates) && geom.coordinates.length >= 2) {
      const [lon, lat] = geom.coordinates;
      if (!Number.isFinite(lat) || !Number.isFinite(lon)) return;
      bounds.push([lat, lon]);

      const marker =
        photos.length > 0
          ? window.L.marker([lat, lon], { icon: buildPhotoMarkerIcon(photos, profile.color) })
          : window.L.circleMarker([lat, lon], {
              radius: 9,
              color: "#ffffff",
              weight: 2,
              fillColor: profile.color,
              fillOpacity: 0.92
            });

      marker.bindPopup(() => createPopupContent(feature), { maxWidth: 320 });
      marker.addTo(dataLayer);
    } else if (geom.type === "LineString" && Array.isArray(geom.coordinates) && geom.coordinates.length >= 2) {
      const latLngs = geom.coordinates
        .map(([lon, lat]) => (Number.isFinite(lat) && Number.isFinite(lon) ? [lat, lon] : null))
        .filter(Boolean);
      if (latLngs.length >= 2) {
        latLngs.forEach((pt) => bounds.push(pt));
        const polyline = window.L.polyline(latLngs, {
          color: profile.color,
          weight: 5,
          opacity: 0.88
        });
        polyline.bindPopup(() => createPopupContent(feature), { maxWidth: 320 });
        polyline.addTo(dataLayer);
      }
    }
  });

  if (bounds.length > 0 && !state.hasFittedInitialBounds) {
    state.hasFittedInitialBounds = true;
    map.fitBounds(bounds, { padding: [36, 36], maxZoom: 14 });
  }
}

function renderPublicProfileFilters() {
  const container = document.getElementById("profile-filter-pills");
  if (!container) return;
  container.innerHTML = "";

  const allBtn = document.createElement("button");
  allBtn.type = "button";
  allBtn.className = `filter-pill ${state.selectedProfileId === "all" ? "is-active" : ""}`;
  allBtn.textContent = "Alle Profile";
  allBtn.addEventListener("click", () => {
    state.selectedProfileId = "all";
    renderPublicProfileFilters();
    renderMapFeatures();
  });
  container.appendChild(allBtn);

  getAllProfiles().forEach((prof) => {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = `filter-pill ${state.selectedProfileId === prof.id ? "is-active" : ""}`;
    btn.style.setProperty("--profile-color", prof.color);

    const dot = document.createElement("span");
    dot.className = "pill-dot";
    dot.style.backgroundColor = prof.color;
    btn.appendChild(dot);

    const label = document.createElement("span");
    label.textContent = prof.name;
    btn.appendChild(label);

    btn.addEventListener("click", () => {
      state.selectedProfileId = prof.id;
      renderPublicProfileFilters();
      renderMapFeatures();
    });
    container.appendChild(btn);
  });
}

function updateActiveProfileHeader() {
  const dotEl = document.getElementById("active-profile-dot");
  const nameEl = document.getElementById("active-profile-name");
  const countEl = document.getElementById("own-feature-count");
  const unsavedEl = document.getElementById("unsaved-badge");
  const pushBtn = document.getElementById("push-github-btn");

  if (state.activeProfile) {
    if (dotEl) dotEl.style.backgroundColor = state.activeProfile.color;
    if (nameEl) nameEl.textContent = state.activeProfile.name;
  } else {
    if (dotEl) dotEl.style.backgroundColor = "#64748b";
    if (nameEl) nameEl.textContent = "Kein Profil gewählt";
  }

  const ownFeatures = getVisibleFeatures();
  if (countEl) countEl.textContent = String(ownFeatures.length);
  if (unsavedEl) unsavedEl.hidden = !state.dirty;
  if (pushBtn) pushBtn.disabled = !state.dirty || !state.ghConfig.token;
}

function renderOwnFeaturesList() {
  const listEl = document.getElementById("own-features-list");
  if (!listEl) return;
  listEl.innerHTML = "";

  if (!state.activeProfile) {
    const empty = document.createElement("li");
    empty.className = "own-feature-empty";
    empty.textContent = "Bitte zuerst ein Profil im Netflix-Picker auswählen.";
    listEl.appendChild(empty);
    return;
  }

  const ownIndices = [];
  state.collection.features.forEach((feat, idx) => {
    if (isFeatureOwnedByActiveProfile(feat)) {
      ownIndices.push(idx);
    }
  });

  if (ownIndices.length === 0) {
    const empty = document.createElement("li");
    empty.className = "own-feature-empty";
    empty.textContent = `Noch keine eigenen Einträge für „${state.activeProfile.name}“ vorhanden.`;
    listEl.appendChild(empty);
    return;
  }

  ownIndices.forEach((globalIdx) => {
    const feat = state.collection.features[globalIdx];
    const props = feat.properties || {};
    const li = document.createElement("li");
    li.className = `own-feature-item ${state.editingFeatureIndex === globalIdx ? "is-selected" : ""}`;

    const titleBtn = document.createElement("button");
    titleBtn.type = "button";
    titleBtn.className = "own-feature-select-btn";

    const nameSpan = document.createElement("span");
    nameSpan.className = "own-feature-name";
    nameSpan.textContent = props.name || "Unbenannt";
    titleBtn.appendChild(nameSpan);

    const metaSpan = document.createElement("span");
    metaSpan.className = "own-feature-meta";
    const catLabel = props.category === "street" ? "Straßenzug" : props.category === "photo" ? "Foto-Ort" : "Ort";
    const photoCount = Array.isArray(props.photos) ? props.photos.length : 0;
    metaSpan.textContent = `${catLabel}${props.visitedAt ? ` • ${props.visitedAt}` : ""}${photoCount ? ` • ${photoCount} Foto(s)` : ""}`;
    titleBtn.appendChild(metaSpan);

    titleBtn.addEventListener("click", () => {
      selectFeatureForEdit(globalIdx);
      if (map && feat.geometry) {
        if (feat.geometry.type === "Point") {
          const [lon, lat] = feat.geometry.coordinates;
          map.setView([lat, lon], Math.max(map.getZoom(), 14));
        } else if (feat.geometry.type === "LineString" && feat.geometry.coordinates.length > 0) {
          const latLngs = feat.geometry.coordinates.map(([lon, lat]) => [lat, lon]);
          map.fitBounds(latLngs, { padding: [32, 32] });
        }
      }
    });

    li.appendChild(titleBtn);
    listEl.appendChild(li);
  });
}

function renderFeatureFormPhotos() {
  const previewEl = document.getElementById("feature-photos-preview");
  if (!previewEl) return;
  previewEl.innerHTML = "";

  const currentPhotos = Array.isArray(state.draftFeaturePhotos) ? state.draftFeaturePhotos : [];
  if (currentPhotos.length === 0) {
    const hint = document.createElement("p");
    hint.className = "inspector-hint";
    hint.textContent = "Keine Fotos verknüpft.";
    previewEl.appendChild(hint);
    return;
  }

  currentPhotos.forEach((ph, idx) => {
    const chip = document.createElement("div");
    chip.className = "photo-chip";

    const img = document.createElement("img");
    img.src = sanitizeSafeUrl(ph.url || ph.path, "/travel/");
    img.alt = ph.name || "Foto";
    chip.appendChild(img);

    const label = document.createElement("span");
    label.textContent = ph.blogTitle ? `${ph.name} (${ph.blogTitle})` : ph.name || `Foto ${idx + 1}`;
    chip.appendChild(label);

    const removeBtn = document.createElement("button");
    removeBtn.type = "button";
    removeBtn.className = "photo-chip-remove";
    removeBtn.setAttribute("aria-label", "Foto entfernen");
    removeBtn.textContent = "\u00d7";
    removeBtn.addEventListener("click", () => {
      state.draftFeaturePhotos.splice(idx, 1);
      renderFeatureFormPhotos();
    });
    chip.appendChild(removeBtn);

    previewEl.appendChild(chip);
  });
}

function selectFeatureForEdit(globalIdx) {
  const feat = state.collection.features[globalIdx];
  if (!feat) return;
  if (!isFeatureOwnedByActiveProfile(feat)) {
    setStatus("Dieses Feature gehört einem anderen Profil und kann hier nicht bearbeitet werden.", "warning");
    return;
  }

  state.editingFeatureIndex = globalIdx;
  state.pendingGeometry = null;
  state.pendingCategory = null;
  state.draftFeaturePhotos = Array.isArray(feat.properties?.photos) ? [...feat.properties.photos] : [];

  const form = document.getElementById("feature-form");
  const titleEl = document.getElementById("feature-form-title");
  const nameInput = document.getElementById("feature-name");
  const catSelect = document.getElementById("feature-category");
  const dateInput = document.getElementById("feature-visited-at");
  const notesInput = document.getElementById("feature-notes");

  if (form) form.hidden = false;
  if (titleEl) titleEl.textContent = "Eintrag bearbeiten";
  if (nameInput) nameInput.value = feat.properties?.name || "";
  if (catSelect) catSelect.value = feat.properties?.category || "place";
  if (dateInput) dateInput.value = feat.properties?.visitedAt || "";
  if (notesInput) notesInput.value = feat.properties?.notes || "";

  renderFeatureFormPhotos();
  renderOwnFeaturesList();
}

function openNewFeatureForm(geometry, defaultCategory = "place", initialPhotos = []) {
  if (!state.activeProfile) {
    openNetflixProfilePicker();
    return;
  }

  state.editingFeatureIndex = null;
  state.pendingGeometry = geometry;
  state.pendingCategory = defaultCategory;
  state.draftFeaturePhotos = [...initialPhotos];

  const form = document.getElementById("feature-form");
  const titleEl = document.getElementById("feature-form-title");
  const nameInput = document.getElementById("feature-name");
  const catSelect = document.getElementById("feature-category");
  const dateInput = document.getElementById("feature-visited-at");
  const notesInput = document.getElementById("feature-notes");

  if (form) form.hidden = false;
  if (titleEl) titleEl.textContent = "Neuen Eintrag speichern";
  if (nameInput) nameInput.value = initialPhotos[0]?.name ? initialPhotos[0].name.replace(/\.[^.]+$/, "") : "";
  if (catSelect) catSelect.value = defaultCategory;
  if (dateInput) dateInput.value = new Date().toISOString().slice(0, 10);
  if (notesInput) notesInput.value = "";

  renderFeatureFormPhotos();
}

function hideFeatureForm() {
  state.editingFeatureIndex = null;
  state.pendingGeometry = null;
  state.pendingCategory = null;
  state.draftFeaturePhotos = [];
  if (drawTempLayer) {
    drawTempLayer.clearLayers();
  }
  activePolylineDraft = null;
  const form = document.getElementById("feature-form");
  if (form) form.hidden = true;
  renderOwnFeaturesList();
}

function ensureProfileInCollection(profile) {
  if (!profile) return;
  const profiles = Array.isArray(state.collection.profiles) ? [...state.collection.profiles] : [];
  const idx = profiles.findIndex((p) => p.id === profile.id);
  const entry = {
    id: profile.id,
    name: profile.name,
    color: normalizeHexColor(profile.color, ANONYMOUS_PROFILE.color)
  };
  if (idx === -1) {
    profiles.push(entry);
  } else {
    profiles[idx] = entry;
  }
  state.collection.profiles = profiles;
}

function selectActiveProfile(profile) {
  state.activeProfile = {
    id: profile.id,
    name: profile.name,
    color: normalizeHexColor(profile.color, ANONYMOUS_PROFILE.color),
    isAnonymous: isAnonymousProfile(profile.id || profile.name)
  };
  ensureProfileInCollection(state.activeProfile);
  saveActiveProfileId(state.activeProfile.id);
  hideFeatureForm();
  updateActiveProfileHeader();
  renderOwnFeaturesList();
  renderMapFeatures();
  closeNetflixProfilePicker();
  setStatus(`Profil „${state.activeProfile.name}“ aktiv – es werden nur deine eigenen Einträge angezeigt.`, "info");
}

function openNetflixProfilePicker() {
  const overlay = document.getElementById("profile-picker-overlay");
  if (!overlay) return;

  const grid = document.getElementById("netflix-profile-grid");
  const createPanel = document.getElementById("netflix-create-panel");
  if (createPanel) createPanel.hidden = true;

  if (grid) {
    grid.innerHTML = "";
    const profiles = getAllProfiles();

    profiles.forEach((prof) => {
      const tile = document.createElement("button");
      tile.type = "button";
      tile.className = `netflix-profile-tile ${state.activeProfile?.id === prof.id ? "is-selected" : ""}`;
      tile.setAttribute("role", "listitem");

      const avatar = document.createElement("div");
      avatar.className = "netflix-avatar";
      avatar.style.backgroundColor = normalizeHexColor(prof.color, "#f97316");
      avatar.textContent = (prof.name || "?").trim().slice(0, 2).toUpperCase();
      tile.appendChild(avatar);

      const label = document.createElement("span");
      label.className = "netflix-profile-name";
      label.textContent = prof.name;
      tile.appendChild(label);

      tile.addEventListener("click", () => {
        selectActiveProfile(prof);
      });

      grid.appendChild(tile);
    });

    const addTile = document.createElement("button");
    addTile.type = "button";
    addTile.className = "netflix-profile-tile netflix-add-tile";
    addTile.setAttribute("role", "listitem");

    const plusAvatar = document.createElement("div");
    plusAvatar.className = "netflix-avatar netflix-avatar-plus";
    plusAvatar.textContent = "+";
    addTile.appendChild(plusAvatar);

    const plusLabel = document.createElement("span");
    plusLabel.className = "netflix-profile-name";
    plusLabel.textContent = "Neues Profil";
    addTile.appendChild(plusLabel);

    addTile.addEventListener("click", () => {
      if (createPanel) {
        createPanel.hidden = false;
        const nameInput = document.getElementById("netflix-new-profile-name");
        if (nameInput) nameInput.focus();
      }
    });

    grid.appendChild(addTile);
  }

  overlay.classList.add("is-open");
  overlay.hidden = false;
}

function closeNetflixProfilePicker() {
  const overlay = document.getElementById("profile-picker-overlay");
  if (!overlay) return;
  overlay.classList.remove("is-open");
  overlay.hidden = true;
}

function renderColorSwatches() {
  const container = document.getElementById("netflix-color-swatches");
  const colorInput = document.getElementById("netflix-new-profile-color");
  if (!container || !colorInput) return;
  container.innerHTML = "";

  DEFAULT_PROFILE_COLORS.forEach((hex) => {
    const swatch = document.createElement("button");
    swatch.type = "button";
    swatch.className = "color-swatch";
    swatch.style.backgroundColor = hex;
    swatch.setAttribute("aria-label", `Farbe ${hex}`);
    swatch.addEventListener("click", () => {
      colorInput.value = hex;
    });
    container.appendChild(swatch);
  });
}

async function loadInitialGeoJson() {
  const client = new GitHubGeoJsonClient(state.ghConfig);
  try {
    const { collection, sha } = await client.loadGeoJson();
    state.collection = normalizeCollection(collection);
    state.sha = sha;
    state.dirty = false;
  } catch {
    try {
      const localRes = await fetch("/data/visited.geojson", { cache: "no-store" });
      if (localRes.ok) {
        const localJson = await localRes.json();
        state.collection = normalizeCollection(localJson);
      }
    } catch {
      state.collection = normalizeCollection({ type: "FeatureCollection", profiles: [], features: [] });
    }
  }

  if (mode === "public") {
    renderPublicProfileFilters();
  } else {
    const profiles = getAllProfiles();
    if (state.selectedActiveProfileId) {
      const matched = profiles.find((p) => p.id === state.selectedActiveProfileId);
      if (matched) {
        state.activeProfile = {
          id: matched.id,
          name: matched.name,
          color: matched.color,
          isAnonymous: isAnonymousProfile(matched.id)
        };
      }
    }
    updateActiveProfileHeader();
    renderOwnFeaturesList();
  }

  renderMapFeatures();
}

async function pushChangesToGitHub() {
  if (!state.ghConfig.token) {
    openModal("github-modal");
    setStatus("Bitte zuerst einen GitHub Personal Access Token hinterlegen.", "warning");
    return;
  }

  const client = new GitHubGeoJsonClient(state.ghConfig);
  try {
    setStatus("Prüfe Berechtigungen und speichere auf GitHub...", "info");
    await client.verifyWriteAccess();
    const latest = await client.loadGeoJson();
    const currentSha = latest.sha || state.sha;
    const profileLabel = state.activeProfile?.name || "Anonym";
    const result = await client.saveGeoJson(
      state.collection,
      currentSha,
      `feat(travel): update visited.geojson (${profileLabel})`
    );
    state.sha = result.sha || currentSha;
    state.dirty = false;
    updateActiveProfileHeader();
    setStatus("Änderungen erfolgreich in visited.geojson gepusht.", "success");
  } catch (err) {
    setStatus(err?.message || "Fehler beim Push nach GitHub.", "error");
  }
}

async function loadMediaImages() {
  const client = new GitHubMediaClient(state.mediaConfig);
  try {
    setStatus("Lade Bilder aus Repository...", "info");
    state.images = await client.listImages();
    renderPhotoPickerGrid();
    setStatus(`${state.images.length} Bilder geladen.`, "success");
  } catch (err) {
    setStatus(err?.message || "Bilder konnten nicht geladen werden.", "error");
  }
}

async function handleSelectPickerPhoto(imgItem) {
  state.selectedPickerPhoto = imgItem;
  const linkBox = document.getElementById("photo-blog-link-box");
  const urlInput = document.getElementById("photo-blog-url-input");
  const titleInput = document.getElementById("photo-blog-title-input");
  const matchesSelect = document.getElementById("photo-blog-matches-select");
  const confirmBtn = document.getElementById("confirm-photo-selection-btn");

  if (confirmBtn) confirmBtn.disabled = false;
  if (linkBox) linkBox.hidden = false;
  if (urlInput) urlInput.value = "https://jessemail.de/travel";
  if (titleInput) titleInput.value = "";
  if (matchesSelect) {
    matchesSelect.innerHTML = "";
    matchesSelect.hidden = true;
  }

  try {
    const mediaClient = new GitHubMediaClient(state.mediaConfig);
    const blogLinks = await mediaClient.findBlogLinksForImage(imgItem.name, {
      travelFolder: "src/travel",
      blogBaseUrl: "https://jessemail.de/travel"
    });

    if (blogLinks.length > 0) {
      if (urlInput) urlInput.value = blogLinks[0].url;
      if (titleInput) titleInput.value = blogLinks[0].title;

      if (blogLinks.length > 1 && matchesSelect) {
        matchesSelect.hidden = false;
        blogLinks.forEach((match) => {
          const opt = document.createElement("option");
          opt.value = match.url;
          opt.textContent = match.label;
          opt.dataset.title = match.title;
          matchesSelect.appendChild(opt);
        });
        matchesSelect.addEventListener("change", () => {
          const chosen = matchesSelect.selectedOptions[0];
          if (chosen && urlInput) {
            urlInput.value = chosen.value;
            if (titleInput && chosen.dataset.title) {
              titleInput.value = chosen.dataset.title;
            }
          }
        });
      }
    }
  } catch {
    // Fallback auf /travel bleibt aktiv
  }
}

function renderPhotoPickerGrid() {
  const grid = document.getElementById("photo-picker-grid");
  if (!grid) return;
  grid.innerHTML = "";

  const query = (document.getElementById("photo-search-input")?.value || "").trim().toLowerCase();
  const filtered = state.images.filter((img) => !query || img.name.toLowerCase().includes(query));

  if (filtered.length === 0) {
    const empty = document.createElement("p");
    empty.className = "inspector-hint";
    empty.textContent = "Keine passenden Bilder gefunden.";
    grid.appendChild(empty);
    return;
  }

  filtered.forEach((imgItem) => {
    const card = document.createElement("button");
    card.type = "button";
    card.className = `photo-picker-card ${state.selectedPickerPhoto?.name === imgItem.name ? "is-selected" : ""}`;

    const thumb = document.createElement("img");
    thumb.src = sanitizeSafeUrl(imgItem.publicUrl || imgItem.rawUrl, "");
    thumb.alt = imgItem.name;
    thumb.loading = "lazy";
    thumb.decoding = "async";
    thumb.addEventListener("error", () => {
      if (imgItem.rawUrl && thumb.src !== imgItem.rawUrl) {
        thumb.src = imgItem.rawUrl;
      }
    });
    card.appendChild(thumb);

    const name = document.createElement("span");
    name.className = "photo-picker-name";
    name.textContent = imgItem.name;
    card.appendChild(name);

    card.addEventListener("click", () => {
      renderPhotoPickerGrid();
      handleSelectPickerPhoto(imgItem);
    });

    grid.appendChild(card);
  });
}

function openModal(id) {
  const el = document.getElementById(id);
  if (el) el.hidden = false;
}

function closeModal(id) {
  const el = document.getElementById(id);
  if (el) el.hidden = true;
}

function initMap() {
  const mapEl = document.getElementById("travel-map");
  if (!mapEl) return;

  if (!window.L) {
    setStatus("Leaflet-Kartenbibliothek konnte nicht geladen werden.", "error");
    return;
  }

  map = window.L.map(mapEl, {
    center: [50.0826, 8.2414],
    zoom: 6
  });

  window.L.tileLayer("https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png", {
    maxZoom: 19,
    attribution: "&copy; OpenStreetMap contributors"
  }).addTo(map);

  dataLayer = window.L.layerGroup().addTo(map);
  if (mode === "edit") {
    drawTempLayer = window.L.layerGroup().addTo(map);

    map.on("click", (e) => {
      const lat = Number.parseFloat(e.latlng.lat.toFixed(6));
      const lon = Number.parseFloat(e.latlng.lng.toFixed(6));

      if (state.drawMode === "marker") {
        state.drawMode = null;
        drawTempLayer.clearLayers();
        window.L.circleMarker([lat, lon], {
          radius: 8,
          color: state.activeProfile?.color || "#f97316"
        }).addTo(drawTempLayer);
        openNewFeatureForm({ type: "Point", coordinates: [lon, lat] }, "place", []);
      } else if (state.drawMode === "photo-marker") {
        state.drawMode = null;
        state.pendingPhotoMarkerCoords = [lon, lat];
        openModal("photo-picker-modal");
        if (state.images.length === 0) {
          loadMediaImages();
        } else {
          renderPhotoPickerGrid();
        }
      } else if (state.drawMode === "polyline") {
        if (!activePolylineDraft) {
          activePolylineDraft = {
            coords: [[lon, lat]],
            line: window.L.polyline([[lat, lon]], {
              color: state.activeProfile?.color || "#f97316",
              weight: 4,
              dashArray: "6,4"
            }).addTo(drawTempLayer)
          };
          setStatus("Weitere Punkte auf der Karte klicken – Doppelklick beendet den Straßenzug.", "info");
        } else {
          activePolylineDraft.coords.push([lon, lat]);
          activePolylineDraft.line.setLatLngs(activePolylineDraft.coords.map(([cLon, cLat]) => [cLat, cLon]));
        }
      }
    });

    map.on("dblclick", () => {
      if (state.drawMode === "polyline" && activePolylineDraft && activePolylineDraft.coords.length >= 2) {
        const finalCoords = [...activePolylineDraft.coords];
        state.drawMode = null;
        activePolylineDraft = null;
        openNewFeatureForm({ type: "LineString", coordinates: finalCoords }, "street", []);
      }
    });
  }
}

function bindEvents() {
  // Lightbox events
  document.getElementById("lightbox-close-btn")?.addEventListener("click", closeLightbox);
  document.getElementById("photo-lightbox")?.addEventListener("click", (e) => {
    if (e.target.id === "photo-lightbox") closeLightbox();
  });
  document.getElementById("lightbox-prev-btn")?.addEventListener("click", () => {
    if (!state.lightboxPhotos.length) return;
    state.lightboxIndex = (state.lightboxIndex - 1 + state.lightboxPhotos.length) % state.lightboxPhotos.length;
    renderLightboxSlide();
  });
  document.getElementById("lightbox-next-btn")?.addEventListener("click", () => {
    if (!state.lightboxPhotos.length) return;
    state.lightboxIndex = (state.lightboxIndex + 1) % state.lightboxPhotos.length;
    renderLightboxSlide();
  });

  // Category filter pills on public map
  document.querySelectorAll("[data-category-filter]").forEach((btn) => {
    btn.addEventListener("click", () => {
      state.selectedCategory = btn.dataset.categoryFilter || "all";
      document.querySelectorAll("[data-category-filter]").forEach((b) => {
        b.classList.toggle("is-active", b === btn);
      });
      renderMapFeatures();
    });
  });

  if (mode !== "edit") return;

  // Netflix profile picker
  document.getElementById("open-profile-picker-btn")?.addEventListener("click", openNetflixProfilePicker);
  document.getElementById("netflix-close-picker-btn")?.addEventListener("click", closeNetflixProfilePicker);
  document.getElementById("netflix-add-profile-btn")?.addEventListener("click", () => {
    const createPanel = document.getElementById("netflix-create-panel");
    if (createPanel) createPanel.hidden = false;
  });
  document.getElementById("netflix-cancel-profile-btn")?.addEventListener("click", () => {
    const createPanel = document.getElementById("netflix-create-panel");
    if (createPanel) createPanel.hidden = true;
  });
  document.getElementById("netflix-save-profile-btn")?.addEventListener("click", () => {
    const nameInput = document.getElementById("netflix-new-profile-name");
    const colorInput = document.getElementById("netflix-new-profile-color");
    const rawName = (nameInput?.value || "").trim();
    if (!rawName) {
      setStatus("Bitte einen Profilnamen eingeben.", "warning");
      return;
    }
    const id = slugifyProfileId(rawName);
    const color = normalizeHexColor(colorInput?.value || "#f97316", "#f97316");
    const created = { id, name: rawName, color };
    ensureProfileInCollection(created);
    state.dirty = true;
    if (nameInput) nameInput.value = "";
    selectActiveProfile(created);
  });

  // Draw modes
  document.getElementById("draw-marker-btn")?.addEventListener("click", () => {
    if (!state.activeProfile) {
      openNetflixProfilePicker();
      return;
    }
    state.drawMode = "marker";
    activePolylineDraft = null;
    setStatus("Klicke auf die Karte, um einen Ort zu setzen.", "info");
  });

  document.getElementById("draw-polyline-btn")?.addEventListener("click", () => {
    if (!state.activeProfile) {
      openNetflixProfilePicker();
      return;
    }
    state.drawMode = "polyline";
    activePolylineDraft = null;
    drawTempLayer?.clearLayers();
    setStatus("Klicke Punkte für den Straßenzug ab – Doppelklick zum Abschließen.", "info");
  });

  document.getElementById("place-photo-marker-btn")?.addEventListener("click", () => {
    if (!state.activeProfile) {
      openNetflixProfilePicker();
      return;
    }
    state.drawMode = "photo-marker";
    setStatus("Klicke auf die Karte, wo der Foto-Marker platziert werden soll.", "info");
  });

  // GPX Import
  document.getElementById("gpx-file-input")?.addEventListener("change", async (e) => {
    if (!state.activeProfile) {
      openNetflixProfilePicker();
      return;
    }
    const files = Array.from(e.target.files || []);
    if (files.length === 0) return;

    let addedCount = 0;
    for (const file of files) {
      try {
        const text = await file.text();
        const parsed = parseGpxToFeatures(text, { profile: state.activeProfile });
        if (parsed.length > 0) {
          state.collection.features.push(...parsed);
          addedCount += parsed.length;
        }
      } catch (err) {
        setStatus(err?.message || `Fehler beim Lesen von ${file.name}.`, "error");
      }
    }

    if (addedCount > 0) {
      state.dirty = true;
      updateActiveProfileHeader();
      renderOwnFeaturesList();
      renderMapFeatures();
      setStatus(`${addedCount} GPX-Eintrag/Einträge für „${state.activeProfile.name}“ importiert.`, "success");
    }
    e.target.value = "";
  });

  // Feature form submit / delete / cancel
  document.getElementById("feature-form")?.addEventListener("submit", (e) => {
    e.preventDefault();
    if (!state.activeProfile) {
      openNetflixProfilePicker();
      return;
    }

    const name = (document.getElementById("feature-name")?.value || "").trim() || "Unbenannter Eintrag";
    const category = document.getElementById("feature-category")?.value || "place";
    const visitedAt = (document.getElementById("feature-visited-at")?.value || "").trim();
    const notes = (document.getElementById("feature-notes")?.value || "").trim();
    const photos = Array.isArray(state.draftFeaturePhotos) ? [...state.draftFeaturePhotos] : [];

    const baseProps = {
      name,
      category: photos.length > 0 && category === "place" ? "photo" : category,
      visitedAt,
      notes,
      photos,
      profileId: state.activeProfile.id,
      profileName: state.activeProfile.name,
      profileColor: state.activeProfile.color
    };

    if (state.editingFeatureIndex !== null) {
      const existing = state.collection.features[state.editingFeatureIndex];
      if (existing) {
        state.collection.features[state.editingFeatureIndex] = {
          ...existing,
          properties: {
            ...(existing.properties || {}),
            ...baseProps,
            id: existing.properties?.id || `feat-${Date.now()}`
          }
        };
      }
    } else if (state.pendingGeometry) {
      state.collection.features.push({
        type: "Feature",
        geometry: state.pendingGeometry,
        properties: {
          id: `feat-${Date.now()}`,
          ...baseProps
        }
      });
    }

    state.dirty = true;
    hideFeatureForm();
    updateActiveProfileHeader();
    renderOwnFeaturesList();
    renderMapFeatures();
    setStatus("Eintrag lokal aktualisiert – mit „Zu GitHub pushen“ veröffentlichen.", "info");
  });

  document.getElementById("delete-feature-btn")?.addEventListener("click", () => {
    if (state.editingFeatureIndex === null) return;
    const feat = state.collection.features[state.editingFeatureIndex];
    if (!feat || !isFeatureOwnedByActiveProfile(feat)) return;
    state.collection.features.splice(state.editingFeatureIndex, 1);
    state.dirty = true;
    hideFeatureForm();
    updateActiveProfileHeader();
    renderOwnFeaturesList();
    renderMapFeatures();
    setStatus("Eintrag entfernt.", "info");
  });

  document.getElementById("cancel-feature-btn")?.addEventListener("click", hideFeatureForm);

  // Modals open / close
  document.getElementById("open-github-modal-btn")?.addEventListener("click", () => {
    const ownerEl = document.getElementById("gh-owner");
    const repoEl = document.getElementById("gh-repo");
    const branchEl = document.getElementById("gh-branch");
    const pathEl = document.getElementById("gh-path");
    const tokenEl = document.getElementById("gh-token");
    const persistEl = document.getElementById("gh-persist-session");

    if (ownerEl) ownerEl.value = state.ghConfig.owner;
    if (repoEl) repoEl.value = state.ghConfig.repo;
    if (branchEl) branchEl.value = state.ghConfig.branch;
    if (pathEl) pathEl.value = state.ghConfig.filePath;
    if (tokenEl) tokenEl.value = state.ghConfig.token;
    if (persistEl) persistEl.checked = Boolean(state.ghConfig.persist);
    openModal("github-modal");
  });

  document.getElementById("open-media-modal-btn")?.addEventListener("click", () => {
    const ownerEl = document.getElementById("media-owner");
    const repoEl = document.getElementById("media-repo");
    const branchEl = document.getElementById("media-branch");
    const folderEl = document.getElementById("media-folder");
    const pubEl = document.getElementById("media-public-base");
    const tokenEl = document.getElementById("media-token");

    if (ownerEl) ownerEl.value = state.mediaConfig.owner;
    if (repoEl) repoEl.value = state.mediaConfig.repo;
    if (branchEl) branchEl.value = state.mediaConfig.branch;
    if (folderEl) folderEl.value = state.mediaConfig.folderPath;
    if (pubEl) pubEl.value = state.mediaConfig.publicBaseUrl;
    if (tokenEl) tokenEl.value = state.mediaConfig.token;
    openModal("media-modal");
  });

  document.querySelectorAll("[data-close-modal]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const targetId = btn.dataset.closeModal;
      if (targetId) closeModal(targetId);
    });
  });

  document.getElementById("github-config-form")?.addEventListener("submit", async (e) => {
    e.preventDefault();
    state.ghConfig = {
      owner: (document.getElementById("gh-owner")?.value || "dumpeldown").trim(),
      repo: (document.getElementById("gh-repo")?.value || "jessemail").trim(),
      branch: (document.getElementById("gh-branch")?.value || "main").trim(),
      filePath: (document.getElementById("gh-path")?.value || "src/data/visited.geojson").trim(),
      token: (document.getElementById("gh-token")?.value || "").trim(),
      persist: Boolean(document.getElementById("gh-persist-session")?.checked)
    };
    saveGhConfig();
    closeModal("github-modal");
    await loadInitialGeoJson();
    updateActiveProfileHeader();
    setStatus("GitHub-Konfiguration gespeichert und GeoJSON neu geladen.", "success");
  });

  document.getElementById("gh-clear-token-btn")?.addEventListener("click", () => {
    clearSavedGhToken();
    const tokenEl = document.getElementById("gh-token");
    if (tokenEl) tokenEl.value = "";
    updateActiveProfileHeader();
    setStatus("Gespeichertes Token gelöscht.", "info");
  });

  document.getElementById("media-config-form")?.addEventListener("submit", async (e) => {
    e.preventDefault();
    state.mediaConfig = {
      owner: (document.getElementById("media-owner")?.value || "dumpeldown").trim(),
      repo: (document.getElementById("media-repo")?.value || "jessemail").trim(),
      branch: (document.getElementById("media-branch")?.value || "main").trim(),
      folderPath: (document.getElementById("media-folder")?.value || "src/assets/img/uploads").trim(),
      publicBaseUrl: (document.getElementById("media-public-base")?.value || "https://jessemail.de/assets/img/uploads").trim(),
      token: (document.getElementById("media-token")?.value || "").trim()
    };
    saveMediaConfig();
    closeModal("media-modal");
    await loadMediaImages();
  });

  document.getElementById("open-photo-picker-btn")?.addEventListener("click", () => {
    state.pendingPhotoMarkerCoords = null;
    state.selectedPickerPhoto = null;
    const confirmBtn = document.getElementById("confirm-photo-selection-btn");
    if (confirmBtn) confirmBtn.disabled = true;
    const linkBox = document.getElementById("photo-blog-link-box");
    if (linkBox) linkBox.hidden = true;
    openModal("photo-picker-modal");
    if (state.images.length === 0) {
      loadMediaImages();
    } else {
      renderPhotoPickerGrid();
    }
  });

  document.getElementById("photo-search-input")?.addEventListener("input", renderPhotoPickerGrid);
  document.getElementById("refresh-photos-btn")?.addEventListener("click", loadMediaImages);

  document.getElementById("confirm-photo-selection-btn")?.addEventListener("click", () => {
    if (!state.selectedPickerPhoto) return;
    const blogUrl = (document.getElementById("photo-blog-url-input")?.value || "https://jessemail.de/travel").trim();
    const blogTitle = (document.getElementById("photo-blog-title-input")?.value || "").trim();

    const photoObj = {
      name: state.selectedPickerPhoto.name,
      path: state.selectedPickerPhoto.path,
      url: state.selectedPickerPhoto.publicUrl || state.selectedPickerPhoto.rawUrl,
      blogUrl,
      blogTitle
    };

    closeModal("photo-picker-modal");

    if (state.pendingPhotoMarkerCoords) {
      const [lon, lat] = state.pendingPhotoMarkerCoords;
      state.pendingPhotoMarkerCoords = null;
      openNewFeatureForm({ type: "Point", coordinates: [lon, lat] }, "photo", [photoObj]);
    } else {
      if (!Array.isArray(state.draftFeaturePhotos)) {
        state.draftFeaturePhotos = [];
      }
      state.draftFeaturePhotos.push(photoObj);
      renderFeatureFormPhotos();
    }
  });

  document.getElementById("push-github-btn")?.addEventListener("click", pushChangesToGitHub);
}

async function init() {
  loadSavedConfigs();
  initMap();
  bindEvents();

  if (mode === "edit") {
    renderColorSwatches();
    await loadInitialGeoJson();
    openNetflixProfilePicker();
  } else {
    await loadInitialGeoJson();
  }
}

init();
