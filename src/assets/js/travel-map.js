import {
  GitHubGeoJsonClient,
  GitHubMediaClient,
  GitHubSyncError,
  findTravelBlogLinksForImage,
  parseGpxToFeatures,
  createEmptyCollection,
  normalizeCollection
} from './github-sync.js';

const DEFAULT_GH_CONFIG = {
  owner: 'dumpeldown',
  repo: 'jessemail',
  branch: 'main',
  path: 'src/assets/data/visited.geojson',
  token: '',
  mediaOwner: 'dumpeldown',
  mediaRepo: 'jessemail',
  mediaBranch: 'main',
  mediaFolder: 'src/assets/img/uploads',
  mediaPublicBaseUrl: 'https://jessemail.de/assets/img/uploads',
  mediaToken: '',
  persist: true
};

const PROFILE_COLOR_SWATCHES = [
  { name: 'Orange', hex: '#f97316' },
  { name: 'Blau', hex: '#0284c7' },
  { name: 'Grün', hex: '#16a34a' },
  { name: 'Rot', hex: '#dc2626' },
  { name: 'Violett', hex: '#7c3aed' },
  { name: 'Pink', hex: '#db2777' },
  { name: 'Türkis', hex: '#0d9488' },
  { name: 'Gelb', hex: '#ca8a04' },
  { name: 'Indigo', hex: '#4f46e5' },
  { name: 'Grau', hex: '#64748b' }
];

const ANONYMOUS_PROFILE = {
  id: 'anonym',
  name: 'Anonym',
  color: '#64748b'
};

const STORAGE_KEY_SESSION = 'jessemail_travel_gh_session_v1';
const STORAGE_KEY_LOCAL = 'jessemail_travel_gh_local_v1';
const STORAGE_KEY_ACTIVE_PROFILE = 'jessemail_travel_active_profile_v1';
const SESSION_TTL_MS = 90 * 24 * 60 * 60 * 1000;

function slugifyId(value) {
  return String(value || '')
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '') || 'profil';
}

function isValidHexColor(value) {
  return /^#[0-9a-fA-F]{6}$/.test(String(value || '').trim());
}
import { GitHubMediaClient, GitHubSyncClient, normalizeCollection, parseGpxToFeatures, slugifyProfileId } from "./github-sync.js";

function normalizeHexColor(value, fallback = '#0284c7') {
  const trimmed = String(value || '').trim();
  if (isValidHexColor(trimmed)) return trimmed.toLowerCase();
  return fallback;
}

function loadStoredConfig() {
  try {
    const rawLocal = localStorage.getItem(STORAGE_KEY_LOCAL);
    if (rawLocal) {
      const parsed = JSON.parse(rawLocal);
      if (parsed && parsed.expiresAt && Date.now() < parsed.expiresAt && parsed.config) {
        return { ...DEFAULT_GH_CONFIG, ...parsed.config, persist: true };
      }
      localStorage.removeItem(STORAGE_KEY_LOCAL);
    }
  } catch {
    // Storage nicht verfügbar
  }

  try {
    const rawSession = sessionStorage.getItem(STORAGE_KEY_SESSION);
    if (rawSession) {
      const parsed = JSON.parse(rawSession);
      if (parsed && typeof parsed === 'object') {
        return { ...DEFAULT_GH_CONFIG, ...parsed, persist: false };
      }
    }
  } catch {
    // Storage nicht verfügbar
  }

  return { ...DEFAULT_GH_CONFIG };
}

function saveStoredConfig(cfg) {
  const payload = {
    owner: cfg.owner,
    repo: cfg.repo,
    branch: cfg.branch,
    path: cfg.path,
    token: cfg.token,
    mediaOwner: cfg.mediaOwner,
    mediaRepo: cfg.mediaRepo,
    mediaBranch: cfg.mediaBranch,
    mediaFolder: cfg.mediaFolder,
    mediaPublicBaseUrl: cfg.mediaPublicBaseUrl,
    mediaToken: cfg.mediaToken
  };

  try {
    if (cfg.persist) {
      localStorage.setItem(
        STORAGE_KEY_LOCAL,
        JSON.stringify({
          config: payload,
          expiresAt: Date.now() + SESSION_TTL_MS
        })
      );
      sessionStorage.removeItem(STORAGE_KEY_SESSION);
    } else {
      sessionStorage.setItem(STORAGE_KEY_SESSION, JSON.stringify(payload));
      localStorage.removeItem(STORAGE_KEY_LOCAL);
    }
  } catch {
    // Storage nicht verfügbar
  }
}

function clearStoredConfig() {
  try {
    localStorage.removeItem(STORAGE_KEY_LOCAL);
    sessionStorage.removeItem(STORAGE_KEY_SESSION);
  } catch {
    // Storage nicht verfügbar
  }
}

function loadSavedActiveProfileId() {
  try {
    return localStorage.getItem(STORAGE_KEY_ACTIVE_PROFILE) || '';
  } catch {
    return '';
  }
}

function saveActiveProfileId(profileId) {
  try {
    if (profileId) {
      localStorage.setItem(STORAGE_KEY_ACTIVE_PROFILE, profileId);
    } else {
      localStorage.removeItem(STORAGE_KEY_ACTIVE_PROFILE);
    }
  } catch {
    // Storage nicht verfügbar
  }
}

