const CONFIG_URL = "/data/map-search.json";
const STORAGE_KEY = "jessemail_map_search_v1";
const LOCK_NAME = "jessemail_map_search";
const REQUEST_INTERVAL_MS = 3000;
const CACHE_MAX_AGE_MS = 24 * 60 * 60 * 1000;
const CACHE_MAX_ENTRIES = 20;

async function loadEndpoint() {
  const response = await fetch(CONFIG_URL, { cache: "no-store" });
  if (!response.ok) throw new Error("Die Konfiguration der Suche konnte nicht geladen werden.");
  const config = await response.json();
  if (!config || typeof config.endpoint !== "string" || !config.endpoint.trim()) {
    throw new Error("Die Location-Suche ist nicht konfiguriert.");
  }
  let endpoint;
  try {
    endpoint = new URL(config.endpoint);
  } catch (error) {
    if (!(error instanceof TypeError)) throw error;
    throw new Error("Die Adresse des Suchdienstes ist ungültig.");
  }
  if (endpoint.protocol !== "https:" || endpoint.username || endpoint.password || endpoint.hash) {
    throw new Error("Der Suchdienst muss eine gültige HTTPS-Adresse ohne Zugangsdaten sein.");
  }
  return endpoint;
}

function readStorage() {
  const raw = localStorage.getItem(STORAGE_KEY);
  if (!raw) return { lastRequestAt: 0, entries: [] };
  const state = JSON.parse(raw);
  if (!state || !Number.isFinite(state.lastRequestAt) || !Array.isArray(state.entries)) {
    throw new Error("Der lokale Suchcache ist ungültig. Bitte die Website-Daten im Browser löschen.");
  }
  return state;
}

function parseResults(data) {
  if (!Array.isArray(data)) throw new Error("Der Suchdienst hat eine ungültige Antwort geliefert.");
  return data.map((item) => {
    if (!item || typeof item.display_name !== "string" ||
        typeof item.lat !== "string" || typeof item.lon !== "string") {
      throw new Error("Der Suchdienst hat ein ungültiges Suchergebnis geliefert.");
    }
    const lat = Number(item.lat);
    const lon = Number(item.lon);
    if (!item.lat.trim() || !item.lon.trim() || !item.display_name.trim() ||
        !Number.isFinite(lat) || lat < -90 || lat > 90 ||
        !Number.isFinite(lon) || lon < -180 || lon > 180) {
      throw new Error("Der Suchdienst hat ein ungültiges Suchergebnis geliefert.");
    }
    return { name: item.display_name, lat, lon };
  });
}

async function search(query) {
  if (location.protocol !== "https:" || !navigator.locks?.request) {
    throw new Error("Die Suche benötigt HTTPS und einen Browser mit Unterstützung für Web Locks.");
  }

  const endpoint = await loadEndpoint();
  endpoint.searchParams.set("q", query);
  endpoint.searchParams.set("format", "jsonv2");
  endpoint.searchParams.set("limit", "5");
  endpoint.searchParams.set("accept-language", "de");
  const cacheKey = endpoint.href;

  return navigator.locks.request(LOCK_NAME, async () => {
    const state = readStorage();
    const now = Date.now();
    state.entries = state.entries.filter((entry) =>
      entry && typeof entry.key === "string" && Number.isFinite(entry.time) &&
      now >= entry.time && now - entry.time < CACHE_MAX_AGE_MS && Array.isArray(entry.results)
    );
    const cached = state.entries.find((entry) => entry.key === cacheKey);
    if (cached) {
      if (!cached.results.every((item) => item && typeof item.name === "string" &&
          item.name.trim() && Number.isFinite(item.lat) && item.lat >= -90 && item.lat <= 90 &&
          Number.isFinite(item.lon) && item.lon >= -180 && item.lon <= 180)) {
        throw new Error("Der lokale Suchcache ist ungültig. Bitte die Website-Daten im Browser löschen.");
      }
      return cached.results;
    }

    if (now - state.lastRequestAt < REQUEST_INTERVAL_MS) {
      throw new Error("Bitte kurz warten, bevor du erneut suchst.");
    }
    if (Number.isFinite(state.blockedUntil) && now < state.blockedUntil) {
      throw new Error("Der Suchdienst hat Anfragen vorübergehend begrenzt. Bitte später erneut versuchen.");
    }
    state.lastRequestAt = now;
    localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
    const response = await fetch(endpoint.href, { referrerPolicy: "origin" });
    if (response.status === 429) {
      const retryAfter = response.headers.get("Retry-After");
      const seconds = retryAfter && Number(retryAfter);
      const retryAt = retryAfter && Date.parse(retryAfter);
      state.blockedUntil = Math.max(
        Date.now() + 60000,
        Number.isFinite(seconds) ? Date.now() + seconds * 1000 : 0,
        Number.isFinite(retryAt) ? retryAt : 0
      );
      localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
      throw new Error("Der Suchdienst hat Anfragen vorübergehend begrenzt. Bitte später erneut versuchen.");
    }
    if (!response.ok) {
      throw new Error(`Der Suchdienst ist nicht erreichbar (HTTP ${response.status}).`);
    }
    const results = parseResults(await response.json());
    state.entries = [{ key: cacheKey, time: Date.now(), results }, ...state.entries].slice(0, CACHE_MAX_ENTRIES);
    localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
    return results;
  });
}

export function initMapSearch(root, map) {
  const container = root.querySelector("[data-map-search]");
  if (!container) return;
  const toggle = container.querySelector("[data-map-search-toggle]");
  const panel = container.querySelector("[data-map-search-panel]");
  const form = container.querySelector("[data-map-search-form]");
  const input = container.querySelector("[data-map-search-query]");
  const submit = container.querySelector("[data-map-search-submit]");
  const status = container.querySelector("[data-map-search-status]");
  const list = container.querySelector("[data-map-search-results]");
  let marker = null;

  function setOpen(open) {
    panel.hidden = !open;
    toggle.setAttribute("aria-expanded", String(open));
    if (open) input.focus();
    else toggle.focus();
  }

  toggle.addEventListener("click", () => setOpen(panel.hidden));
  container.addEventListener("keydown", (event) => {
    if (event.key === "Escape" && !panel.hidden) {
      event.stopPropagation();
      setOpen(false);
    }
  });
  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    if (submit.disabled) return;
    const query = input.value.trim();
    if (!query) {
      status.textContent = "Bitte einen Suchbegriff eingeben.";
      input.focus();
      return;
    }
    submit.disabled = true;
    status.textContent = "Suche läuft …";
    list.textContent = "";
    try {
      const results = await search(query);
      status.textContent = results.length ? `${results.length} Ergebnisse gefunden.` : "Keine Ergebnisse gefunden.";
      results.forEach((result) => {
        const item = document.createElement("li");
        const button = document.createElement("button");
        button.type = "button";
        button.textContent = result.name;
        button.addEventListener("click", () => {
          if (marker) marker.remove();
          marker = window.L.circleMarker([result.lat, result.lon], {
            radius: 9,
            color: "#0f172a",
            fillColor: "#f97316",
            fillOpacity: 0.9,
            weight: 2,
            bubblingMouseEvents: false
          }).addTo(map);
          map.flyTo([result.lat, result.lon], Math.max(map.getZoom(), 16));
          setOpen(false);
        });
        item.appendChild(button);
        list.appendChild(item);
      });
    } catch (error) {
      status.textContent = `Suche fehlgeschlagen: ${error.message}`;
    } finally {
      submit.disabled = false;
    }
  });
}
