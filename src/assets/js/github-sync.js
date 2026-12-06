/**
 * Production-ready GitHub Contents API Client, Media Repo Client,
 * Travel Blog h1 Resolver, GeoJSON Data Source Resolver,
 * and GPX-to-GeoJSON Converter.
 * Handles UTF-8 Base64 encoding, RBAC verification, optimistic concurrency (SHA),
 * and client-side GPX 1.0/1.1 parsing with Ramer-Douglas-Peucker simplification.
 */
export const DEFAULT_GEOJSON_URL = '/data/visited.geojson';
export const DEFAULT_REPO_OWNER = 'dumpeldown';
export const DEFAULT_REPO_NAME = 'jessemail';
export const DEFAULT_REPO_BRANCH = 'main';
export const DEFAULT_REPO_GEOJSON_PATH = 'src/data/visited.geojson';

export class GitHubSyncError extends Error {
  constructor(message, status, code) {
    super(message);
    this.name = 'GitHubSyncError';
    this.status = status;
    this.code = code;
  }
}

function buildRawGitHubUrl(owner, repo, branch, path) {
  const encodedBranch = branch.split('/').filter(Boolean).map(encodeURIComponent).join('/');
  const encodedPath = path.split('/').filter(Boolean).map(encodeURIComponent).join('/');
  return `https://raw.githubusercontent.com/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/${encodedBranch}/${encodedPath}`;
}

function parseGitHubRepoUrl(urlObj) {
  const host = urlObj.hostname.toLowerCase();
  const segments = urlObj.pathname.split('/').filter(Boolean).map((part) => {
    try {
      return decodeURIComponent(part);
    } catch {
      return part;
    }
  });

  if (host === 'raw.githubusercontent.com') {
    if (segments.length < 4) return null;
    const [owner, repo, ...rest] = segments;
    let branch;
    let pathParts;
    if (rest[0] === 'refs' && rest[1] === 'heads' && rest.length >= 4) {
      branch = rest[2];
      pathParts = rest.slice(3);
    } else {
      branch = rest[0];
      pathParts = rest.slice(1);
    }
    const path = pathParts.join('/');
    if (!owner || !repo || !branch || !path) return null;
    return {
      owner,
      repo,
      branch,
      path,
      fetchUrl: urlObj.href
    };
  }

  if (host === 'github.com' || host === 'www.github.com') {
    if (segments.length < 2) return null;
    const owner = segments[0];
    const repo = segments[1].replace(/\.git$/i, '');
    if (!owner || !repo) return null;

    if (segments.length === 2) {
      const branch = DEFAULT_REPO_BRANCH;
      const path = DEFAULT_REPO_GEOJSON_PATH;
      return {
        owner,
        repo,
        branch,
        path,
        fetchUrl: buildRawGitHubUrl(owner, repo, branch, path)
      };
    }

    const mode = segments[2];
    if ((mode === 'blob' || mode === 'raw') && segments.length >= 5) {
      const branch = segments[3];
      const path = segments.slice(4).join('/');
      if (!branch || !path) return null;
      return {
        owner,
        repo,
        branch,
        path,
        fetchUrl: buildRawGitHubUrl(owner, repo, branch, path)
      };
    }

    if (mode === 'tree' && segments.length >= 4) {
      const branch = segments[3];
      const subPath = segments.slice(4).join('/');
      const path = !subPath
        ? DEFAULT_REPO_GEOJSON_PATH
        : (/\.(geo)?json$/i.test(subPath) ? subPath : `${subPath.replace(/\/+$/, '')}/visited.geojson`);
      return {
        owner,
        repo,
        branch,
        path,
        fetchUrl: buildRawGitHubUrl(owner, repo, branch, path)
      };
    }
  }

  return null;
}

/**
 * Resolves the active GeoJSON data source.
 * Defaults statically to dumpeldown/jessemail (/data/visited.geojson) unless a valid custom URL or GitHub repo is provided.
 * Only allows https: URLs, same-origin relative paths (/...), or <owner>/<repo> shorthands.
 */