function createFeatureId() {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return `feat-${crypto.randomUUID().slice(0, 8)}`;
  }
  return `feat-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
}

function resolveFeatureProfileName(props = {}) {
  const rawName = String(props.profileName || props.profile || props.author || '').trim();
  if (rawName) return rawName;
  const rawId = String(props.profileId || '').trim().toLowerCase();
  if (!rawId || rawId === 'anonym' || rawId === 'anonymous') {
    return ANONYMOUS_PROFILE.name;
  }
  return rawId.charAt(0).toUpperCase() + rawId.slice(1);
}

function resolveFeatureProfileId(props = {}) {
  const name = resolveFeatureProfileName(props);
  if (name.toLowerCase() === 'anonym') return ANONYMOUS_PROFILE.id;
  const rawId = String(props.profileId || '').trim();
  return rawId ? slugifyId(rawId) : slugifyId(name);
}

function resolveFeatureColor(props = {}, profilesMap = new Map()) {
  const profileId = resolveFeatureProfileId(props);
  const profileName = resolveFeatureProfileName(props);
  const directColor = props.profileColor || props.color;
  if (isValidHexColor(directColor)) {
    return normalizeHexColor(directColor);
  }
  if (profilesMap.has(profileId)) {
    return profilesMap.get(profileId).color;
  }
  const byName = [...profilesMap.values()].find(
    (p) => p.name.toLowerCase() === profileName.toLowerCase()
  );
  if (byName) return byName.color;
  if (profileId === ANONYMOUS_PROFILE.id) return ANONYMOUS_PROFILE.color;
  return '#0284c7';
}

function ensureFeatureProperties(feature, defaultProfile = null, profilesMap = new Map()) {
  if (!feature.properties || typeof feature.properties !== 'object') {
    feature.properties = {};
  }
  const props = feature.properties;
  if (!props.id) props.id = createFeatureId();
  if (!props.category) {
    props.category = feature.geometry?.type === 'LineString' ? 'street' : 'place';
  }
  if (!props.name) {
    props.name = props.category === 'street' ? 'Unbenannter Straßenzug' : 'Unbenannter Ort';
  }
  if (typeof props.visitedAt !== 'string') props.visitedAt = '';
  if (typeof props.notes !== 'string') props.notes = '';
  if (!Array.isArray(props.photos)) props.photos = [];

  const hasExplicitProfile = Boolean(
    String(props.profileName || props.profile || props.author || props.profileId || '').trim()
  );

  if (!hasExplicitProfile && defaultProfile) {
    props.profileId = defaultProfile.id;
    props.profileName = defaultProfile.name;
    props.profileColor = normalizeHexColor(defaultProfile.color);
    props.profile = defaultProfile.name;
    props.color = props.profileColor;
  } else {
    const resolvedName = resolveFeatureProfileName(props);
    const resolvedId = resolveFeatureProfileId(props);
    const resolvedColor = resolveFeatureColor(props, profilesMap);
    props.profileId = resolvedId;
    props.profileName = resolvedName;
    props.profileColor = resolvedColor;
    props.profile = resolvedName;
    props.color = resolvedColor;
  }

  return feature;
}

function buildProfilesRegistry(collection) {
  const map = new Map();
  map.set(ANONYMOUS_PROFILE.id, { ...ANONYMOUS_PROFILE });

  const rawProfiles = collection?.profiles;
  if (Array.isArray(rawProfiles)) {
    for (const item of rawProfiles) {
      if (!item) continue;
      const name = String(item.name || item.profileName || item.id || '').trim();
      if (!name) continue;
      const id = name.toLowerCase() === 'anonym' ? ANONYMOUS_PROFILE.id : slugifyId(item.id || name);
      const existing = map.get(id);
      const color = normalizeHexColor(
        item.color || item.profileColor,
        existing ? existing.color : '#0284c7'
      );
      map.set(id, { id, name: id === ANONYMOUS_PROFILE.id ? 'Anonym' : name, color });
    }
  } else if (rawProfiles && typeof rawProfiles === 'object') {
    for (const [key, val] of Object.entries(rawProfiles)) {
      const name = String(val?.name || key || '').trim();
      if (!name) continue;
      const id = name.toLowerCase() === 'anonym' ? ANONYMOUS_PROFILE.id : slugifyId(val?.id || name);
      const existing = map.get(id);
      const color = normalizeHexColor(
        typeof val === 'string' ? val : val?.color || val?.profileColor,
        existing ? existing.color : '#0284c7'
      );
      map.set(id, { id, name: id === ANONYMOUS_PROFILE.id ? 'Anonym' : name, color });
    }
  }

  for (const feature of collection?.features || []) {
    const props = feature?.properties || {};
    const name = resolveFeatureProfileName(props);
    const id = resolveFeatureProfileId(props);
    const color = resolveFeatureColor(props, map);
    if (!map.has(id)) {
      map.set(id, { id, name, color });
    } else if (isValidHexColor(props.profileColor || props.color)) {
      map.set(id, { ...map.get(id), color: normalizeHexColor(props.profileColor || props.color) });
    }
  }

  return map;
}

function createBaseMap(containerId) {
  const map = L.map(containerId, {
    center: [50.0826, 8.2400],
    zoom: 6,
    tap: true
  });

  L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
    maxZoom: 19,
    attribution: '&copy; <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener noreferrer">OpenStreetMap</a>'
  }).addTo(map);

  return map;
}

function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function buildPopupNode(feature, profilesMap = new Map(), onOpenLightbox = null) {
  const props = feature.properties || {};
  const wrapper = document.createElement('div');
  wrapper.className = 'tmap-popup';

  const title = document.createElement('strong');
  title.className = 'tmap-popup-title';
  title.textContent = props.name || 'Unbenannter Eintrag';
  wrapper.appendChild(title);

  const metaParts = [];
  const profileName = resolveFeatureProfileName(props);
  const profileColor = resolveFeatureColor(props, profilesMap);
  metaParts.push(`Profil: ${profileName}`);
  metaParts.push(props.category === 'street' ? 'Straßenzug / Route' : 'Ort');
  if (props.visitedAt) metaParts.push(props.visitedAt);

  const meta = document.createElement('div');
  meta.className = 'tmap-popup-meta';

  const swatch = document.createElement('span');
  swatch.className = 'tmap-inline-swatch';
  swatch.style.backgroundColor = profileColor;
  meta.appendChild(swatch);

  const metaText = document.createElement('span');
  metaText.textContent = metaParts.join(' · ');
  meta.appendChild(metaText);
  wrapper.appendChild(meta);

  if (props.notes) {
    const notes = document.createElement('p');
    notes.className = 'tmap-popup-notes';
    notes.textContent = props.notes;
    wrapper.appendChild(notes);
  }

  const photos = Array.isArray(props.photos) ? props.photos.filter((p) => p && p.url) : [];
  if (photos.length > 0) {
    const gallery = document.createElement('div');
    gallery.className = 'tmap-popup-gallery';

    photos.forEach((photo, idx) => {
      const card = document.createElement('div');
      card.className = 'tmap-popup-photo-card';

      const imgBtn = document.createElement('button');
      imgBtn.type = 'button';
      imgBtn.className = 'tmap-popup-img-btn';
      imgBtn.title = 'Bild vergrößern';

      const img = document.createElement('img');
      img.src = photo.url;
      img.alt = photo.caption || photo.name || props.name || 'Foto';
      img.loading = 'lazy';
      img.decoding = 'async';

      imgBtn.appendChild(img);
      imgBtn.addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();
        if (typeof onOpenLightbox === 'function') {
          onOpenLightbox(photos, idx, props.name || '');
        } else {
          window.open(photo.url, '_blank', 'noopener,noreferrer');
        }
      });

      card.appendChild(imgBtn);

      if (photo.blogUrl) {
        const blogLink = document.createElement('a');
        blogLink.href = photo.blogUrl;
        blogLink.target = '_blank';
        blogLink.rel = 'noopener noreferrer';
        blogLink.className = 'tmap-popup-blog-link';
        blogLink.textContent = photo.blogTitle
          ? `Blog: ${photo.blogTitle}`
          : 'Zugehörigen Travelblog-Eintrag anzeigen';
        card.appendChild(blogLink);
      }

      gallery.appendChild(card);
    });

    wrapper.appendChild(gallery);
  }

  return wrapper;
}

function createPhotoMarkerIcon(photos, color, isSelected = false) {
  const firstPhoto = photos[0];
  const count = photos.length;
  const badgeHtml = count > 1 ? `<span class="tmap-photo-pin-badge">${count}×</span>` : '';
  const selectedClass = isSelected ? ' is-selected' : '';

  return L.divIcon({
    className: 'tmap-photo-div-icon',
    html: `<div class="tmap-photo-pin${selectedClass}" style="border-color:${escapeHtml(color)}"><img src="${escapeHtml(firstPhoto.url)}" alt="${escapeHtml(firstPhoto.name || 'Foto')}" loading="lazy" decoding="async" />${badgeHtml}</div>`,
    iconSize: [44, 44],
    iconAnchor: [22, 22],
    popupAnchor: [0, -22]
  });
}

/* ============================================================================
   ÖFFENTLICHE KARTE (/travel/map/)
   ============================================================================ */
function initPublicMap(root) {
  const statusEl = root.querySelector('[data-tmap-status]');
  const categoryFilterEl = root.querySelector('[data-filter-category]');
  const profileFilterEl = root.querySelector('[data-filter-profile]');
  const photosOnlyEl = root.querySelector('[data-filter-photos]');
  const countEl = root.querySelector('[data-feature-count]');
  const listEl = root.querySelector('[data-feature-list]');

  const lightboxEl = document.querySelector('[data-tmap-lightbox]');
  const lightboxImg = lightboxEl?.querySelector('[data-lightbox-img]');
  const lightboxCaption = lightboxEl?.querySelector('[data-lightbox-caption]');
  const lightboxBlogLink = lightboxEl?.querySelector('[data-lightbox-blog-link]');
  const lightboxCounter = lightboxEl?.querySelector('[data-lightbox-counter]');
  const lightboxPrev = lightboxEl?.querySelector('[data-lightbox-prev]');
  const lightboxNext = lightboxEl?.querySelector('[data-lightbox-next]');
  const lightboxClose = lightboxEl?.querySelector('[data-lightbox-close]');

  let lightboxState = { photos: [], index: 0, placeName: '' };

  function renderLightbox() {
    if (!lightboxEl || !lightboxState.photos.length) return;
    const item = lightboxState.photos[lightboxState.index] || lightboxState.photos[0];
    if (lightboxImg) {
      lightboxImg.src = item.url;
      lightboxImg.alt = item.caption || item.name || lightboxState.placeName || 'Foto';
    }
    if (lightboxCaption) {
      const parts = [];
      if (lightboxState.placeName) parts.push(lightboxState.placeName);
      if (item.blogTitle) parts.push(item.blogTitle);
      else if (item.name) parts.push(item.name);
      lightboxCaption.textContent = parts.join(' · ');
    }
    if (lightboxCounter) {
      lightboxCounter.textContent = `${lightboxState.index + 1} / ${lightboxState.photos.length}`;
    }
    if (lightboxBlogLink) {
      const targetUrl = item.blogUrl || '/travel/';
      lightboxBlogLink.href = targetUrl;
      lightboxBlogLink.textContent = item.blogUrl
        ? 'Zugehörigen Travelblog-Eintrag anzeigen →'
        : 'Zum Travel-Blog →';
    }
    if (lightboxPrev) lightboxPrev.disabled = lightboxState.photos.length <= 1;
    if (lightboxNext) lightboxNext.disabled = lightboxState.photos.length <= 1;
  }

  function openLightbox(photos, index = 0, placeName = '') {
    if (!lightboxEl || !Array.isArray(photos) || !photos.length) return;
    lightboxState = {
      photos,
      index: Math.max(0, Math.min(index, photos.length - 1)),
      placeName
    };
    renderLightbox();
    lightboxEl.hidden = false;
  }

  function closeLightbox() {
    if (!lightboxEl) return;
    lightboxEl.hidden = true;
  }

  lightboxClose?.addEventListener('click', closeLightbox);
  lightboxEl?.addEventListener('click', (e) => {
    if (e.target === lightboxEl) closeLightbox();
  });
  lightboxPrev?.addEventListener('click', () => {
    if (!lightboxState.photos.length) return;
    lightboxState.index = (lightboxState.index - 1 + lightboxState.photos.length) % lightboxState.photos.length;
    renderLightbox();
  });
  lightboxNext?.addEventListener('click', () => {
    if (!lightboxState.photos.length) return;
    lightboxState.index = (lightboxState.index + 1) % lightboxState.photos.length;
    renderLightbox();
  });
  document.addEventListener('keydown', (e) => {
    if (!lightboxEl || lightboxEl.hidden) return;
    if (e.key === 'Escape') closeLightbox();
    if (e.key === 'ArrowLeft') lightboxPrev?.click();
    if (e.key === 'ArrowRight') lightboxNext?.click();
  });

  const map = createBaseMap('travel-map');
  const layerGroup = L.layerGroup().addTo(map);

  let collection = createEmptyCollection();
  let profilesMap = new Map([[ANONYMOUS_PROFILE.id, { ...ANONYMOUS_PROFILE }]]);

  function populateProfileFilter() {
    if (!profileFilterEl) return;
    const currentValue = profileFilterEl.value || 'all';
    profileFilterEl.innerHTML = '';

    const allOpt = document.createElement('option');
    allOpt.value = 'all';
    allOpt.textContent = 'Alle Profile';
    profileFilterEl.appendChild(allOpt);

    const profiles = [...profilesMap.values()].sort((a, b) => {
      if (a.id === ANONYMOUS_PROFILE.id) return 1;
      if (b.id === ANONYMOUS_PROFILE.id) return -1;
      return a.name.localeCompare(b.name, 'de');
    });

    for (const p of profiles) {
      const opt = document.createElement('option');
      opt.value = p.id;
      opt.textContent = p.name;
      profileFilterEl.appendChild(opt);
    }

    if ([...profileFilterEl.options].some((o) => o.value === currentValue)) {
      profileFilterEl.value = currentValue;
    } else {
      profileFilterEl.value = 'all';
    }
  }

  function getFilteredFeatures() {
    const cat = categoryFilterEl ? categoryFilterEl.value : 'all';
    const prof = profileFilterEl ? profileFilterEl.value : 'all';
    const photosOnly = Boolean(photosOnlyEl?.checked);

    return (collection.features || []).filter((f) => {
      const props = f.properties || {};
      const featureCat = props.category || (f.geometry?.type === 'LineString' ? 'street' : 'place');
      if (cat !== 'all' && featureCat !== cat) return false;

      if (prof !== 'all') {
        const featureProfId = resolveFeatureProfileId(props);
        if (featureProfId !== prof) return false;
      }

      if (photosOnly) {
        const hasPhotos = Array.isArray(props.photos) && props.photos.some((p) => p && p.url);
        if (!hasPhotos) return false;
      }

      return true;
    });
  }

  function render() {
    layerGroup.clearLayers();
    if (listEl) listEl.innerHTML = '';

    const features = getFilteredFeatures();
    if (countEl) countEl.textContent = String(features.length);

    const bounds = [];

    features.forEach((feature) => {
      const geom = feature.geometry;
      if (!geom) return;
      const props = feature.properties || {};
      const color = resolveFeatureColor(props, profilesMap);
      const photos = Array.isArray(props.photos) ? props.photos.filter((p) => p && p.url) : [];

      let layer = null;
      if (geom.type === 'Point' && Array.isArray(geom.coordinates) && geom.coordinates.length >= 2) {
        const latLng = [geom.coordinates[1], geom.coordinates[0]];
        bounds.push(latLng);

        if (photos.length > 0) {
          layer = L.marker(latLng, {
            icon: createPhotoMarkerIcon(photos, color, false)
          });
        } else {
          layer = L.circleMarker(latLng, {
            radius: 8,
            fillColor: color,
            color: '#ffffff',
            weight: 2,
            opacity: 1,
            fillOpacity: 0.9
          });
        }
      } else if (geom.type === 'LineString' && Array.isArray(geom.coordinates) && geom.coordinates.length >= 2) {
        const latLngs = geom.coordinates.map((c) => [c[1], c[0]]);
        latLngs.forEach((ll) => bounds.push(ll));
        layer = L.polyline(latLngs, {
          color,
          weight: 4,
          opacity: 0.88
        });
      }

      if (layer) {
        layer.bindPopup(() => buildPopupNode(feature, profilesMap, openLightbox), { maxWidth: 320 });
        layer.addTo(layerGroup);
      }

      if (listEl) {
        const li = document.createElement('li');
        li.className = 'tmap-list-item';

        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'tmap-list-btn';

        const dot = document.createElement('span');
        dot.className = 'tmap-list-dot';
        dot.style.backgroundColor = color;

        const textWrap = document.createElement('span');
        textWrap.className = 'tmap-list-text';

        const nameSpan = document.createElement('strong');
        nameSpan.textContent = props.name || 'Unbenannter Eintrag';

        const subSpan = document.createElement('small');
        const profileName = resolveFeatureProfileName(props);
        const catLabel = props.category === 'street' ? 'Straßenzug' : 'Ort';
        const photoLabel = photos.length > 0 ? ` · 📷 ${photos.length}` : '';
        subSpan.textContent = `${profileName} · ${catLabel}${props.visitedAt ? ` · ${props.visitedAt}` : ''}${photoLabel}`;

        textWrap.appendChild(nameSpan);
        textWrap.appendChild(subSpan);

        btn.appendChild(dot);
        btn.appendChild(textWrap);

        btn.addEventListener('click', () => {
          if (geom.type === 'Point' && Array.isArray(geom.coordinates)) {
            map.setView([geom.coordinates[1], geom.coordinates[0]], Math.max(map.getZoom(), 14));
          } else if (layer && typeof layer.getBounds === 'function') {
            map.fitBounds(layer.getBounds(), { padding: [32, 32] });
          }
          if (layer && typeof layer.openPopup === 'function') {
            layer.openPopup();
          }
        });

        li.appendChild(btn);
        listEl.appendChild(li);
      }
    });

    if (bounds.length > 0) {
      map.fitBounds(bounds, { padding: [36, 36], maxZoom: 14 });
    }
  }

  categoryFilterEl?.addEventListener('change', render);
  profileFilterEl?.addEventListener('change', render);
  photosOnlyEl?.addEventListener('change', render);

  async function loadPublicData() {
    const cfg = loadStoredConfig();
    const candidates = [
      `/${cfg.path.replace(/^src\//, '')}`,
      '/assets/data/visited.geojson'
    ];

    for (const url of [...new Set(candidates)]) {
      try {
        const res = await fetch(url, { cache: 'no-store' });
        if (!res.ok) continue;
        const json = await res.json();
        collection = normalizeCollection(json);
        profilesMap = buildProfilesRegistry(collection);
        for (const f of collection.features) {
          ensureFeatureProperties(f, null, profilesMap);
        }
        populateProfileFilter();
        render();
        if (statusEl) {
          statusEl.textContent = `${collection.features.length} Einträge geladen (${profilesMap.size} Profile).`;
        }
        return;
      } catch {
        // Nächsten Kandidaten testen
      }
    }

    if (statusEl) {
      statusEl.textContent = 'Noch keine GeoJSON-Daten vorhanden oder Datei konnte nicht geladen werden.';
    }
    populateProfileFilter();
    render();
  }

  loadPublicData();
}

