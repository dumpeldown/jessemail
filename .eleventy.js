const fs = require("fs/promises");
const path = require("path");
const eleventyImg = require("@11ty/eleventy-img");
const exifr = require("exifr");

const Image = eleventyImg.default || eleventyImg;
const generateHTML = eleventyImg.generateHTML || Image.generateHTML;

const UPLOAD_PREFIX = "/assets/img/uploads/";
const OPTIMIZED_URL_PATH = "/assets/img/optimized/";
const OPTIMIZED_OUTPUT_DIR = "./_site/assets/img/optimized/";
const IMAGE_TAG_REGEX = /<img\s+([^>]*?)\s*\/?>/gi;

// In-Memory-Cache verhindert doppelte sharp/EXIF-Läufe über mehrere Seiten hinweg
const renderCache = new Map();

function parseAttributes(attributeString) {
  const attributes = {};
  const attributeRegex = /([^\s=/]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+)))?/g;

  for (const match of attributeString.matchAll(attributeRegex)) {
    const [, key, doubleQuoted, singleQuoted, bare] = match;
    if (!key) continue;
    attributes[key.toLowerCase()] = doubleQuoted ?? singleQuoted ?? bare ?? "";
  }

  return attributes;
}

function sanitizeBasename(filename) {
  return filename
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-zA-Z0-9._-]+/g, "-")
    .replace(/^-+|-+$/g, "") || "image";
}

function resolveUploadPath(src) {
  if (!src || !src.startsWith(UPLOAD_PREFIX)) {
    return null;
  }

  let decodedSource;
  try {
    decodedSource = decodeURIComponent(src);
  } catch {
    decodedSource = src;
  }

  const uploadsRoot = path.resolve(process.cwd(), "src", "assets", "img", "uploads");
  const resolvedPath = path.resolve(process.cwd(), "src", decodedSource.replace(/^\/+/, ""));

  // Path-Traversal-Schutz
  if (!resolvedPath.startsWith(uploadsRoot + path.sep)) {
    return null;
  }

  return resolvedPath;
}

function formatCoordinate(value) {
  return Number.parseFloat(value).toFixed(6);
}

function createLocationLink(gps) {
  if (
    !gps ||
    !Number.isFinite(gps.latitude) ||
    !Number.isFinite(gps.longitude) ||
    Math.abs(gps.latitude) > 90 ||
    Math.abs(gps.longitude) > 180 ||
    (gps.latitude === 0 && gps.longitude === 0)
  ) {
    return "";
  }

  const latitude = formatCoordinate(gps.latitude);
  const longitude = formatCoordinate(gps.longitude);
  const mapUrl = `https://www.openstreetmap.org/?mlat=${latitude}&mlon=${longitude}#map=16/${latitude}/${longitude}`;

  return `<br><small class="image-location"><a href="${mapUrl}" target="_blank" rel="noopener noreferrer">📍 Aufnahmeort des Bildes in OpenStreetMap anzeigen</a></small>`;
}

async function processImage(sourcePath, attrs) {
  try {
    await fs.access(sourcePath);
  } catch {
    console.warn(`[eleventy-img] Quelldatei nicht gefunden: ${sourcePath}`);
    return null;
  }

  try {
    const metadata = await Image(sourcePath, {
      widths: [1200],
      formats: ["webp", "jpeg"],
      outputDir: OPTIMIZED_OUTPUT_DIR,
      urlPath: OPTIMIZED_URL_PATH,
      filenameFormat: (id, src, width, format) => {
        const safeName = sanitizeBasename(path.parse(src).name);
        return `${safeName}-${width}w.${format}`;
      }
    });

    const imageAttributes = {
      alt: attrs.alt || "",
      sizes: attrs.sizes || "(max-width: 1200px) 100vw, 1200px",
      loading: attrs.loading || "lazy",
      decoding: attrs.decoding || "async"
    };

    if (attrs.class) {
      imageAttributes.class = attrs.class;
    }

    if (attrs.title) {
      imageAttributes.title = attrs.title;
    }

    const picture = generateHTML(metadata, imageAttributes, {
      whitespaceMode: "inline"
    });

    let gps = null;
    try {
      gps = await exifr.gps(sourcePath);
    } catch {
      gps = null;
    }

    return `${picture}${createLocationLink(gps)}`;
  } catch (error) {
    console.warn(`[eleventy-img] Optimierung fehlgeschlagen für ${sourcePath}: ${error.message}`);
    return null;
  }
}