export function resolveGeoJsonSource(rawInput = '') {
  const trimmed = String(rawInput || '').trim();
  const defaultRepoTarget = {
    owner: DEFAULT_REPO_OWNER,
    repo: DEFAULT_REPO_NAME,
    branch: DEFAULT_REPO_BRANCH,
    path: DEFAULT_REPO_GEOJSON_PATH
  };

  if (!trimmed || trimmed === DEFAULT_GEOJSON_URL) {
    return {
      isCustom: false,
      rawInput: '',
      fetchUrl: DEFAULT_GEOJSON_URL,
      displayLabel: `${DEFAULT_REPO_OWNER}/${DEFAULT_REPO_NAME} (Standard)`,
      repoTarget: defaultRepoTarget,
      isExternalReadOnly: false
    };
  }

  if (trimmed.startsWith('/')) {
    if (trimmed.startsWith('//')) {
      throw new GitHubSyncError('Protokoll-relative URLs (//...) sind nicht erlaubt.', 422, 'INVALID_SOURCE_URL');
    }
    const baseOrigin = typeof window !== 'undefined' && window.location?.origin
      ? window.location.origin
      : 'https://jessemail.de';
    let parsedRelative;
    try {
      parsedRelative = new URL(trimmed, baseOrigin);
    } catch {
      throw new GitHubSyncError('Ungültiger relativer Pfad für GeoJSON.', 422, 'INVALID_SOURCE_URL');
    }
    if (parsedRelative.origin !== baseOrigin) {
      throw new GitHubSyncError('Relative Pfade müssen auf derselben Domain bleiben.', 422, 'INVALID_SOURCE_URL');
    }
    if (parsedRelative.pathname === DEFAULT_GEOJSON_URL && !parsedRelative.search && !parsedRelative.hash) {
      return {
        isCustom: false,
        rawInput: '',
        fetchUrl: DEFAULT_GEOJSON_URL,
        displayLabel: `${DEFAULT_REPO_OWNER}/${DEFAULT_REPO_NAME} (Standard)`,
        repoTarget: defaultRepoTarget,
        isExternalReadOnly: false
      };
    }
    return {
      isCustom: true,
      rawInput: trimmed,
      fetchUrl: `${parsedRelative.pathname}${parsedRelative.search}`,
      displayLabel: parsedRelative.pathname,
      repoTarget: null,
      isExternalReadOnly: true
    };
  }

  if (!trimmed.includes(':') && !trimmed.includes('://')) {
    const shorthandMatch = trimmed.match(
      /^([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+)(?:@([A-Za-z0-9_./-]+))?(?:\/(.+))?$/
    );
    if (!shorthandMatch) {
      throw new GitHubSyncError(
        'Ungültige Eingabe. Bitte eine https://-URL oder owner/repo eingeben.',
        422,
        'INVALID_SOURCE_URL'
      );
    }
    const owner = shorthandMatch[1];
    const repo = shorthandMatch[2].replace(/\.git$/i, '');
    const branch = (shorthandMatch[3] || DEFAULT_REPO_BRANCH).replace(/^\/+|\/+$/g, '');
    const path = (shorthandMatch[4] || DEFAULT_REPO_GEOJSON_PATH).replace(/^\/+/, '');
    if (!owner || !repo || !branch || !path) {
      throw new GitHubSyncError('Ungültige Repository-Angabe (owner/repo).', 422, 'INVALID_SOURCE_URL');
    }
    if (
      owner === DEFAULT_REPO_OWNER &&
      repo === DEFAULT_REPO_NAME &&
      branch === DEFAULT_REPO_BRANCH &&
      path === DEFAULT_REPO_GEOJSON_PATH
    ) {
      return {
        isCustom: false,
        rawInput: '',
        fetchUrl: DEFAULT_GEOJSON_URL,
        displayLabel: `${DEFAULT_REPO_OWNER}/${DEFAULT_REPO_NAME} (Standard)`,
        repoTarget: defaultRepoTarget,
        isExternalReadOnly: false
      };
    }
    return {
      isCustom: true,
      rawInput: trimmed,
      fetchUrl: buildRawGitHubUrl(owner, repo, branch, path),
      displayLabel: `${owner}/${repo}`,
      repoTarget: { owner, repo, branch, path },
      isExternalReadOnly: false
    };
  }

  let parsedUrl;
  try {
    parsedUrl = new URL(trimmed);
  } catch {
    throw new GitHubSyncError(
      'Ungültige GeoJSON-URL. Bitte eine vollständige https://-URL eingeben.',
      422,
      'INVALID_SOURCE_URL'
    );
  }

  if (parsedUrl.protocol !== 'https:') {
    throw new GitHubSyncError(
      'Aus Sicherheitsgründen sind nur HTTPS-URLs (https://...) erlaubt.',
      422,
      'INSECURE_SOURCE_URL'
    );
  }

  if (parsedUrl.username || parsedUrl.password) {
    throw new GitHubSyncError(
      'URLs mit eingebetteten Zugangsdaten sind nicht erlaubt.',
      422,
      'INVALID_SOURCE_URL'
    );
  }

  const ghTarget = parseGitHubRepoUrl(parsedUrl);
  if (ghTarget) {
    if (
      ghTarget.owner === DEFAULT_REPO_OWNER &&
      ghTarget.repo === DEFAULT_REPO_NAME &&
      ghTarget.branch === DEFAULT_REPO_BRANCH &&
      ghTarget.path === DEFAULT_REPO_GEOJSON_PATH
    ) {
      return {
        isCustom: false,
        rawInput: '',
        fetchUrl: DEFAULT_GEOJSON_URL,
        displayLabel: `${DEFAULT_REPO_OWNER}/${DEFAULT_REPO_NAME} (Standard)`,
        repoTarget: defaultRepoTarget,
        isExternalReadOnly: false
      };
    }
    return {
      isCustom: true,
      rawInput: trimmed,
      fetchUrl: ghTarget.fetchUrl,
      displayLabel: `${ghTarget.owner}/${ghTarget.repo}`,
      repoTarget: {
        owner: ghTarget.owner,
        repo: ghTarget.repo,
        branch: ghTarget.branch,
        path: ghTarget.path
      },
      isExternalReadOnly: false
    };
  }

  return {
    isCustom: true,
    rawInput: trimmed,
    fetchUrl: parsedUrl.href,
    displayLabel: parsedUrl.hostname,
    repoTarget: null,
    isExternalReadOnly: true
  };
}

export function encodeUtf8ToBase64(text) {
  const bytes = new TextEncoder().encode(text);
  let binary = '';
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const chunk = bytes.subarray(i, i + chunkSize);
    binary += String.fromCharCode.apply(null, chunk);
  }
  return btoa(binary);
}

