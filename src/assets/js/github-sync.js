export const DEFAULT_PROFILE_COLORS = [
  "#f97316",
  "#2563eb",
  "#16a34a",
  "#dc2626",
  "#9333ea",
  "#0891b2",
  "#eab308",
  "#ec4899"
];

export const ANONYMOUS_PROFILE = Object.freeze({
  id: "anonymous",
  name: "Anonym",
  color: "#64748b"
});

const DEFAULT_COLOR_POOL = [
  "#f97316",
  "#2563eb",
  "#16a34a",
  "#9333ea",
  "#0891b2",
  "#dc2626",
  "#eab308",
  "#ec4899"
];

export function normalizeHexColor(input, fallback = "#f97316") {
  if (typeof input !== "string") return fallback;
  const trimmed = input.trim();
  if (/^#[0-9a-fA-F]{6}$/.test(trimmed)) {
    return trimmed.toLowerCase();
  }
  if (/^#[0-9a-fA-F]{3}$/.test(trimmed)) {
    const [, r, g, b] = trimmed;
    return `#${r}${r}${g}${g}${b}${b}`.toLowerCase();
  }
  return fallback;
}

export function slugifyProfileId(name, fallback = "profil") {
  const cleaned = String(name || "")
    .trim()
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return cleaned || fallback;
export function slugifyProfileId(value = '') {
  return String(value || '')
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

function normalizePhotoItem(photo) {
  if (!photo || typeof photo !== 'object') return null;
  const url = String(photo.url || photo.rawUrl || '').trim();
  if (!url) return null;
  return {
    path: String(photo.path || ''),
    url,
    rawUrl: String(photo.rawUrl || ''),
    name: String(photo.name || 'Foto'),
    blogUrl: String(photo.blogUrl || ''),
    blogTitle: String(photo.blogTitle || '')
  };
}

function extractProfilesMap(rawProfiles) {
  const byName = new Map();
  const byId = new Map();

  const register = (id, name, color) => {
    const cleanName = String(name || '').trim();
    const cleanId = slugifyProfileId(id || cleanName);
    if (!cleanName && !cleanId) return;
    const displayName = cleanName || cleanId;
    const resolvedId = cleanId || slugifyProfileId(displayName);
    const existing = byName.get(displayName) || (resolvedId ? byId.get(resolvedId) : null);
    const cleanColor = typeof color === 'string' && color.trim()
      ? color.trim()
      : (existing?.color || '#2563eb');
    const entry = {
      id: existing?.id || resolvedId,
      name: displayName,
      color: cleanColor
    };
    byName.set(displayName, entry);
    if (entry.id) {
      byId.set(entry.id, entry);
    }
  };

  if (Array.isArray(rawProfiles)) {
    for (const item of rawProfiles) {
      if (!item || typeof item !== 'object') continue;
      register(item.id, item.name || item.profile || item.label, item.color || item.profileColor);
    }
  } else if (rawProfiles && typeof rawProfiles === 'object') {
    for (const [key, cfg] of Object.entries(rawProfiles)) {
      if (cfg && typeof cfg === 'object') {
        register(cfg.id || key, cfg.name || key, cfg.color || cfg.profileColor);
      } else {
        register(key, key, typeof cfg === 'string' ? cfg : '#2563eb');
      }
    }
  }

  return { byName, byId };
}

/**
 * Normalizes a GeoJSON FeatureCollection into the profile-aware schema used by travel-map.
 * Supports both object-keyed and array-based `profiles` as well as `profile` / `profileName` / `profileId`.
 */
export function normalizeCollection(raw) {
  const source = raw && typeof raw === 'object' ? raw : {};
  const { byName, byId } = extractProfilesMap(source.profiles);

  const rawFeatures = Array.isArray(source.features) ? source.features : [];
  const features = [];

  for (const feat of rawFeatures) {
    if (!feat || feat.type !== 'Feature' || !feat.geometry || !feat.geometry.type) {
      continue;
    }
    const props = feat.properties && typeof feat.properties === 'object' ? feat.properties : {};

    const rawProfileId = typeof props.profileId === 'string' && props.profileId.trim()
      ? props.profileId.trim()
      : '';
    const normalizedProfileId = slugifyProfileId(rawProfileId);
    const rawProfileName = typeof props.profileName === 'string' && props.profileName.trim()
      ? props.profileName.trim()
      : (typeof props.profile === 'string' && props.profile.trim() ? props.profile.trim() : '');

    const matchedProfile =
      (normalizedProfileId && byId.get(normalizedProfileId)) ||
      (rawProfileName && byName.get(rawProfileName)) ||
      (rawProfileName && byId.get(slugifyProfileId(rawProfileName))) ||
      null;

    const profile = matchedProfile?.name || rawProfileName || (rawProfileId ? rawProfileId : 'Anonym');
    const profileId = matchedProfile?.id || normalizedProfileId || slugifyProfileId(profile) || 'anonym';

    const rawColor = typeof props.profileColor === 'string' && props.profileColor.trim()
      ? props.profileColor.trim()
      : (typeof props.color === 'string' && props.color.trim() ? props.color.trim() : '');

    const color = rawColor || matchedProfile?.color || (profile === 'Anonym' ? '#64748b' : '#2563eb');

    if (!byName.has(profile)) {
      byName.set(profile, { id: profileId, name: profile, color });
      if (profileId) {
        byId.set(profileId, byName.get(profile));
      }
    } else if (rawColor && !matchedProfile?.color) {
      byName.get(profile).color = rawColor;
    }

    const category = props.category === 'street' || feat.geometry.type === 'LineString' ? 'street' : 'place';

    const photos = Array.isArray(props.photos)
      ? props.photos.map(normalizePhotoItem).filter(Boolean)
      : [];
    const singlePhoto = String(props.photo || '').trim() || photos[0]?.url || '';

    const normalizedProps = {
      ...props,
      title: String(props.title || props.name || 'Eintrag'),
      category,
      profile,
      profileId,
      profileName: profile,
      color,
      profileColor: color,
      date: String(props.date || props.visitedAt || ''),
      notes: String(props.notes || ''),
      photo: singlePhoto
    };
    if (photos.length > 0) {
      normalizedProps.photos = photos;
    }

    features.push({
      type: 'Feature',
      id: feat.id || props.id || createFeatureId(),
      geometry: feat.geometry,
      properties: normalizedProps
    });
  }

  const profiles = {};
  for (const [name, entry] of byName.entries()) {
    profiles[name] = { id: entry.id, color: entry.color };
  }

  return {
    type: 'FeatureCollection',
    profiles,
    features
  };
}

export function isAnonymousProfile(profileIdOrName) {
  const normalized = String(profileIdOrName || "").trim().toLowerCase();
  return !normalized || normalized === "anonymous" || normalized === "anonym";
}

function decodeBase64ToUtf8(base64) {
  const clean = String(base64 || "").replace(/\s+/g, "");
  const binary = atob(clean);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return new TextDecoder("utf-8").decode(bytes);
}

function encodeUtf8ToBase64(text) {
  const bytes = new TextEncoder().encode(String(text));
  let binary = "";
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const chunk = bytes.subarray(i, i + chunkSize);
    binary += String.fromCharCode(...chunk);
  }
  return btoa(binary);
}

export class GitHubSyncError extends Error {
  constructor(message, status = 500, code = "GITHUB_SYNC_ERROR") {
    super(message);
    this.name = "GitHubSyncError";
    this.status = status;
    this.code = code;
/**
 * Parses GPX 1.0/1.1 XML into RFC 7946 GeoJSON Features (Point & LineString).
 */
export function parseGpxToFeatures(
  gpxXmlText,
  { tolerance = 0.00005, fallbackName = 'GPX Import', profile = 'Jurek', color = '#f97316' } = {}
) {
  const parser = new DOMParser();
  const doc = parser.parseFromString(gpxXmlText, 'application/xml');
  if (doc.querySelector('parsererror')) {
    throw new GitHubSyncError('Ungültige GPX-Datei: XML-Parsing fehlgeschlagen.', 422, 'INVALID_GPX_XML');
  }

  const today = new Date().toISOString().slice(0, 10);
  const metadataDate = extractIsoDate(doc.querySelector('metadata'), today);
  const profileId = slugifyProfileId(profile) || 'anonym';
  const features = [];

  // 1. Tracks (<trk> -> <trkseg> -> <trkpt>)
  doc.querySelectorAll('trk').forEach((trk, trkIdx) => {
    const trkName = trk.querySelector(':scope > name')?.textContent?.trim() || `${fallbackName} #${trkIdx + 1}`;
    const trkDesc = trk.querySelector(':scope > desc')?.textContent?.trim() || '';
    const segments = trk.querySelectorAll('trkseg');

    segments.forEach((seg, segIdx) => {
      const rawCoords = [];
      seg.querySelectorAll('trkpt').forEach((pt) => {
        const coord = parseCoordinateNode(pt);
        if (coord) rawCoords.push(coord);
      });

      const simplified = simplifyLineString(rawCoords, tolerance);
      if (simplified.length >= 2) {
        const firstTime = extractIsoDate(seg.querySelector('trkpt'), metadataDate);
        features.push({
          type: 'Feature',
          id: createFeatureId(),
          geometry: {
            type: 'LineString',
            coordinates: simplified
          },
          properties: {
            title: segments.length > 1 ? `${trkName} (Teil ${segIdx + 1})` : trkName,
            category: 'street',
            profile,
            profileId,
            profileName: profile,
            color,
            profileColor: color,
            date: firstTime,
            notes: trkDesc || `GPX-Track (${rawCoords.length} -> ${simplified.length} Punkte)`,
            photo: ''
          }
        });
      }
    });
  });

  // 2. Routes (<rte> -> <rtept>)
  doc.querySelectorAll('rte').forEach((rte, rteIdx) => {
    const rteName = rte.querySelector(':scope > name')?.textContent?.trim() || `${fallbackName} Route #${rteIdx + 1}`;
    const rteDesc = rte.querySelector(':scope > desc')?.textContent?.trim() || '';
    const rawCoords = [];
    rte.querySelectorAll('rtept').forEach((pt) => {
      const coord = parseCoordinateNode(pt);
      if (coord) rawCoords.push(coord);
    });

    const simplified = simplifyLineString(rawCoords, tolerance);
    if (simplified.length >= 2) {
      features.push({
        type: 'Feature',
        id: createFeatureId(),
        geometry: {
          type: 'LineString',
          coordinates: simplified
        },
        properties: {
          title: rteName,
          category: 'street',
          profile,
          profileId,
          profileName: profile,
          color,
          profileColor: color,
          date: metadataDate,
          notes: rteDesc,
          photo: ''
        }
      });
    }
  });

  // 3. Waypoints (<wpt>)
  doc.querySelectorAll('wpt').forEach((wpt, wptIdx) => {
    const coord = parseCoordinateNode(wpt);
    if (!coord) return;
    const wptName = wpt.querySelector(':scope > name')?.textContent?.trim() || `Wegpunkt #${wptIdx + 1}`;
    const wptDesc = wpt.querySelector(':scope > desc')?.textContent?.trim() || '';
    const wptDate = extractIsoDate(wpt, metadataDate);

    features.push({
      type: 'Feature',
      id: createFeatureId(),
      geometry: {
        type: 'Point',
        coordinates: coord
      },
      properties: {
        title: wptName,
        category: 'place',
        profile,
        profileId,
        profileName: profile,
        color,
        profileColor: color,
        date: wptDate,
        notes: wptDesc,
        photo: ''
      }
    });
  });

  if (features.length === 0) {
    throw new GitHubSyncError('Keine gültigen Tracks, Routen oder Wegpunkte in der GPX-Datei gefunden.', 422, 'EMPTY_GPX');
  }
}

export class GitHubGeoJsonClient {
  constructor({ owner, repo, branch = "main", filePath = "src/data/visited.geojson", token = "" }) {
    this.owner = String(owner || "").trim();
    this.repo = String(repo || "").trim();
    this.branch = String(branch || "main").trim() || "main";
    this.filePath = String(filePath || "src/data/visited.geojson").replace(/^\/+/, "").trim();
    this.token = String(token || "").trim();
    this.baseUrl = "https://api.github.com";
  }

  _headers(requireAuth = false) {
    const headers = {
      Accept: "application/vnd.github+json",
      "X-GitHub-Api-Version": "2022-11-28"
    };
    const activeToken = this.token;
    if (activeToken) {
      headers.Authorization = `Bearer ${activeToken}`;
    } else if (requireAuth) {
      throw new GitHubSyncError("Kein GitHub Personal Access Token angegeben.", 401, "MISSING_TOKEN");
    }
    return headers;
  }

  _contentsUrl() {
    const encodedPath = this.filePath.split("/").filter(Boolean).map(encodeURIComponent).join("/");
    return `${this.baseUrl}/repos/${encodeURIComponent(this.owner)}/${encodeURIComponent(this.repo)}/contents/${encodedPath}?ref=${encodeURIComponent(this.branch)}`;
  }

  async verifyWriteAccess() {
    const headers = this._headers(true);
    const repoUrl = `${this.baseUrl}/repos/${encodeURIComponent(this.owner)}/${encodeURIComponent(this.repo)}`;
    const res = await fetch(repoUrl, { headers, cache: "no-store" });
    if (!res.ok) {
      throw new GitHubSyncError(
        `Repository ${this.owner}/${this.repo} nicht erreichbar (HTTP ${res.status}).`,
        res.status,
        "REPO_ACCESS_ERROR"
      );
    }
    const repoInfo = await res.json();
    const canPush = Boolean(repoInfo?.permissions?.push || repoInfo?.permissions?.admin);
    if (!canPush) {
      throw new GitHubSyncError(
        "Der Token hat keine Schreibrechte (Contents: Read & Write) für dieses Repository.",
        403,
        "INSUFFICIENT_PERMISSIONS"
      );
    }
    return repoInfo;
  }

  async loadGeoJson() {
    const res = await fetch(this._contentsUrl(), { headers: this._headers(false), cache: "no-store" });
    if (res.status === 404) {
      return {
        collection: normalizeCollection({ type: "FeatureCollection", profiles: [], features: [] }),
        sha: null
      };
    }
    if (!res.ok) {
      throw new GitHubSyncError(
        `GeoJSON konnte nicht geladen werden (HTTP ${res.status}).`,
        res.status,
        "GEOJSON_LOAD_ERROR"
      );
    }
    const data = await res.json();
    const decoded = decodeBase64ToUtf8(data.content || "");
    const parsed = decoded.trim() ? JSON.parse(decoded) : { type: "FeatureCollection", features: [] };
    return {
      collection: normalizeCollection(parsed),
      sha: data.sha || null
    };
  }

  async saveGeoJson(collection, sha, commitMessage = "chore(travel): update visited.geojson") {
    const headers = {
      ...this._headers(true),
      "Content-Type": "application/json"
    };
    const normalized = normalizeCollection(collection);
    const payload = {
      message: commitMessage,
      content: encodeUtf8ToBase64(`${JSON.stringify(normalized, null, 2)}\n`),
      branch: this.branch
    };
    if (sha) {
      payload.sha = sha;
    }

    const writeUrl = `${this.baseUrl}/repos/${encodeURIComponent(this.owner)}/${encodeURIComponent(this.repo)}/contents/${this.filePath.split("/").filter(Boolean).map(encodeURIComponent).join("/")}`;
    const res = await fetch(writeUrl, {
      method: "PUT",
      headers,
      body: JSON.stringify(payload)
    });

    if (!res.ok) {
      let detail = "";
      try {
        const errBody = await res.json();
        detail = errBody?.message ? ` (${errBody.message})` : "";
      } catch {
        detail = "";
      }
      throw new GitHubSyncError(
        `Speichern auf GitHub fehlgeschlagen (HTTP ${res.status})${detail}.`,
        res.status,
        "GEOJSON_SAVE_ERROR"
      );
    }

    const result = await res.json();
    return {
      sha: result?.content?.sha || null,
      commitSha: result?.commit?.sha || null
    };
  }
}

export class GitHubMediaClient {
  constructor({
    owner = "dumpeldown",
    repo = "jessemail",
    branch = "main",
    folderPath = "src/assets/img/uploads",
    publicBaseUrl = "https://jessemail.de/assets/img/uploads",
    token = ""
  } = {}) {
    this.owner = String(owner || "dumpeldown").trim();
    this.repo = String(repo || "jessemail").trim();
    this.branch = String(branch || "main").trim() || "main";
    this.folderPath = String(folderPath || "src/assets/img/uploads").replace(/^\/+|\/+$/g, "").trim();
    this.publicBaseUrl = String(publicBaseUrl || "").replace(/\/+$/g, "").trim();
    this.token = String(token || "").trim();
    this.baseUrl = "https://api.github.com";
    this._travelMarkdownCache = null;
  }

  _headers() {
    const headers = {
      Accept: "application/vnd.github+json",
      "X-GitHub-Api-Version": "2022-11-28"
    };
    if (this.token) {
      headers.Authorization = `Bearer ${this.token}`;
    }
    return headers;
  }

  buildPublicUrl(fileName, downloadUrl = "") {
    if (this.publicBaseUrl) {
      return `${this.publicBaseUrl}/${encodeURIComponent(fileName)}`;
    }
    return downloadUrl || `https://raw.githubusercontent.com/${encodeURIComponent(this.owner)}/${encodeURIComponent(this.repo)}/${encodeURIComponent(this.branch)}/${this.folderPath}/${encodeURIComponent(fileName)}`;
  }

  async listImages() {
    const encodedPath = this.folderPath.split("/").filter(Boolean).map(encodeURIComponent).join("/");
    const url = `${this.baseUrl}/repos/${encodeURIComponent(this.owner)}/${encodeURIComponent(this.repo)}/contents/${encodedPath}?ref=${encodeURIComponent(this.branch)}`;
    const response = await fetch(url, { headers: this._headers(), cache: "no-store" });
    if (!response.ok) {
      throw new GitHubSyncError(
        `Foto-Verzeichnis konnte nicht geladen werden (HTTP ${response.status}).`,
        response.status,
        "MEDIA_FETCH_ERROR"
      );
    }
    const items = await response.json();
    if (!Array.isArray(items)) {
      throw new GitHubSyncError("Angegebener Bilderpfad ist kein Verzeichnis.", 422, "NOT_A_DIRECTORY");
    }

    const imageExt = /\.(jpe?g|png|webp|gif|avif)$/i;
    return items
      .filter((item) => item && item.type === "file" && imageExt.test(item.name))
      .map((item) => ({
        name: item.name,
        path: item.path,
        sha: item.sha,
        size: item.size || 0,
        publicUrl: this.buildPublicUrl(item.name, item.download_url || ""),
        rawUrl: item.download_url || this.buildPublicUrl(item.name, "")
      }))
      .sort((a, b) => b.name.localeCompare(a.name));
  }

  async _getTravelMarkdownEntries(travelFolder = "src/travel") {
    if (this._travelMarkdownCache) {
      return this._travelMarkdownCache;
    }

    const cleanFolder = String(travelFolder || "src/travel").replace(/^\/+|\/+$/g, "");
    const encodedFolder = cleanFolder.split("/").filter(Boolean).map(encodeURIComponent).join("/");
    const listUrl = `${this.baseUrl}/repos/${encodeURIComponent(this.owner)}/${encodeURIComponent(this.repo)}/contents/${encodedFolder}?ref=${encodeURIComponent(this.branch)}`;
    const listRes = await fetch(listUrl, { headers: this._headers(), cache: "no-store" });
    if (!listRes.ok) {
      return [];
    }

    const entries = await listRes.json();
    if (!Array.isArray(entries)) return [];

    const mdFiles = entries.filter(
      (item) => item && item.type === "file" && /\.md$/i.test(item.name) && !/^index\.md$/i.test(item.name)
    );

    const loaded = [];
    for (const file of mdFiles) {
      try {
        const fileRes = await fetch(file.url, { headers: this._headers(), cache: "no-store" });
        if (!fileRes.ok) continue;
        const fileData = await fileRes.json();
        const markdown = fileData?.content
          ? decodeBase64ToUtf8(fileData.content)
          : file.download_url
            ? await (await fetch(file.download_url, { cache: "no-store" })).text()
            : "";
        if (markdown) {
          loaded.push({
            name: file.name,
            slug: file.name.replace(/\.md$/i, ""),
            markdown
          });
        }
      } catch {
        // Einzelne Datei überspringen
      }
    }

    this._travelMarkdownCache = loaded;
    return loaded;
  }

  async findBlogLinksForImage(imageFileName, { travelFolder = "src/travel", blogBaseUrl = "https://jessemail.de/travel" } = {}) {
    const cleanName = String(imageFileName || "").trim();
    if (!cleanName) return [];

    const baseId = cleanName.replace(/\.[^.]+$/, "").replace(/-\d+w$/i, "");
    const escapedBaseId = baseId.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const matchRegex = new RegExp(`(^|[^a-zA-Z0-9_-])${escapedBaseId}([^a-zA-Z0-9_-]|$)`, "i");

    const posts = await this._getTravelMarkdownEntries(travelFolder);
    const cleanBaseUrl = String(blogBaseUrl || "https://jessemail.de/travel").replace(/\/+$/g, "");
    const matches = [];

    for (const post of posts) {
      const lines = post.markdown.split(/\r?\n/);
      const hitIdx = lines.findIndex((line) => matchRegex.test(line));
      if (hitIdx === -1) continue;

      let h1Text = "";
      for (let i = hitIdx; i >= 0; i -= 1) {
        const h1Match = lines[i].match(/^#\s+(.+)$/);
        if (h1Match) {
          h1Text = h1Match[1].trim();
          break;
        }
      }

      const anchor = h1Text ? slugifyProfileId(h1Text, "") : "";
      const postUrl = `${cleanBaseUrl}/${encodeURIComponent(post.slug)}/`;
      const finalUrl = anchor ? `${postUrl}#${anchor}` : postUrl;
      const title = h1Text || post.slug;

      matches.push({
        url: finalUrl,
        postUrl,
        title,
        label: h1Text ? `${post.slug} — ${h1Text}` : post.slug
      });
    }

    return matches;
  }
}

export function normalizeProfileList(rawProfiles, features = []) {
  const map = new Map();

  const registerProfile = (idCandidate, nameCandidate, colorCandidate, fallbackIndex = 0) => {
    const rawId = String(idCandidate || "").trim().toLowerCase();
    const rawName = String(nameCandidate || "").trim();

    if (isAnonymousProfile(rawId || rawName)) {
      if (!map.has(ANONYMOUS_PROFILE.id)) {
        map.set(ANONYMOUS_PROFILE.id, {
          id: ANONYMOUS_PROFILE.id,
          name: ANONYMOUS_PROFILE.name,
          color: normalizeHexColor(colorCandidate, ANONYMOUS_PROFILE.color)
        });
      }
      return;
    }

    const id = slugifyProfileId(rawId || rawName);
    const name = rawName || id;
    const defaultColor = DEFAULT_COLOR_POOL[fallbackIndex % DEFAULT_COLOR_POOL.length];
    const color = normalizeHexColor(colorCandidate, defaultColor);

    if (!map.has(id)) {
      map.set(id, { id, name, color });
    } else if (colorCandidate) {
      const existing = map.get(id);
      map.set(id, {
        ...existing,
        name: rawName || existing.name,
        color: normalizeHexColor(colorCandidate, existing.color)
      });
    }
  };

  if (Array.isArray(rawProfiles)) {
    rawProfiles.forEach((item, idx) => {
      if (!item) return;
      if (typeof item === "string") {
        registerProfile(item, item, null, idx);
      } else {
        registerProfile(item.id || item.name, item.name || item.id, item.color, idx);
      }
    });
  } else if (rawProfiles && typeof rawProfiles === "object") {
    Object.entries(rawProfiles).forEach(([key, val], idx) => {
      if (typeof val === "string") {
        registerProfile(key, key, val, idx);
      } else if (val && typeof val === "object") {
        registerProfile(val.id || key, val.name || key, val.color, idx);
      }
    });
  }

  if (Array.isArray(features)) {
    features.forEach((feat, idx) => {
      const props = feat?.properties || {};
      const nested = props.profile && typeof props.profile === "object" ? props.profile : null;
      const pId = props.profileId || nested?.id || (typeof props.profile === "string" ? props.profile : "") || props.authorId || "";
      const pName = props.profileName || nested?.name || (typeof props.profile === "string" ? props.profile : "") || props.authorName || "";
      const pColor = props.profileColor || nested?.color || props.color || "";
      if (pId || pName || pColor) {
        registerProfile(pId || pName, pName || pId, pColor, idx);
      }
    });
  }

  return Array.from(map.values());
}

export function resolveFeatureProfile(props = {}, profiles = []) {
  const nested = props.profile && typeof props.profile === "object" ? props.profile : null;
  const rawId = String(
    props.profileId || nested?.id || (typeof props.profile === "string" ? props.profile : "") || ""
  ).trim().toLowerCase();
  const rawName = String(
    props.profileName || nested?.name || (typeof props.profile === "string" ? props.profile : "") || ""
  ).trim();
  const rawColor = props.profileColor || nested?.color || props.color || "";

  if (isAnonymousProfile(rawId || rawName)) {
    const anonFromList = profiles.find((p) => p.id === ANONYMOUS_PROFILE.id);
    return {
      id: ANONYMOUS_PROFILE.id,
      name: ANONYMOUS_PROFILE.name,
      color: normalizeHexColor(rawColor, anonFromList?.color || ANONYMOUS_PROFILE.color),
      isAnonymous: true
    };
  }

  const normalizedId = slugifyProfileId(rawId || rawName);
  const matched = profiles.find(
    (p) => p.id === normalizedId || p.name.toLowerCase() === rawName.toLowerCase()
  );

  return {
    id: matched?.id || normalizedId,
    name: rawName || matched?.name || normalizedId,
    color: normalizeHexColor(rawColor, matched?.color || DEFAULT_COLOR_POOL[0]),
    isAnonymous: false
  };
}

export function normalizeCollection(rawCollection) {
  const source = rawCollection && typeof rawCollection === "object" ? rawCollection : {};
  const rawFeatures = Array.isArray(source.features) ? source.features : [];
  const profiles = normalizeProfileList(source.profiles, rawFeatures);

  const features = rawFeatures
    .filter((f) => f && typeof f === "object" && f.geometry && typeof f.geometry.type === "string")
    .map((f, index) => {
      const props = f.properties && typeof f.properties === "object" ? { ...f.properties } : {};
      const resolvedProfile = resolveFeatureProfile(props, profiles);
      const photos = Array.isArray(props.photos)
        ? props.photos
            .filter((ph) => ph && (ph.url || ph.path))
            .map((ph) => ({
              name: String(ph.name || (ph.path ? String(ph.path).split("/").pop() : "photo.jpg")).trim(),
              path: String(ph.path || "").trim(),
              url: String(ph.url || "").trim(),
              blogUrl: String(ph.blogUrl || "").trim(),
              blogTitle: String(ph.blogTitle || "").trim()
            }))
        : [];

      const inferredCategory =
        props.category === "street" || props.category === "place" || props.category === "photo"
          ? props.category
          : f.geometry.type === "LineString" || f.geometry.type === "MultiLineString"
            ? "street"
            : photos.length > 0
              ? "photo"
              : "place";

      return {
        type: "Feature",
        geometry: f.geometry,
        properties: {
          ...props,
          id: props.id || `feat-${index + 1}`,
          name: String(props.name || props.title || `Eintrag ${index + 1}`).trim(),
          category: inferredCategory,
          visitedAt: String(props.visitedAt || props.date || "").trim(),
          notes: String(props.notes || props.description || "").trim(),
          profileId: resolvedProfile.id,
          profileName: resolvedProfile.name,
          profileColor: resolvedProfile.color,
          photos
        }
      };
    });

  return {
    type: "FeatureCollection",
    profiles,
    features
  };
}

function douglasPeucker(points, tolerance) {
  if (!Array.isArray(points) || points.length <= 2) {
    return points || [];
  }

  let maxDistance = 0;
  let maxIndex = 0;
  const [x1, y1] = points[0];
  const [x2, y2] = points[points.length - 1];
  const dx = x2 - x1;
  const dy = y2 - y1;
  const denom = dx * dx + dy * dy;

  for (let i = 1; i < points.length - 1; i += 1) {
    const [px, py] = points[i];
    let dist = 0;
    if (denom === 0) {
      dist = Math.hypot(px - x1, py - y1);
    } else {
      const t = Math.max(0, Math.min(1, ((px - x1) * dx + (py - y1) * dy) / denom));
      const projX = x1 + t * dx;
      const projY = y1 + t * dy;
      dist = Math.hypot(px - projX, py - projY);
    }
    if (dist > maxDistance) {
      maxDistance = dist;
      maxIndex = i;
    }
  }

  if (maxDistance > tolerance) {
    const left = douglasPeucker(points.slice(0, maxIndex + 1), tolerance);
    const right = douglasPeucker(points.slice(maxIndex), tolerance);
    return [...left.slice(0, -1), ...right];
  }

  return [points[0], points[points.length - 1]];
}

function roundCoord(val) {
  return Number.parseFloat(Number(val).toFixed(6));
}

export function parseGpxToFeatures(xmlText, { tolerance = 0.00005, profile = null } = {}) {
  const parser = new DOMParser();
  const doc = parser.parseFromString(String(xmlText || ""), "application/xml");
  if (doc.querySelector("parsererror")) {
    throw new Error("Ungültige GPX/XML-Datei.");
  }

  const features = [];
  const profileProps = profile
    ? {
        profileId: profile.id,
        profileName: profile.name,
        profileColor: profile.color
      }
    : {};

  const trkElements = Array.from(doc.getElementsByTagName("trk"));
  trkElements.forEach((trk, trkIdx) => {
    const name = trk.getElementsByTagName("name")[0]?.textContent?.trim() || `GPX Track ${trkIdx + 1}`;
    const timeRaw = trk.getElementsByTagName("time")[0]?.textContent?.trim() || "";
    const visitedAt = timeRaw ? timeRaw.slice(0, 10) : "";
    const desc = trk.getElementsByTagName("desc")[0]?.textContent?.trim() || "";

    const segs = Array.from(trk.getElementsByTagName("trkseg"));
    segs.forEach((seg, segIdx) => {
      const pts = Array.from(seg.getElementsByTagName("trkpt"))
        .map((pt) => {
          const lat = Number.parseFloat(pt.getAttribute("lat"));
          const lon = Number.parseFloat(pt.getAttribute("lon"));
          if (!Number.isFinite(lat) || !Number.isFinite(lon)) return null;
          return [roundCoord(lon), roundCoord(lat)];
        })
        .filter(Boolean);

      if (pts.length >= 2) {
        const simplified = douglasPeucker(pts, tolerance);
        features.push({
          type: "Feature",
          geometry: {
            type: "LineString",
            coordinates: simplified
          },
          properties: {
            id: `gpx-trk-${Date.now()}-${trkIdx}-${segIdx}`,
            name: segs.length > 1 ? `${name} (${segIdx + 1})` : name,
            category: "street",
            visitedAt,
            notes: desc,
            photos: [],
            ...profileProps
          }
        });
      }
    });
  });

  const wptElements = Array.from(doc.getElementsByTagName("wpt"));
  wptElements.forEach((wpt, wptIdx) => {
    const lat = Number.parseFloat(wpt.getAttribute("lat"));
    const lon = Number.parseFloat(wpt.getAttribute("lon"));
    if (!Number.isFinite(lat) || !Number.isFinite(lon)) return;
    const name = wpt.getElementsByTagName("name")[0]?.textContent?.trim() || `Wegpunkt ${wptIdx + 1}`;
    const timeRaw = wpt.getElementsByTagName("time")[0]?.textContent?.trim() || "";
    const visitedAt = timeRaw ? timeRaw.slice(0, 10) : "";
    const desc = wpt.getElementsByTagName("desc")[0]?.textContent?.trim() || "";

    features.push({
      type: "Feature",
      geometry: {
        type: "Point",
        coordinates: [roundCoord(lon), roundCoord(lat)]
      },
      properties: {
        id: `gpx-wpt-${Date.now()}-${wptIdx}`,
        name,
        category: "place",
        visitedAt,
        notes: desc,
        photos: [],
        ...profileProps
      }
    });
  });

  return features;
}