function renderOptimizedImage(attrs) {
  const sourcePath = resolveUploadPath(attrs.src);
  if (!sourcePath) {
    return Promise.resolve(null);
  }

  const cacheKey = JSON.stringify({
    sourcePath,
    alt: attrs.alt || "",
    sizes: attrs.sizes || "",
    loading: attrs.loading || "",
    decoding: attrs.decoding || "",
    class: attrs.class || "",
    title: attrs.title || ""
  });

  if (!renderCache.has(cacheKey)) {
    renderCache.set(cacheKey, processImage(sourcePath, attrs));
  }

  return renderCache.get(cacheKey);
}

module.exports = function(eleventyConfig) {
  // CSS/JS/GeoJSON/statische Assets kopieren; Roh-Uploads in src/assets/img/uploads werden optimiert ausgegeben
  eleventyConfig.addPassthroughCopy("src/assets/css");
  eleventyConfig.addPassthroughCopy("src/assets/js");
  eleventyConfig.addPassthroughCopy("src/data");
  eleventyConfig.addPassthroughCopy("CNAME");

  eleventyConfig.amendLibrary("md", (mdLib) => {
    mdLib.set({
      html: true
    });

    mdLib.core.ruler.push("travel_heading_ids", (state) => {
      const inputPath = (state.env.page?.inputPath || "").replace(/\\/g, "/");
      if (!/(?:^|\/)src\/travel\/[^/]+\.md$/i.test(inputPath)) return;
      const headingIds = new Set();
      state.tokens.forEach((token, index) => {
        if (token.type !== "heading_open" || token.tag !== "h1") return;
        const text = state.tokens[index + 1]?.content || "";
        const slug = text.trim().toLowerCase().normalize("NFKD")
          .replace(/[\u0300-\u036f]/g, "")
          .replace(/[^a-z0-9]+/g, "-")
          .replace(/^-+|-+$/g, "");
        if (slug) {
          let id = slug;
          let suffix = 2;
          while (headingIds.has(id)) id = `${slug}-${suffix++}`;
          headingIds.add(id);
          token.attrSet("id", id);
        }
      });
    });
  });

  eleventyConfig.addTransform("optimizeMarkdownImages", async function(content, outputPath) {
    if (!outputPath?.endsWith(".html") || !content.includes("<img")) {
      return content;
    }

    const matches = [...content.matchAll(IMAGE_TAG_REGEX)];
    if (matches.length === 0) {
      return content;
    }

    const replacements = await Promise.all(
      matches.map(([, attributeString]) => renderOptimizedImage(parseAttributes(attributeString)))
    );

    let result = "";
    let lastIndex = 0;

    matches.forEach((match, index) => {
      const [fullMatch] = match;
      const matchStart = match.index ?? 0;
      const matchEnd = matchStart + fullMatch.length;

      result += content.slice(lastIndex, matchStart);
      result += replacements[index] || fullMatch;
      lastIndex = matchEnd;
    });

    result += content.slice(lastIndex);
    return result;
  });

  eleventyConfig.addFilter("dateDisplay", (dateObj) => {
    return new Date(dateObj).toLocaleDateString("de-DE", {
      year: "numeric",
      month: "2-digit",
      day: "2-digit"
    });
  });

  return {
    dir: {
      input: "src",
      output: "_site",
      includes: "_includes"
    }
  };
};