export function decodeBase64ToUtf8(base64) {
  const cleanBase64 = base64.replace(/\s+/g, '');
  const binary = atob(cleanBase64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return new TextDecoder('utf-8').decode(bytes);
}

export function validateGeoJson(data) {
  if (!data || typeof data !== 'object' || data.type !== 'FeatureCollection' || !Array.isArray(data.features)) {
    throw new GitHubSyncError('Ungültiges GeoJSON-Format: FeatureCollection erwartet.', 422, 'INVALID_GEOJSON');
  }
  for (const [index, feature] of data.features.entries()) {
    if (!feature || feature.type !== 'Feature' || !feature.geometry || !feature.geometry.type) {
      throw new GitHubSyncError(`Feature an Index ${index} ist strukturell ungültig.`, 422, 'INVALID_FEATURE');
    }
    const allowedTypes = ['Point', 'LineString', 'MultiLineString', 'Polygon'];
    if (!allowedTypes.includes(feature.geometry.type)) {
      throw new GitHubSyncError(`Nicht unterstützter Geometrietyp: ${feature.geometry.type}`, 422, 'UNSUPPORTED_GEOMETRY');
    }
  }
  return true;
}

function createFeatureId() {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return `feat-${crypto.randomUUID()}`;
  }
  return `feat-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
}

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

function jsonEqual(left, right) {
  if (left === right) return true;
  if (!left || !right || typeof left !== 'object' || typeof right !== 'object') return false;
  if (Array.isArray(left) !== Array.isArray(right)) return false;
  const leftKeys = Object.keys(left);
  const rightKeys = Object.keys(right);
  return leftKeys.length === rightKeys.length &&
    leftKeys.every((key) => Object.prototype.hasOwnProperty.call(right, key) && jsonEqual(left[key], right[key]));
}

function serializeChangedFeature(feature, baseline, original) {
  const result = { ...original };
  if (!jsonEqual(feature.geometry, baseline.geometry)) result.geometry = feature.geometry;
  if (!original.id && !original.properties?.id) result.id = feature.id;

  const properties = { ...original.properties };
  const before = baseline.properties || {};
  const after = feature.properties || {};
  const aliases = [
    ['name', 'title'],
    ['visitedAt', 'date'],
    ['profileName', 'profile'],
    ['profileColor', 'color']
  ];
  const aliasKeys = new Set(aliases.flat());

  for (const group of aliases) {
    const changed = group.filter((key) => !jsonEqual(before[key], after[key]));
    if (changed.length === 0) continue;
    const value = after[changed[0]];
    const existing = group.filter((key) => Object.prototype.hasOwnProperty.call(properties, key));
    const targets = existing.length ? existing : [group[0]];
    for (const key of targets) {
      if (value === undefined) delete properties[key];
      else properties[key] = value;
    }
  }

  for (const key of new Set([...Object.keys(before), ...Object.keys(after)])) {
    if (aliasKeys.has(key) || jsonEqual(before[key], after[key])) continue;
    if (after[key] === undefined) delete properties[key];
    else properties[key] = after[key];
  }
  result.properties = properties;
  return result;
}

function serializeProfiles(profiles, baselineProfiles, originalProfiles) {
  if (jsonEqual(profiles, baselineProfiles)) return originalProfiles;
  const written = new Set();
  const isArray = Array.isArray(originalProfiles);
  const source = originalProfiles && typeof originalProfiles === 'object' ? originalProfiles : [];
  const result = isArray || Array.isArray(source) ? [] : {};
  const entries = Array.isArray(source) ? source.map((value) => [null, value]) : Object.entries(source);

  for (const [key, value] of entries) {
    const raw = key === null ? [value] : { [key]: value };
    const names = [...extractProfilesMap(raw).byName.keys()];
    const name = names[0];
    if (!name || !profiles[name]) {
      if (!name) {
        if (Array.isArray(result)) result.push(value);
        else result[key] = value;
      }
      continue;
    }
    written.add(name);
    let updated = value;
    if (!jsonEqual(profiles[name], baselineProfiles[name])) {
      const current = profiles[name];
      const previous = baselineProfiles[name] || {};
      if (value && typeof value === 'object') {
        updated = { ...value };
        if (current.id !== previous.id) updated.id = current.id;
        if (current.color !== previous.color) {
          updated[Object.prototype.hasOwnProperty.call(updated, 'profileColor') && !Object.prototype.hasOwnProperty.call(updated, 'color')
            ? 'profileColor' : 'color'] = current.color;
        }
      } else if (current.id === previous.id && typeof value === 'string') {
        updated = current.color;
      } else {
        updated = { ...current };
      }
    }
    if (Array.isArray(result)) result.push(updated);
    else result[key] = updated;
  }

  for (const [name, profile] of Object.entries(profiles)) {
    if (written.has(name) || jsonEqual(profile, baselineProfiles[name])) continue;
    if (Array.isArray(result)) result.push({ id: profile.id, name, color: profile.color });
    else result[name] = { ...profile };
  }
  return result;
}

export function serializeCollection(collection, original, baseline) {
  if (!original || !baseline) return collection;
  const current = new Map(collection.features.map((feat) => [feat.id, feat]));
  const written = new Set();
  const features = [];
  let baselineIndex = 0;
  for (const raw of original.features || []) {
    if (!raw || raw.type !== 'Feature' || !raw.geometry || !raw.geometry.type) {
      features.push(raw);
      continue;
    }
    const before = baseline.features[baselineIndex++];
    const feat = before && current.get(before.id);
    if (!feat) continue;
    written.add(feat.id);
    features.push(jsonEqual(feat, before) ? raw : serializeChangedFeature(feat, before, raw));
  }
  for (const feat of collection.features) {
    if (!written.has(feat.id)) features.push(feat);
  }
  const result = { ...original, features };
  const profiles = serializeProfiles(collection.profiles, baseline.profiles, original.profiles);
  if (profiles !== undefined) result.profiles = profiles;
  return result;
}

function perpendicularDistance(point, lineStart, lineEnd) {
  const [x, y] = point;
  const [x1, y1] = lineStart;
  const [x2, y2] = lineEnd;
  const dx = x2 - x1;
  const dy = y2 - y1;
  if (dx === 0 && dy === 0) {
    return Math.hypot(x - x1, y - y1);
  }
  const num = Math.abs(dy * x - dx * y + x2 * y1 - y2 * x1);
  const den = Math.hypot(dx, dy);
  return num / den;
}

/**
 * Ramer-Douglas-Peucker simplification for [lon, lat] coordinate arrays.
 * Default tolerance 0.00005 deg (~5.5m at equator) reduces 1Hz GPS tracks by ~85-95%.
 */
export function simplifyLineString(coords, tolerance = 0.00005) {
  if (!Array.isArray(coords) || coords.length <= 2) return coords;
  let maxDist = 0;
  let index = 0;
  const end = coords.length - 1;

  for (let i = 1; i < end; i++) {
    const dist = perpendicularDistance(coords[i], coords[0], coords[end]);
    if (dist > maxDist) {
      index = i;
      maxDist = dist;
    }
  }

  if (maxDist > tolerance) {
    const left = simplifyLineString(coords.slice(0, index + 1), tolerance);
    const right = simplifyLineString(coords.slice(index), tolerance);
    return left.slice(0, -1).concat(right);
  }
  return [coords[0], coords[end]];
}

function parseCoordinateNode(node) {
  const lat = Number.parseFloat(node.getAttribute('lat'));
  const lon = Number.parseFloat(node.getAttribute('lon'));
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) return null;
  if (lat < -90 || lat > 90 || lon < -180 || lon > 180) return null;
  return [Math.round(lon * 1e6) / 1e6, Math.round(lat * 1e6) / 1e6];
}

function extractIsoDate(parentNode, fallbackDate) {
  const timeEl = parentNode?.querySelector('time');
  if (timeEl && timeEl.textContent) {
    const match = timeEl.textContent.trim().match(/^(\d{4}-\d{2}-\d{2})/);
    if (match) return match[1];
  }
  return fallbackDate;
}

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

  return features;
}

export function slugifyHeading(text = '') {
  return text
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

function escapeRegExp(str = '') {
  return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function extractFrontmatterTitle(markdown = '') {
  const fmMatch = markdown.match(/^---\s*\n([\s\S]*?)\n---/);
  if (!fmMatch) return '';
  const titleMatch = fmMatch[1].match(/^title:\s*["']?(.+?)["']?\s*$/m);
  return titleMatch ? titleMatch[1].trim() : '';
}

function stripFrontmatter(markdown = '') {
  return markdown.replace(/^---\s*\n[\s\S]*?\n---\s*\n?/, '');
}

export class GitHubGeoJsonClient {
  constructor({ owner, repo, branch = 'main', path = 'src/data/visited.geojson', token = '' }) {
    this.owner = owner.trim();
    this.repo = repo.trim();
    this.branch = branch.trim();
    this.path = path.replace(/^\/+/, '').trim();
    this.token = token.trim();
    this.baseUrl = 'https://api.github.com';
  }

  _headers(includeAuth = true) {
    const headers = {
      'Accept': 'application/vnd.github+json',
      'X-GitHub-Api-Version': '2022-11-28'
    };
    if (includeAuth && this.token) {
      headers['Authorization'] = `Bearer ${this.token}`;
    }
    return headers;
  }

  _mapHttpError(status, fallbackMsg) {
    switch (status) {
      case 401:
        return new GitHubSyncError('Authentifizierung fehlgeschlagen (401): Token ungültig oder abgelaufen.', 401, 'UNAUTHORIZED');
      case 403:
        return new GitHubSyncError('Zugriff verweigert (403): Fine-Grained PAT benötigt "Contents: Read and write" oder Rate-Limit erreicht.', 403, 'FORBIDDEN');
      case 404:
        return new GitHubSyncError('Ressource nicht gefunden (404): Owner, Repo, Branch oder Dateipfad prüfen.', 404, 'NOT_FOUND');
      case 409:
        return new GitHubSyncError('Versionskonflikt (409): Die Datei wurde zwischenzeitlich im Repo geändert. Bitte neu laden.', 409, 'CONFLICT');
      case 422:
        return new GitHubSyncError('Validierungsfehler (422): Fehlender SHA oder ungültige Payload.', 422, 'UNPROCESSABLE');
      default:
        return new GitHubSyncError(`${fallbackMsg} (HTTP ${status})`, status, 'API_ERROR');
    }
  }

  async _fetchRepoMetadata() {
    if (!this.token) {
      throw new GitHubSyncError('Kein Personal Access Token angegeben.', 401, 'MISSING_TOKEN');
    }
    const url = `${this.baseUrl}/repos/${encodeURIComponent(this.owner)}/${encodeURIComponent(this.repo)}`;
    const response = await fetch(url, { headers: this._headers(true), cache: 'no-store' });
    if (!response.ok) {
      throw this._mapHttpError(response.status, 'Repository-Prüfung fehlgeschlagen');
    }
    return response.json();
  }

  async verifyWriteAccess() {
    const repoMeta = await this._fetchRepoMetadata();
    if (!repoMeta.permissions || repoMeta.permissions.push !== true) {
      throw new GitHubSyncError('Token hat keine Schreibrechte (push) auf dieses Repository.', 403, 'INSUFFICIENT_PERMISSIONS');
    }
    return {
      fullName: repoMeta.full_name,
      defaultBranch: repoMeta.default_branch,
      private: repoMeta.private
    };
  }

  async verifyConnection() {
    const repoMeta = await this._fetchRepoMetadata();
    return {
      fullName: repoMeta.full_name,
      defaultBranch: repoMeta.default_branch,
      private: repoMeta.private,
      canPush: Boolean(repoMeta.permissions && repoMeta.permissions.push === true)
    };
  }

  async fetchGeoJson() {
    const encodedPath = this.path.split('/').map(encodeURIComponent).join('/');
    const url = `${this.baseUrl}/repos/${encodeURIComponent(this.owner)}/${encodeURIComponent(this.repo)}/contents/${encodedPath}?ref=${encodeURIComponent(this.branch)}`;
    const response = await fetch(url, {
      headers: this._headers(Boolean(this.token)),
      cache: 'no-store'
    });

    if (response.status === 404) {
      return {
        sha: null,
        data: { type: 'FeatureCollection', features: [] },
        isNewFile: true
      };
    }

    if (!response.ok) {
      throw this._mapHttpError(response.status, 'GeoJSON konnte nicht geladen werden');
    }

    const payload = await response.json();
    const rawJson = decodeBase64ToUtf8(payload.content);
    let parsed;
    try {
      parsed = JSON.parse(rawJson);
    } catch {
      throw new GitHubSyncError('Datei im Repository enthält kein valides JSON.', 422, 'CORRUPT_JSON');
    }

    validateGeoJson(parsed);
    return {
      sha: payload.sha,
      data: parsed,
      isNewFile: false
    };
  }

  async commitGeoJson(featureCollection, commitMessage, expectedSha = null) {
    validateGeoJson(featureCollection);

    const formattedJson = JSON.stringify(featureCollection, null, 2) + '\n';
    const contentBase64 = encodeUtf8ToBase64(formattedJson);
    const encodedPath = this.path.split('/').map(encodeURIComponent).join('/');
    const url = `${this.baseUrl}/repos/${encodeURIComponent(this.owner)}/${encodeURIComponent(this.repo)}/contents/${encodedPath}`;

    const body = {
      message: commitMessage.trim() || `chore(map): update ${this.path}`,
      content: contentBase64,
      branch: this.branch
    };

    if (expectedSha) {
      body.sha = expectedSha;
    }

    const response = await fetch(url, {
      method: 'PUT',
      headers: {
        ...this._headers(true),
        'Content-Type': 'application/json'
      },
      body: JSON.stringify(body)
    });

    if (!response.ok) {
      throw this._mapHttpError(response.status, 'Commit fehlgeschlagen');
    }

    const result = await response.json();
    return {
      newSha: result.content.sha,
      commitSha: result.commit.sha,
      commitUrl: result.commit.html_url
    };
  }

  async pushGeoJson(featureCollection, commitMessage, expectedData = null) {
    if (!this.token) {
      throw new GitHubSyncError('Kein Personal Access Token angegeben.', 401, 'MISSING_TOKEN');
    }
    const existing = await this.fetchGeoJson();
    if (!existing.isNewFile && jsonEqual(featureCollection, existing.data)) {
      return { unchanged: true };
    }
    if (!existing.isNewFile && expectedData && !jsonEqual(expectedData, existing.data)) {
      throw new GitHubSyncError(
        'Die GitHub-Datei unterscheidet sich vom geladenen Stand. Bitte Entwurf exportieren und die Seite nach der Aktualisierung neu laden.',
        409,
        'CONFLICT'
      );
    }
    return this.commitGeoJson(featureCollection, commitMessage, existing.sha);
  }
}

export class GitHubSyncClient extends GitHubGeoJsonClient {}

export class GitHubMediaClient {
  constructor({
    owner = 'dumpeldown',
    repo = 'jessemail',
    branch = 'main',
    folderPath = 'src/assets/img/uploads',
    publicBaseUrl = 'https://jessemail.de/assets/img/uploads',
    travelFolder = 'src/travel',
    blogBaseUrl = 'https://jessemail.de/travel',
    token = ''
  }) {
    this.owner = owner.trim();
    this.repo = repo.trim();
    this.branch = branch.trim();
    this.folderPath = folderPath.replace(/^\/+|\/+$/g, '').trim();
    this.publicBaseUrl = publicBaseUrl.replace(/\/+$/g, '').trim();
    this.travelFolder = travelFolder.replace(/^\/+|\/+$/g, '').trim();
    this.blogBaseUrl = blogBaseUrl.replace(/\/+$/g, '').trim();
    this.token = token.trim();
    this.baseUrl = 'https://api.github.com';
    this._travelPostsCache = null;
    this._travelPostsPromise = null;
  }

  _headers() {
    const headers = {
      'Accept': 'application/vnd.github+json',
      'X-GitHub-Api-Version': '2022-11-28'
    };
    if (this.token) {
      headers['Authorization'] = `Bearer ${this.token}`;
    }
    return headers;
  }

  buildOptimizedUrl(baseId) {
    const safeName = String(baseId || '')
      .normalize('NFKD')
      .replace(/[\u0300-\u036f]/g, '')
      .replace(/[^a-zA-Z0-9._-]+/g, '-')
      .replace(/^-+|-+$/g, '') || 'image';
    return `/assets/img/optimized/${encodeURIComponent(safeName)}-1200w.jpeg`;
  }

  buildPublicUrl(fileName, downloadUrl = '') {
    if (this.publicBaseUrl) {
      return `${this.publicBaseUrl}/${fileName.split('/').map(encodeURIComponent).join('/')}`;
    }
    return downloadUrl || `https://raw.githubusercontent.com/${encodeURIComponent(this.owner)}/${encodeURIComponent(this.repo)}/${encodeURIComponent(this.branch)}/${this.folderPath}/${encodeURIComponent(fileName)}`;
  }

  async listImages() {
    if (!this.owner || !this.repo || !this.folderPath) {
      throw new GitHubSyncError('Owner, Repository oder Ordnerpfad für Medien fehlt.', 422, 'INVALID_MEDIA_CONFIG');
    }

    const encodedPath = this.folderPath.split('/').map(encodeURIComponent).join('/');
    const url = `${this.baseUrl}/repos/${encodeURIComponent(this.owner)}/${encodeURIComponent(this.repo)}/contents/${encodedPath}?ref=${encodeURIComponent(this.branch)}`;
    const response = await fetch(url, { headers: this._headers(), cache: 'no-store' });

    if (!response.ok) {
      throw new GitHubSyncError(`Foto-Verzeichnis konnte nicht geladen werden (HTTP ${response.status}).`, response.status, 'MEDIA_FETCH_ERROR');
    }

    const items = await response.json();
    if (!Array.isArray(items)) {
      throw new GitHubSyncError('Angegebener Medienpfad ist kein Verzeichnis.', 422, 'NOT_A_DIRECTORY');
    }

    const imageExt = /\.(jpe?g|png|webp|gif|avif)$/i;
    return items
      .filter((item) => item.type === 'file' && imageExt.test(item.name))
      .map((item) => {
        const parsed = item.name.match(/^(.*?)(\.[^.]+)$/);
        const baseId = parsed ? parsed[1] : item.name;
        const optimizedUrl = this.buildOptimizedUrl(baseId);
        return {
          name: item.name,
          baseId,
          path: item.path,
          sha: item.sha,
          size: item.size,
          optimizedUrl,
          publicUrl: optimizedUrl,
          rawUrl: item.download_url
        };
      })
      .sort((a, b) => b.name.localeCompare(a.name));
  }

  async getTravelPosts(forceRefresh = false) {
    if (this._travelPostsCache && !forceRefresh) {
      return this._travelPostsCache;
    }
    if (this._travelPostsPromise && !forceRefresh) {
      return this._travelPostsPromise;
    }

    if (forceRefresh) this._travelPostsCache = null;
    const request = this.fetchTravelPosts();
    this._travelPostsPromise = request;
    try {
      const posts = await request;
      if (this._travelPostsPromise === request) this._travelPostsCache = posts;
      return posts;
    } finally {
      if (this._travelPostsPromise === request) this._travelPostsPromise = null;
    }
  }

  async fetchTravelPosts() {
    const encodedFolder = this.travelFolder.split('/').map(encodeURIComponent).join('/');
    const listUrl = `${this.baseUrl}/repos/${encodeURIComponent(this.owner)}/${encodeURIComponent(this.repo)}/contents/${encodedFolder}?ref=${encodeURIComponent(this.branch)}`;
    const res = await fetch(listUrl, { headers: this._headers(), cache: 'no-store' });
    if (!res.ok) {
      throw new GitHubSyncError(`Travel-Beiträge konnten nicht geladen werden (HTTP ${res.status}).`, res.status, 'TRAVEL_FETCH_ERROR');
    }

    const entries = await res.json();
    if (!Array.isArray(entries)) {
      throw new GitHubSyncError('Der Travel-Pfad ist kein Verzeichnis.', 422, 'TRAVEL_NOT_A_DIRECTORY');
    }

    const mdFiles = entries.filter((item) => item.type === 'file' && /\.md$/i.test(item.name) && item.name.toLowerCase() !== 'index.md');
    const posts = [];

    for (const file of mdFiles) {
      const fileRes = await fetch(file.url, { headers: this._headers(), cache: 'no-store' });
      if (!fileRes.ok) {
        throw new GitHubSyncError(`Travel-Beitrag „${file.name}“ konnte nicht geladen werden (HTTP ${fileRes.status}).`, fileRes.status, 'TRAVEL_POST_FETCH_ERROR');
      }
      const fileData = await fileRes.json();
      if (typeof fileData.content !== 'string') {
        throw new GitHubSyncError(`Travel-Beitrag „${file.name}“ enthält keinen lesbaren Inhalt.`, 422, 'TRAVEL_POST_CONTENT_ERROR');
      }
      const rawMarkdown = decodeBase64ToUtf8(fileData.content);
      const slug = file.name.replace(/\.md$/i, '');
      const postTitle = extractFrontmatterTitle(rawMarkdown) || slug;
      const postUrl = `${this.blogBaseUrl}/${encodeURIComponent(slug)}/`;
      posts.push({
        fileName: file.name,
        slug,
        postTitle,
        postUrl,
        body: stripFrontmatter(rawMarkdown)
      });
    }

    return posts;
  }

  /**
   * Finds the enclosing h1 (# ...) above a referenced image in src/travel/*.md
   * and returns matching Travel-Blog links once when adding/selecting the photo.
   */
  async findTravelBlogLinksForImage(imageFileName, { forceRefresh = false } = {}) {
    const posts = await this.getTravelPosts(forceRefresh);
    const parsed = imageFileName.match(/^(.*?)(\.[^.]+)$/);
    const baseId = parsed ? parsed[1] : imageFileName;

    // Match full filename (e.g. 78529.jpg) or optimized/base identifier (e.g. 78529-1200w.jpeg or 78529)
    const tokenPattern = baseId && baseId.length >= 3
      ? new RegExp(`(?:${escapeRegExp(imageFileName)}|${escapeRegExp(baseId)}(?:-\\d+w)?\\.(?:jpe?g|png|webp|gif|avif)|\\b${escapeRegExp(baseId)}\\b)`, 'i')
      : new RegExp(escapeRegExp(imageFileName), 'i');

    const matches = [];

    for (const post of posts) {
      const lines = post.body.split(/\r?\n/);
      let currentH1Text = '';
      let currentH1Anchor = '';
      const headingIds = new Set();
      let fence = '';

      for (const line of lines) {
        const fenceMatch = line.match(/^ {0,3}(`{3,}|~{3,})(.*)$/);
        if (fence) {
          if (fenceMatch && fenceMatch[1][0] === fence[0] &&
              fenceMatch[1].length >= fence.length && !fenceMatch[2].trim()) {
            fence = '';
          }
          continue;
        }
        if (fenceMatch) {
          fence = fenceMatch[1];
          continue;
        }
        const h1Match = line.match(/^ {0,3}#\s+(.+)$/);
        if (h1Match) {
          currentH1Text = h1Match[1].replace(/\s+#+\s*$/, '').trim();
          const slug = slugifyHeading(currentH1Text);
          currentH1Anchor = slug;
          let suffix = 2;
          while (currentH1Anchor && headingIds.has(currentH1Anchor)) {
            currentH1Anchor = `${slug}-${suffix++}`;
          }
          if (currentH1Anchor) headingIds.add(currentH1Anchor);
          continue;
        }

        if (tokenPattern.test(line)) {
          const plainHeading = currentH1Text && currentH1Anchor === slugifyHeading(currentH1Text) &&
            !/[*_~`\[\]<>\\]|&(?:#\d+|#x[\da-f]+|[a-z][\da-z]+);/i.test(currentH1Text);
          const textFragment = plainHeading
            ? `:~:text=${encodeURIComponent(currentH1Text).replace(/-/g, '%2D')}`
            : '';
          const url = currentH1Anchor || textFragment
            ? `${post.postUrl}#${currentH1Anchor}${textFragment}`
            : post.postUrl;
          const label = currentH1Text ? `${post.postTitle} — ${currentH1Text}` : post.postTitle;
          if (!matches.some((m) => m.url === url)) {
            matches.push({
              url,
              postUrl: post.postUrl,
              h1Text: currentH1Text,
              h1Anchor: currentH1Anchor,
              postTitle: post.postTitle,
              label
            });
          }
        }
      }
    }

    return matches;
  }
}