/* ============================================================================
   ADMIN-EDITOR (/travel/map/edit/)
   ============================================================================ */
function initAdminMap(root) {
  const statusEl = root.querySelector('[data-tmap-status]');
  const ghBadgeEl = root.querySelector('[data-gh-badge]');
  const activeProfileLabelEl = root.querySelector('[data-active-profile-label]');
  const openProfilePickerBtn = root.querySelector('[data-open-profile-picker]');
  const ownOnlyToggle = root.querySelector('[data-own-only-toggle]');
  const deleteBtn = root.querySelector('[data-delete-selected]');
  const gpxInput = root.querySelector('[data-gpx-input]');
  const pushBtn = root.querySelector('[data-gh-push]');
  const exportBtn = root.querySelector('[data-export-geojson]');

  const editorTitleEl = root.querySelector('[data-editor-title]');
  const editorEmptyEl = root.querySelector('[data-editor-empty]');
  const featureFormEl = root.querySelector('[data-feature-form]');
  const featureProfileSelect = root.querySelector('[data-feature-profile-select]');
  const featureProfileColorInput = root.querySelector('[data-feature-profile-color]');
  const linkedPhotosListEl = root.querySelector('[data-linked-photos-list]');
  const openPhotoPickerBtn = root.querySelector('[data-open-photo-picker]');
  const cancelEditBtn = root.querySelector('[data-cancel-edit]');

  const adminCountEl = root.querySelector('[data-admin-count]');
  const adminFilterEl = root.querySelector('[data-admin-filter]');
  const adminListEl = root.querySelector('[data-admin-list]');

  // Profile Picker Modal
  const profileModalEl = document.querySelector('[data-profile-modal]');
  const closeProfileModalBtn = profileModalEl?.querySelector('[data-close-profile-modal]');
  const profilePickerGridEl = profileModalEl?.querySelector('[data-profile-picker-grid]');
  const createProfileFormEl = profileModalEl?.querySelector('[data-create-profile-form]');
  const colorSwatchesEl = profileModalEl?.querySelector('[data-color-swatches]');
  const newProfileColorInput = profileModalEl?.querySelector('[data-new-profile-color]');

  // GitHub Modal
  const ghModalEl = document.querySelector('[data-gh-modal]');
  const closeGhModalBtn = ghModalEl?.querySelector('[data-close-gh-modal]');
  const openGhModalBtn = root.querySelector('[data-open-gh-modal]');
  const ghFormEl = ghModalEl?.querySelector('[data-gh-form]');
  const ghClearBtn = ghModalEl?.querySelector('[data-gh-clear]');

  // Upload Confirm Modal
  const uploadConfirmModalEl = document.querySelector('[data-upload-confirm-modal]');
  const closeUploadConfirmBtn = uploadConfirmModalEl?.querySelector('[data-close-upload-confirm]');
  const uploadConfirmSummaryEl = uploadConfirmModalEl?.querySelector('[data-upload-confirm-summary]');
  const confirmUploadBtn = uploadConfirmModalEl?.querySelector('[data-confirm-upload-btn]');
  const cancelUploadBtn = uploadConfirmModalEl?.querySelector('[data-cancel-upload-btn]');

  // Photo Picker Modal
  const photoPickerModalEl = document.querySelector('[data-photo-picker-modal]');
  const closePhotoPickerBtn = photoPickerModalEl?.querySelector('[data-close-photo-picker]');
  const photoSearchEl = photoPickerModalEl?.querySelector('[data-photo-search]');
  const refreshPhotosBtn = photoPickerModalEl?.querySelector('[data-refresh-photos]');
  const photoPickerStatusEl = photoPickerModalEl?.querySelector('[data-photo-picker-status]');
  const photoGridEl = photoPickerModalEl?.querySelector('[data-photo-grid]');
  const applySelectedPhotosBtn = photoPickerModalEl?.querySelector('[data-apply-selected-photos]');
  const cancelPhotoPickerBtn = photoPickerModalEl?.querySelector('[data-cancel-photo-picker]');

  let ghConfig = loadStoredConfig();
  let ghClient = new GitHubGeoJsonClient(ghConfig);
  let collection = createEmptyCollection();
  let profilesMap = new Map([[ANONYMOUS_PROFILE.id, { ...ANONYMOUS_PROFILE }]]);
  let activeProfile = { ...ANONYMOUS_PROFILE };
  let selectedFeatureId = null;
  let draftPhotos = [];
  let mode = 'select';
  let pendingPhotoMarkerLatLng = null;
  let pendingUploadResolver = null;

  let availableImages = [];
  let selectedPickerPaths = new Set();
  let photoPickerContext = 'feature'; // 'feature' | 'new-marker'

  const map = createBaseMap('travel-map');
  const layerGroup = L.layerGroup().addTo(map);
  const featureLayerMap = new Map();

  let tempPolylinePoints = [];
  let tempPolylineLayer = null;

  function setStatus(msg, isError = false) {
    if (!statusEl) return;
    statusEl.textContent = msg;
    statusEl.classList.toggle('is-error', Boolean(isError));
  }

  function updateGhBadge() {
    if (!ghBadgeEl) return;
    if (ghConfig.token) {
      ghBadgeEl.textContent = `GitHub: ${ghConfig.owner}/${ghConfig.repo} (${ghConfig.branch})`;
    } else {
      ghBadgeEl.textContent = 'GitHub: Token fehlt';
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

  function syncProfilesFromCollection() {
    profilesMap = buildProfilesRegistry(collection);
    for (const f of collection.features) {
      ensureFeatureProperties(f, null, profilesMap);
    }

    const savedId = loadSavedActiveProfileId();
    if (savedId && profilesMap.has(savedId)) {
      activeProfile = { ...profilesMap.get(savedId) };
    } else if (profilesMap.has(activeProfile.id)) {
      activeProfile = { ...profilesMap.get(activeProfile.id) };
    } else {
      activeProfile = { ...ANONYMOUS_PROFILE };
    if (this.activeProfileSelect) {
      const currentActive = this.activeProfileSelect.value || this.activeProfile || profileNames[0] || "Jurek";
      this.activeProfileSelect.textContent = "";
      profileNames.forEach((name) => {
        const opt = createElement("option", null, name);
        opt.value = name;
        this.activeProfileSelect.appendChild(opt);
      });
      this.activeProfile = profileNames.includes(currentActive)
        ? currentActive
        : (profileNames.includes("Jurek") ? "Jurek" : (profileNames[0] || "Jurek"));
      this.activeProfileSelect.value = this.activeProfile;
    }

    if (activeProfileLabelEl) {
      activeProfileLabelEl.textContent = activeProfile.name;
    }
    populateFeatureProfileSelect();
  }

  function populateFeatureProfileSelect() {
    if (!featureProfileSelect) return;
    const profiles = [...profilesMap.values()];
    featureProfileSelect.innerHTML = '';
    for (const p of profiles) {
      const opt = document.createElement('option');
      opt.value = p.id;
      opt.textContent = p.name;
      featureProfileSelect.appendChild(opt);
    }
  }

  function selectProfile(profileId) {
    if (!profilesMap.has(profileId)) return;
    activeProfile = { ...profilesMap.get(profileId) };
    saveActiveProfileId(activeProfile.id);
    if (activeProfileLabelEl) {
      activeProfileLabelEl.textContent = activeProfile.name;
    }
    if (selectedFeatureId) {
      const sel = collection.features.find((f) => f.properties?.id === selectedFeatureId);
      if (sel && resolveFeatureProfileId(sel.properties) !== activeProfile.id && ownOnlyToggle?.checked) {
        selectedFeatureId = null;
        hideEditorForm();
      }
    }
    render();
    closeProfileModal();
    setStatus(`Aktives Profil: ${activeProfile.name}`);
  }

  function renderColorSwatches() {
    if (!colorSwatchesEl) return;
    colorSwatchesEl.innerHTML = '';
    const currentHex = normalizeHexColor(newProfileColorInput?.value, '#f97316');

    for (const sw of PROFILE_COLOR_SWATCHES) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'tmap-swatch-btn';
      btn.style.backgroundColor = sw.hex;
      btn.title = sw.name;
      btn.setAttribute('aria-label', sw.name);
      if (sw.hex.toLowerCase() === currentHex) {
        btn.classList.add('is-active');
      }
      btn.addEventListener('click', () => {
        if (newProfileColorInput) newProfileColorInput.value = sw.hex;
        renderColorSwatches();
      });
      colorSwatchesEl.appendChild(btn);
    }
  }

  function renderProfilePickerGrid() {
    if (!profilePickerGridEl) return;
    profilePickerGridEl.innerHTML = '';
    return this.collection.features.filter((feat) => {
      const profile = this.resolveFeatureProfileName(feat);
      return profile === this.selectedFilterProfile;
    });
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

    const profiles = [...profilesMap.values()].sort((a, b) => {
      if (a.id === ANONYMOUS_PROFILE.id) return 1;
      if (b.id === ANONYMOUS_PROFILE.id) return -1;
      return a.name.localeCompare(b.name, 'de');
    });

    for (const p of profiles) {
      const featureCount = (collection.features || []).filter(
        (f) => resolveFeatureProfileId(f.properties) === p.id
      ).length;

      const tile = document.createElement('button');
      tile.type = 'button';
      tile.className = 'tmap-profile-tile';
      if (p.id === activeProfile.id) tile.classList.add('is-active');
      tile.style.setProperty('--profile-color', p.color);

      const avatar = document.createElement('span');
      avatar.className = 'tmap-profile-avatar';
      avatar.style.backgroundColor = p.color;
      avatar.textContent = p.name.slice(0, 2).toUpperCase();

      const nameEl = document.createElement('strong');
      nameEl.className = 'tmap-profile-name';
      nameEl.textContent = p.name;

      const countEl = document.createElement('small');
      countEl.className = 'tmap-profile-meta';
      countEl.textContent = `${featureCount} ${featureCount === 1 ? 'Eintrag' : 'Einträge'}`;

      tile.appendChild(avatar);
      tile.appendChild(nameEl);
      tile.appendChild(countEl);

      tile.addEventListener('click', () => selectProfile(p.id));
      profilePickerGridEl.appendChild(tile);
    }
  }

  function openProfileModal() {
    if (!profileModalEl) return;
    renderColorSwatches();
    renderProfilePickerGrid();
    profileModalEl.hidden = false;
  }

  function closeProfileModal() {
    if (!profileModalEl) return;
    profileModalEl.hidden = true;
  }

  openProfilePickerBtn?.addEventListener('click', openProfileModal);
  closeProfileModalBtn?.addEventListener('click', closeProfileModal);
  profileModalEl?.addEventListener('click', (e) => {
    if (e.target === profileModalEl) closeProfileModal();
  });
  newProfileColorInput?.addEventListener('input', renderColorSwatches);

  createProfileFormEl?.addEventListener('submit', (e) => {
    e.preventDefault();
    const fd = new FormData(createProfileFormEl);
    const rawName = String(fd.get('newProfileName') || '').trim();
    if (!rawName) return;

    const id = rawName.toLowerCase() === 'anonym' ? ANONYMOUS_PROFILE.id : slugifyId(rawName);
    const color = normalizeHexColor(fd.get('newProfileColor'), '#f97316');

    const newProfile = {
      id,
      name: id === ANONYMOUS_PROFILE.id ? 'Anonym' : rawName,
      color
    };

    profilesMap.set(newProfile.id, newProfile);
    if (!Array.isArray(collection.profiles)) collection.profiles = [];
    const idx = collection.profiles.findIndex((p) => slugifyId(p.id || p.name) === newProfile.id);
    if (idx >= 0) {
      collection.profiles[idx] = newProfile;
    } else {
      collection.profiles.push(newProfile);
    }

    populateFeatureProfileSelect();
    createProfileFormEl.reset();
    if (newProfileColorInput) newProfileColorInput.value = '#f97316';
    selectProfile(newProfile.id);
  });
    visible.forEach((feat) => {
      const color = this.getFeatureColor(feat);
      const props = feat.properties || {};
      const photos = this.getFeaturePhotos(feat);

      if (feat.geometry.type === "Point") {
        const [lon, lat] = feat.geometry.coordinates;
        if (!Number.isFinite(lat) || !Number.isFinite(lon)) return;
        const marker = photos.length > 0
          ? window.L.marker([lat, lon], {
              icon: this.createPhotoMarkerIcon(photos, props.title || props.name || "Ort", color)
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
        if (this.isEditMode) {
          marker.on("click", () => this.selectFeature(feat.id));
        }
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
        if (this.isEditMode) {
          line.on("click", () => this.selectFeature(feat.id));
        }
        line.addTo(this.featureLayerGroup);
        latLngs.forEach((pt) => bounds.push(pt));
      }
    });

  /* ==========================================================================
     UPLOAD-BESTÄTIGUNGSMASKER (MODAL)
     ========================================================================== */
  function buildUploadSummaryNode(col) {
    const features = Array.isArray(col?.features) ? col.features : [];
    let placesCount = 0;
    let streetsCount = 0;
    let photosCount = 0;
    const byProfile = new Map();

    for (const f of features) {
      const props = f.properties || {};
      const cat = props.category || (f.geometry?.type === 'LineString' ? 'street' : 'place');
      if (cat === 'street') streetsCount += 1;
      else placesCount += 1;

      const fPhotos = Array.isArray(props.photos) ? props.photos.filter((p) => p && p.url).length : 0;
      photosCount += fPhotos;

      const pName = resolveFeatureProfileName(props);
      byProfile.set(pName, (byProfile.get(pName) || 0) + 1);
    }

    const wrap = document.createElement('div');

    const grid = document.createElement('div');
    grid.className = 'tmap-summary-grid';

    const stats = [
      { label: 'Einträge gesamt', value: String(features.length) },
      { label: 'Orte (Marker)', value: String(placesCount) },
      { label: 'Straßenzüge / Routen', value: String(streetsCount) },
      { label: 'Verknüpfte Fotos', value: String(photosCount) }
    ];

    for (const st of stats) {
      const box = document.createElement('div');
      box.className = 'tmap-summary-card';
      const valEl = document.createElement('strong');
      valEl.textContent = st.value;
      const lblEl = document.createElement('span');
      lblEl.textContent = st.label;
      box.appendChild(valEl);
      box.appendChild(lblEl);
      grid.appendChild(box);
    }
    wrap.appendChild(grid);

    const targetInfo = document.createElement('p');
    targetInfo.className = 'tmap-help';
    targetInfo.textContent = `Ziel: ${ghConfig.owner}/${ghConfig.repo} (${ghConfig.branch}) → ${ghConfig.path}`;
    wrap.appendChild(targetInfo);

    if (byProfile.size > 0) {
      const profLine = document.createElement('p');
      profLine.className = 'tmap-help';
      const parts = [...byProfile.entries()].map(([name, count]) => `${name}: ${count}`);
      profLine.textContent = `Nach Profil: ${parts.join(' · ')}`;
      wrap.appendChild(profLine);
  buildPopupNode(feat, color) {
    const props = feat.properties || {};
    const photos = this.getFeaturePhotos(feat);
    const locationName = props.title || props.name || "Eintrag";
    const profileName = this.resolveFeatureProfileName(feat);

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
      `Profil: ${profileName} · Typ: ${props.category === "street" ? "Straßenzug" : "Ort"}`
    );
    meta.style.color = color;
    wrap.appendChild(title);
    wrap.appendChild(createElement("br"));
    wrap.appendChild(meta);

    const displayDate = props.date || props.visitedAt || "";
    if (displayDate) {
      wrap.appendChild(createElement("div", null, `Datum: ${displayDate}`));
    }

    return wrap;
  }

  function requestUploadConfirmation(col) {
    if (!uploadConfirmModalEl || !confirmUploadBtn || !cancelUploadBtn) {
      return Promise.resolve(true);
    }
    if (pendingUploadResolver) {
      pendingUploadResolver(false);
      pendingUploadResolver = null;
    }

    if (uploadConfirmSummaryEl) {
      uploadConfirmSummaryEl.innerHTML = '';
      uploadConfirmSummaryEl.appendChild(buildUploadSummaryNode(col));
    }

    uploadConfirmModalEl.hidden = false;

    return new Promise((resolve) => {
      pendingUploadResolver = (confirmed) => {
        uploadConfirmModalEl.hidden = true;
        resolve(confirmed);
      };
    });
  }

  function settleUploadConfirmation(confirmed) {
    if (pendingUploadResolver) {
      const fn = pendingUploadResolver;
      pendingUploadResolver = null;
      fn(confirmed);
    } else if (uploadConfirmModalEl) {
      uploadConfirmModalEl.hidden = true;
    }
  }

  confirmUploadBtn?.addEventListener('click', () => settleUploadConfirmation(true));
  cancelUploadBtn?.addEventListener('click', () => settleUploadConfirmation(false));
  closeUploadConfirmBtn?.addEventListener('click', () => settleUploadConfirmation(false));
  uploadConfirmModalEl?.addEventListener('click', (e) => {
    if (e.target === uploadConfirmModalEl) settleUploadConfirmation(false);
  });

  /* ==========================================================================
     MODI & KARTE
     ========================================================================== */
  function setMode(newMode) {
    mode = newMode;
    pendingPhotoMarkerLatLng = null;

    if (tempPolylineLayer) {
      map.removeLayer(tempPolylineLayer);
      tempPolylineLayer = null;
    }
    tempPolylinePoints = [];

    root.querySelectorAll('[data-mode]').forEach((btn) => {
      btn.classList.toggle('is-active', btn.dataset.mode === mode);
    });

    if (mode === 'marker') {
      setStatus(`Modus „Ort setzen“ (${activeProfile.name}): Klicke auf die Karte.`);
    } else if (mode === 'polyline') {
      setStatus(`Modus „Straßenzug zeichnen“ (${activeProfile.name}): Klicke Punkte auf der Karte, Doppelklick beendet.`);
    } else if (mode === 'photo-marker') {
      setStatus(`Modus „Foto-Marker setzen“ (${activeProfile.name}): Klicke auf die Karte, um ein Foto zu platzieren.`);
    } else {
      setStatus(`Modus „Auswählen“ (${activeProfile.name}).`);
    }
  }

  root.querySelectorAll('[data-mode]').forEach((btn) => {
    btn.addEventListener('click', () => setMode(btn.dataset.mode));
  });

  function hideEditorForm() {
    if (featureFormEl) {
      featureFormEl.hidden = true;
      featureFormEl.reset();
    }
    draftPhotos = [];
    renderLinkedPhotos();
    if (editorEmptyEl) editorEmptyEl.hidden = false;
    if (editorTitleEl) editorTitleEl.textContent = 'Eintrag bearbeiten';
  }

  function renderLinkedPhotos() {
    if (!linkedPhotosListEl) return;
    linkedPhotosListEl.innerHTML = '';

    if (!draftPhotos.length) {
      const empty = document.createElement('p');
      empty.className = 'tmap-help';
      empty.textContent = 'Keine Fotos verknüpft.';
      linkedPhotosListEl.appendChild(empty);
      return;
    }

    draftPhotos.forEach((photo, idx) => {
      const row = document.createElement('div');
      row.className = 'tmap-linked-photo-item';

      const thumb = document.createElement('img');
      thumb.src = photo.url;
      thumb.alt = photo.name || 'Foto';
      thumb.className = 'tmap-linked-thumb';
      thumb.loading = 'lazy';

      const info = document.createElement('div');
      info.className = 'tmap-linked-photo-info';

      const nameEl = document.createElement('strong');
      nameEl.textContent = photo.name || photo.path || 'Foto';
      info.appendChild(nameEl);

      const blogInput = document.createElement('input');
      blogInput.type = 'url';
      blogInput.className = 'tmap-input-sm';
      blogInput.placeholder = 'https://jessemail.de/travel/…';
      blogInput.value = photo.blogUrl || '';
      blogInput.title = 'Zugehöriger Travelblog-Link';
      blogInput.addEventListener('input', () => {
        draftPhotos[idx].blogUrl = blogInput.value.trim();
      });
      info.appendChild(blogInput);

      const removeBtn = document.createElement('button');
      removeBtn.type = 'button';
      removeBtn.className = 'tmap-btn tmap-btn--small tmap-btn--danger';
      removeBtn.textContent = '×';
      removeBtn.title = 'Foto entfernen';
      removeBtn.addEventListener('click', () => {
        draftPhotos.splice(idx, 1);
        renderLinkedPhotos();
      });

      row.appendChild(thumb);
      row.appendChild(info);
      row.appendChild(removeBtn);
      linkedPhotosListEl.appendChild(row);
    });
  }

  function openEditorForFeature(feature) {
    if (!feature || !featureFormEl) return;
    selectedFeatureId = feature.properties.id;
    if (deleteBtn) deleteBtn.disabled = false;
  selectFeature(featureId) {
    if (!this.isEditMode) return;
    this.cancelDrawMode();
    this.selectedFeatureId = featureId;
    const feat = this.collection.features.find((f) => f.id === featureId);
    if (this.deleteSelectedBtn) this.deleteSelectedBtn.disabled = !feat;
    if (!feat) return;

    const props = feat.properties || {};
    const resolvedProfile = this.resolveFeatureProfileName(feat);
    if (this.collection.profiles[resolvedProfile]) {
      this.activeProfile = resolvedProfile;
      if (this.activeProfileSelect) {
        this.activeProfileSelect.value = resolvedProfile;
      }
    }

    this.titleInput.value = props.title || props.name || "";
    this.categorySelect.value = props.category || (feat.geometry.type === "LineString" ? "street" : "place");
    this.dateInput.value = props.date || props.visitedAt || new Date().toISOString().slice(0, 10);
    this.notesInput.value = props.notes || "";

    this.draftPhotos = Array.isArray(props.photos) ? props.photos.map((p) => ({ ...p })) : [];
    this.renderDraftPhotosList();
    this.photoInput.value = this.draftPhotos.length > 0 ? "" : (props.photo || "");
    this.openDrawer("Eintrag bearbeiten");
  }

    const props = ensureFeatureProperties(feature, activeProfile, profilesMap).properties;
    draftPhotos = Array.isArray(props.photos) ? props.photos.map((p) => ({ ...p })) : [];

    if (editorEmptyEl) editorEmptyEl.hidden = true;
    if (editorTitleEl) editorTitleEl.textContent = `Bearbeiten: ${props.name}`;
    featureFormEl.hidden = false;

    populateFeatureProfileSelect();
    featureFormEl.elements.name.value = props.name || '';
    featureFormEl.elements.category.value = props.category || 'place';
    featureProfileSelect.value = props.profileId || activeProfile.id;
    featureProfileColorInput.value = normalizeHexColor(props.profileColor, activeProfile.color);
    featureFormEl.elements.visitedAt.value = props.visitedAt || '';
    featureFormEl.elements.notes.value = props.notes || '';
    this.drawMode = mode;
    this.drawModeButtons.forEach((btn) => {
      btn.classList.toggle("is-active", btn.getAttribute("data-draw-mode") === mode);
    });
    if (this.categorySelect) {
      this.categorySelect.value = mode === "street" ? "street" : "place";
    }
    if (this.drawBannerEl) this.drawBannerEl.hidden = false;
    if (mode === "place") {
      if (this.drawHintEl) this.drawHintEl.textContent = "Klicke auf die Karte, um den Ort (Point) zu setzen.";
      if (this.finishStreetBtn) this.finishStreetBtn.hidden = true;
    } else {
      if (this.drawHintEl) {
        this.drawHintEl.textContent = "Punkte auf der Karte klicken · Doppelklick oder „Abschließen“.";
      }
      if (this.finishStreetBtn) this.finishStreetBtn.hidden = false;
    }
  }

    renderLinkedPhotos();
    render();
  }

  featureProfileSelect?.addEventListener('change', () => {
    const pid = featureProfileSelect.value;
    if (profilesMap.has(pid) && featureProfileColorInput) {
      featureProfileColorInput.value = profilesMap.get(pid).color;
    }
  });

  featureFormEl?.addEventListener('submit', (e) => {
    e.preventDefault();
    const feature = collection.features.find((f) => f.properties?.id === selectedFeatureId);
    if (!feature) return;

    const pid = featureProfileSelect.value || activeProfile.id;
    const profObj = profilesMap.get(pid) || activeProfile;
    const color = normalizeHexColor(featureProfileColorInput.value, profObj.color);

    feature.properties.name = featureFormEl.elements.name.value.trim() || 'Unbenannter Eintrag';
    feature.properties.category = featureFormEl.elements.category.value || 'place';
    feature.properties.profileId = profObj.id;
    feature.properties.profileName = profObj.name;
    feature.properties.profileColor = color;
    feature.properties.profile = profObj.name;
    feature.properties.color = color;
    feature.properties.visitedAt = featureFormEl.elements.visitedAt.value || '';
    feature.properties.notes = featureFormEl.elements.notes.value.trim();
    feature.properties.photos = draftPhotos.map((p) => ({ ...p }));

    profilesMap.set(profObj.id, { ...profObj, color });
    setStatus(`Änderungen an „${feature.properties.name}“ übernommen.`);
    render();
  });

  cancelEditBtn?.addEventListener('click', () => {
    selectedFeatureId = null;
    if (deleteBtn) deleteBtn.disabled = true;
    hideEditorForm();
    render();
  });

  deleteBtn?.addEventListener('click', () => {
    if (!selectedFeatureId) return;
    const idx = collection.features.findIndex((f) => f.properties?.id === selectedFeatureId);
    if (idx >= 0) {
      const removed = collection.features[idx];
      collection.features.splice(idx, 1);
      selectedFeatureId = null;
      deleteBtn.disabled = true;
      hideEditorForm();
      render();
      setStatus(`Eintrag „${removed.properties?.name || 'Eintrag'}“ entfernt.`);
    }
  });

  function createPointFeature(latLng, photos = []) {
    const feature = {
      type: 'Feature',
      geometry: {
        type: 'Point',
        coordinates: [
          Number(latLng.lng.toFixed(6)),
          Number(latLng.lat.toFixed(6))
        ]
      },
      properties: {
        id: createFeatureId(),
        name: photos.length > 0 ? (photos[0].name || 'Foto-Ort') : 'Neuer Ort',
        category: 'place',
        profileId: activeProfile.id,
        profileName: activeProfile.name,
        profileColor: activeProfile.color,
        profile: activeProfile.name,
        color: activeProfile.color,
        visitedAt: new Date().toISOString().slice(0, 10),
        notes: '',
        photos
      }
    };
    collection.features.push(feature);
    openEditorForFeature(feature);
  }

  function createLineFeature(latLngs) {
    if (!Array.isArray(latLngs) || latLngs.length < 2) return;
    const feature = {
      type: 'Feature',
      geometry: {
        type: 'LineString',
        coordinates: latLngs.map((ll) => [
          Number(ll.lng.toFixed(6)),
          Number(ll.lat.toFixed(6))
        ])
      },
      properties: {
        id: createFeatureId(),
        name: 'Neuer Straßenzug',
        category: 'street',
        profileId: activeProfile.id,
        profileName: activeProfile.name,
        profileColor: activeProfile.color,
        profile: activeProfile.name,
        color: activeProfile.color,
        visitedAt: new Date().toISOString().slice(0, 10),
        notes: '',
        photos: []
      }
    };
    collection.features.push(feature);
    openEditorForFeature(feature);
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

  map.on('click', (e) => {
    if (mode === 'marker') {
      createPointFeature(e.latlng, []);
      setMode('select');
    } else if (mode === 'photo-marker') {
      pendingPhotoMarkerLatLng = e.latlng;
      openPhotoPicker('new-marker');
    } else if (mode === 'polyline') {
      tempPolylinePoints.push(e.latlng);
      if (!tempPolylineLayer) {
        tempPolylineLayer = L.polyline(tempPolylinePoints, {
          color: activeProfile.color,
          weight: 4,
          dashArray: '6 4'
        }).addTo(map);
      } else {
        tempPolylineLayer.setLatLngs(tempPolylinePoints);
      }
    }
  });
    const id = slugifyProfileId(name) || `profile-${Date.now()}`;
    this.collection.profiles[name] = { id, color };
    this.activeProfile = name;
    if (this.newProfileNameInput) this.newProfileNameInput.value = "";
    this.syncProfileControls();
    if (this.activeProfileSelect) this.activeProfileSelect.value = name;
    if (this.profileModal) this.profileModal.hidden = true;
    this.renderMap();
    this.showToast(`Profil „${name}“ hinzugefügt.`);
  }

  map.on('dblclick', (e) => {
    if (mode === 'polyline' && tempPolylinePoints.length >= 2) {
      L.DomEvent.stopPropagation(e);
      const pts = [...tempPolylinePoints];
      createLineFeature(pts);
      setMode('select');
    }
  });

  function getAdminVisibleFeatures() {
    const query = (adminFilterEl?.value || '').trim().toLowerCase();
    const ownOnly = Boolean(ownOnlyToggle?.checked);

    return (collection.features || []).filter((f) => {
      const props = f.properties || {};
      if (ownOnly && resolveFeatureProfileId(props) !== activeProfile.id) {
        return false;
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
        this.showToast("Ein Straßenzug benötigt mindestens 2 Punkte auf der Karte.");
        return;
      }
      if (query) {
        const hay = `${props.name || ''} ${props.notes || ''} ${props.profileName || ''}`.toLowerCase();
        if (!hay.includes(query)) return false;
      }
      return true;
    });
  }

  function render() {
    layerGroup.clearLayers();
    featureLayerMap.clear();
    if (adminListEl) adminListEl.innerHTML = '';

    const visibleFeatures = getAdminVisibleFeatures();
    if (adminCountEl) adminCountEl.textContent = String(visibleFeatures.length);

    visibleFeatures.forEach((feature) => {
      const geom = feature.geometry;
      if (!geom) return;
      const props = ensureFeatureProperties(feature, null, profilesMap).properties;
      const isSelected = props.id === selectedFeatureId;
      const color = resolveFeatureColor(props, profilesMap);
      const photos = Array.isArray(props.photos) ? props.photos.filter((p) => p && p.url) : [];

      let layer = null;
      if (geom.type === 'Point' && Array.isArray(geom.coordinates) && geom.coordinates.length >= 2) {
        const latLng = [geom.coordinates[1], geom.coordinates[0]];
        if (photos.length > 0) {
          layer = L.marker(latLng, {
            icon: createPhotoMarkerIcon(photos, color, isSelected),
            draggable: isSelected && mode === 'select'
          });
          if (layer.dragging) {
            layer.on('dragend', () => {
              const ll = layer.getLatLng();
              feature.geometry.coordinates = [
                Number(ll.lng.toFixed(6)),
                Number(ll.lat.toFixed(6))
              ];
            });
          }
        } else {
          layer = L.circleMarker(latLng, {
            radius: isSelected ? 10 : 8,
            fillColor: color,
            color: isSelected ? '#0f172a' : '#ffffff',
            weight: isSelected ? 3 : 2,
            opacity: 1,
            fillOpacity: 0.92
          });
        }
      } else if (geom.type === 'LineString' && Array.isArray(geom.coordinates) && geom.coordinates.length >= 2) {
        const latLngs = geom.coordinates.map((c) => [c[1], c[0]]);
        layer = L.polyline(latLngs, {
          color,
          weight: isSelected ? 6 : 4,
          opacity: isSelected ? 1 : 0.85
        });
      }

      if (layer) {
        layer.on('click', (e) => {
          if (mode === 'select') {
            L.DomEvent.stopPropagation(e);
            openEditorForFeature(feature);
          }
        });
        layer.bindPopup(() => buildPopupNode(feature, profilesMap), { maxWidth: 300 });
        layer.addTo(layerGroup);
        featureLayerMap.set(props.id, layer);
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
      if (this.entryDrawer) this.entryDrawer.hidden = true;
      this.showToast("Eintrag übernommen (noch nicht gepusht).");
    } else if (this.selectedFeatureId) {
      const existing = this.collection.features.find((f) => f.id === this.selectedFeatureId);
      if (!existing) return;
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

      if (adminListEl) {
        const li = document.createElement('li');
        li.className = 'tmap-list-item';

        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'tmap-list-btn';
        if (isSelected) btn.classList.add('is-active');

        const dot = document.createElement('span');
        dot.className = 'tmap-list-dot';
        dot.style.backgroundColor = color;

        const textWrap = document.createElement('span');
        textWrap.className = 'tmap-list-text';

        const nameEl = document.createElement('strong');
        nameEl.textContent = props.name || 'Unbenannter Eintrag';

        const metaEl = document.createElement('small');
        const catLabel = props.category === 'street' ? 'Straßenzug' : 'Ort';
        const pLabel = resolveFeatureProfileName(props);
        metaEl.textContent = `${pLabel} · ${catLabel}${props.visitedAt ? ` · ${props.visitedAt}` : ''}`;

        textWrap.appendChild(nameEl);
        textWrap.appendChild(metaEl);

        btn.appendChild(dot);
        btn.appendChild(textWrap);

        btn.addEventListener('click', () => {
          openEditorForFeature(feature);
          if (geom.type === 'Point' && Array.isArray(geom.coordinates)) {
            map.setView([geom.coordinates[1], geom.coordinates[0]], Math.max(map.getZoom(), 14));
          } else if (layer && typeof layer.getBounds === 'function') {
            map.fitBounds(layer.getBounds(), { padding: [32, 32] });
          }
        });

        li.appendChild(btn);
        adminListEl.appendChild(li);
      }
    });
    this.syncProfileControls();
    this.renderMap();
  }

  deleteSelectedFeature() {
    if (!this.selectedFeatureId) return;
    this.collection.features = this.collection.features.filter((f) => f.id !== this.selectedFeatureId);
    this.selectedFeatureId = null;
    if (this.deleteSelectedBtn) this.deleteSelectedBtn.disabled = true;
    this.clearFeatureForm();
    if (this.entryDrawer) this.entryDrawer.hidden = true;
    this.syncProfileControls();
    this.renderMap();
    this.showToast("Eintrag gelöscht (noch nicht gepusht).");
  }

  ownOnlyToggle?.addEventListener('change', render);
  adminFilterEl?.addEventListener('input', render);

  /* ==========================================================================
     GPX IMPORT
     ========================================================================== */
  gpxInput?.addEventListener('change', async (e) => {
    const files = [...(e.target.files || [])];
    if (!files.length) return;

    let added = 0;
    for (const file of files) {
      try {
        const xmlText = await file.text();
        const imported = parseGpxToFeatures(xmlText, file.name);
        for (const feat of imported) {
          ensureFeatureProperties(feat, activeProfile, profilesMap);
          collection.features.push(feat);
          added += 1;
        }
      } catch (err) {
        setStatus(`GPX-Fehler bei ${file.name}: ${err.message}`, true);
      }
    }

    e.target.value = '';
    if (added > 0) {
      render();
      setStatus(`${added} GPX-Einträge für Profil „${activeProfile.name}“ importiert.`);
    if (addedCount > 0) {
      this.syncProfileControls();
      this.renderMap();
      this.showToast(`${addedCount} GPX-Einträge importiert (Profil: ${profile}).`);
    }
  });

  /* ==========================================================================
     FOTO-PICKER & BLOG-LINK-RESOLVER
     ========================================================================== */
  function createMediaClient() {
    return new GitHubMediaClient({
      owner: ghConfig.mediaOwner || ghConfig.owner,
      repo: ghConfig.mediaRepo || ghConfig.repo,
      branch: ghConfig.mediaBranch || 'main',
      folderPath: ghConfig.mediaFolder || 'src/assets/img/uploads',
      publicBaseUrl: ghConfig.mediaPublicBaseUrl || '',
      token: ghConfig.mediaToken || ghConfig.token || ''
    });
  }

  function renderPhotoGrid() {
    if (!photoGridEl) return;
    photoGridEl.innerHTML = '';

    const query = (photoSearchEl?.value || '').trim().toLowerCase();
    const filtered = availableImages.filter((img) => {
      if (!query) return true;
      return img.name.toLowerCase().includes(query) || img.path.toLowerCase().includes(query);
    });

    if (!filtered.length) {
      const msg = document.createElement('p');
      msg.className = 'tmap-help';
      msg.textContent = 'Keine passenden Bilder gefunden.';
      photoGridEl.appendChild(msg);
      return;
    }

    for (const imgItem of filtered) {
      const card = document.createElement('button');
      card.type = 'button';
      card.className = 'tmap-photo-card';
      if (selectedPickerPaths.has(imgItem.path)) {
        card.classList.add('is-selected');
      }

      const img = document.createElement('img');
      img.src = imgItem.publicUrl || imgItem.rawUrl;
      img.alt = imgItem.name;
      img.loading = 'lazy';
      img.decoding = 'async';
      img.addEventListener('error', () => {
        if (imgItem.rawUrl && img.src !== imgItem.rawUrl) {
          img.src = imgItem.rawUrl;
        }
      });

      const label = document.createElement('span');
      label.className = 'tmap-photo-card-label';
      label.textContent = imgItem.name;

      card.appendChild(img);
      card.appendChild(label);

      card.addEventListener('click', () => {
        if (selectedPickerPaths.has(imgItem.path)) {
          selectedPickerPaths.delete(imgItem.path);
          card.classList.remove('is-selected');
        } else {
          selectedPickerPaths.add(imgItem.path);
          card.classList.add('is-selected');
        }
      });

      photoGridEl.appendChild(card);
    }
  }

  async function loadMediaImages(forceRefresh = false) {
    if (!photoPickerStatusEl) return;
    if (availableImages.length > 0 && !forceRefresh) {
      renderPhotoGrid();
      return;
    }

    photoPickerStatusEl.textContent = 'Lade Bilder aus Repository…';
    try {
      const client = createMediaClient();
      availableImages = await client.listImages();
      photoPickerStatusEl.textContent = `${availableImages.length} Bilder geladen. Wähle ein oder mehrere Fotos aus:`;
      renderPhotoGrid();
    } catch (err) {
      photoPickerStatusEl.textContent = `Fehler beim Laden der Bilder: ${err.message}`;
    }
  }

  function openPhotoPicker(context = 'feature') {
    if (!photoPickerModalEl) return;
    photoPickerContext = context;
    selectedPickerPaths = new Set();
    if (photoSearchEl) photoSearchEl.value = '';
    photoPickerModalEl.hidden = false;
    loadMediaImages(false);
  }

  function closePhotoPicker() {
    if (!photoPickerModalEl) return;
    photoPickerModalEl.hidden = true;
    pendingPhotoMarkerLatLng = null;
  }

  openPhotoPickerBtn?.addEventListener('click', () => openPhotoPicker('feature'));
  closePhotoPickerBtn?.addEventListener('click', closePhotoPicker);
  cancelPhotoPickerBtn?.addEventListener('click', closePhotoPicker);
  refreshPhotosBtn?.addEventListener('click', () => loadMediaImages(true));
  photoSearchEl?.addEventListener('input', renderPhotoGrid);
  photoPickerModalEl?.addEventListener('click', (e) => {
    if (e.target === photoPickerModalEl) closePhotoPicker();
  });

  applySelectedPhotosBtn?.addEventListener('click', async () => {
    const chosen = availableImages.filter((item) => selectedPickerPaths.has(item.path));
    if (!chosen.length) {
      closePhotoPicker();
      return;
    }

    if (photoPickerStatusEl) {
      photoPickerStatusEl.textContent = 'Suche passende Travelblog-Einträge…';
    }

    const client = createMediaClient();
    const mappedPhotos = [];

    for (const item of chosen) {
      let blogUrl = '';
      let blogTitle = '';
      try {
        const links = await findTravelBlogLinksForImage(client, item.name);
        if (Array.isArray(links) && links.length > 0) {
          blogUrl = links[0].url || links[0].postUrl || '';
          blogTitle = links[0].label || links[0].postTitle || '';
        }
      } catch {
        // Fallback ohne Blog-Link
      }

      mappedPhotos.push({
        name: item.name,
        path: item.path,
        url: item.publicUrl || item.rawUrl,
        blogUrl,
        blogTitle
      });
    }

    if (photoPickerContext === 'new-marker' && pendingPhotoMarkerLatLng) {
      const latLng = pendingPhotoMarkerLatLng;
      closePhotoPicker();
      createPointFeature(latLng, mappedPhotos);
      setMode('select');
      setStatus(`Foto-Marker mit ${mappedPhotos.length} Foto(s) erstellt.`);
    } else {
      draftPhotos = [...draftPhotos, ...mappedPhotos];
      renderLinkedPhotos();
      closePhotoPicker();
      setStatus(`${mappedPhotos.length} Foto(s) verknüpft.`);
    }
  });

  /* ==========================================================================
     GITHUB VERBINDUNG, BESTÄTIGUNGSMASKER & UPLOAD
     ========================================================================== */
  function fillGhForm() {
    if (!ghFormEl) return;
    ghFormEl.elements.owner.value = ghConfig.owner || '';
    ghFormEl.elements.repo.value = ghConfig.repo || '';
    ghFormEl.elements.branch.value = ghConfig.branch || 'main';
    ghFormEl.elements.path.value = ghConfig.path || 'src/assets/data/visited.geojson';
    ghFormEl.elements.token.value = '';
    ghFormEl.elements.mediaOwner.value = ghConfig.mediaOwner || 'dumpeldown';
    ghFormEl.elements.mediaRepo.value = ghConfig.mediaRepo || 'jessemail';
    ghFormEl.elements.mediaBranch.value = ghConfig.mediaBranch || 'main';
    ghFormEl.elements.mediaFolder.value = ghConfig.mediaFolder || 'src/assets/img/uploads';
    ghFormEl.elements.mediaPublicBaseUrl.value = ghConfig.mediaPublicBaseUrl || '';
    ghFormEl.elements.mediaToken.value = '';
    ghFormEl.elements.persist.checked = Boolean(ghConfig.persist);
  }

  function openGhModal() {
    if (!ghModalEl) return;
    fillGhForm();
    ghModalEl.hidden = false;
  }

  function closeGhModal() {
    if (!ghModalEl) return;
    ghModalEl.hidden = true;
  }

  openGhModalBtn?.addEventListener('click', openGhModal);
  closeGhModalBtn?.addEventListener('click', closeGhModal);
  ghModalEl?.addEventListener('click', (e) => {
    if (e.target === ghModalEl) closeGhModal();
  });

  ghClearBtn?.addEventListener('click', () => {
    ghConfig = { ...DEFAULT_GH_CONFIG, token: '', mediaToken: '' };
    clearStoredConfig();
    ghClient = new GitHubGeoJsonClient(ghConfig);
    updateGhBadge();
    fillGhForm();
    setStatus('Gespeicherte Zugangsdaten gelöscht.');
  });

  async function loadFromGitHub() {
    if (!ghConfig.token) {
      updateGhBadge();
      return;
    }
    ghClient = new GitHubGeoJsonClient(ghConfig);
    setStatus('Lade GeoJSON von GitHub…');
    try {
      const loaded = await ghClient.loadCollection();
      collection = normalizeCollection(loaded);
      syncProfilesFromCollection();
      render();
      updateGhBadge();
      setStatus(`Geladen (${collection.features.length} Einträge). Aktives Profil: ${activeProfile.name}`);
    } catch (err) {
      updateGhBadge();
      setStatus(`GitHub-Ladefehler: ${err.message}`, true);
    }
  }

  ghFormEl?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const fd = new FormData(ghFormEl);
    const enteredToken = String(fd.get('token') || '').trim();
    const enteredMediaToken = String(fd.get('mediaToken') || '').trim();

    ghConfig = {
      owner: String(fd.get('owner') || '').trim(),
      repo: String(fd.get('repo') || '').trim(),
      branch: String(fd.get('branch') || 'main').trim(),
      path: String(fd.get('path') || 'src/assets/data/visited.geojson').trim(),
      token: enteredToken || ghConfig.token || '',
      mediaOwner: String(fd.get('mediaOwner') || '').trim(),
      mediaRepo: String(fd.get('mediaRepo') || '').trim(),
      mediaBranch: String(fd.get('mediaBranch') || 'main').trim(),
      mediaFolder: String(fd.get('mediaFolder') || 'src/assets/img/uploads').trim(),
      mediaPublicBaseUrl: String(fd.get('mediaPublicBaseUrl') || '').trim(),
      mediaToken: enteredMediaToken || ghConfig.mediaToken || '',
      persist: Boolean(fd.get('persist'))
    };

    saveStoredConfig(ghConfig);
    closeGhModal();
    await loadFromGitHub();
  });

  pushBtn?.addEventListener('click', async () => {
    if (!ghConfig.token) {
      openGhModal();
      setStatus('Bitte zuerst ein GitHub-Token hinterlegen.', true);
      return;
    }

    const confirmed = await requestUploadConfirmation(collection);
    if (!confirmed) {
      setStatus('Hochladen abgebrochen.');
      return;
    }

    ghClient = new GitHubGeoJsonClient(ghConfig);
    if (pushBtn) pushBtn.disabled = true;
    setStatus('Lade Daten zu GitHub hoch…');

    try {
      collection.profiles = [...profilesMap.values()];
      const commitMsg = `chore(travel-map): update visited.geojson (${activeProfile.name})`;
      await ghClient.saveCollection(collection, commitMsg);
      setStatus(`Erfolgreich nach ${ghConfig.owner}/${ghConfig.repo} (${ghConfig.branch}) hochgeladen.`);
    } catch (err) {
      const detail = err instanceof GitHubSyncError ? `${err.message} (${err.code})` : err.message;
      setStatus(`Upload fehlgeschlagen: ${detail}`, true);
    } finally {
      if (pushBtn) pushBtn.disabled = false;
    }
  });

  exportBtn?.addEventListener('click', () => {
    const out = {
      ...collection,
      profiles: [...profilesMap.values()]
    };
    const blob = new Blob([JSON.stringify(out, null, 2)], { type: 'application/geo+json;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'visited.geojson';
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  });

  async function bootstrapAdmin() {
    updateGhBadge();
    setMode('select');

    const candidates = [
      `/${ghConfig.path.replace(/^src\//, '')}`,
      '/assets/data/visited.geojson'
    ];

    for (const url of [...new Set(candidates)]) {
      try {
        const res = await fetch(url, { cache: 'no-store' });
        if (!res.ok) continue;
        const json = await res.json();
        collection = normalizeCollection(json);
        break;
      } catch {
        // Ignorieren
      }
    }

    syncProfilesFromCollection();
    render();

    if (ghConfig.token) {
      await loadFromGitHub();
    } else if (statusEl) {
      statusEl.textContent = `Bereit. Aktives Profil: ${activeProfile.name}. Für Upload mit GitHub verbinden.`;
    }

    if (!loadSavedActiveProfileId()) {
      openProfileModal();
    }
  }

  bootstrapAdmin();
}

document.addEventListener('DOMContentLoaded', () => {
  const adminRoot = document.querySelector('[data-tmap-admin]');
  if (adminRoot) {
    initAdminMap(adminRoot);
    return;
  }

  const publicRoot = document.querySelector('[data-tmap-public]');
  if (publicRoot) {
    initPublicMap(publicRoot);
  }
});
