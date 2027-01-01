'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const url = require('node:url');
const childProcess = require('node:child_process');
const { validateSvgFragment } = require('./qa.cjs');

const MIN_RENDER_WIDTH = 640;
const MAX_RENDER_WIDTH = 2560;
const MAX_RENDER_HEIGHT = 2560;
const MAX_IMAGE_BYTES = 5 * 1024 * 1024;
const MAX_PNG_SIDE = 4096;
const DEFAULT_TIMEOUT_MS = 10000;

const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
const SVG_STYLE_BROWSER =
  '<style>text,tspan{font-family:system-ui,-apple-system,"Segoe UI",Roboto,Helvetica,Arial,sans-serif}</style>';
const SVG_STYLE_SIPS = '<style>text,tspan{font-family:Helvetica,Arial,sans-serif}</style>';

function svgStyleFor(kind) {
  return kind === 'sips' || kind === 'rsvg' ? SVG_STYLE_SIPS : SVG_STYLE_BROWSER;
}

const DARWIN_RENDERERS = [
  { id: 'sips', kind: 'sips', command: '/usr/bin/sips' },
  {
    id: 'chrome',
    kind: 'browser',
    command: '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  },
  {
    id: 'chromium',
    kind: 'browser',
    command: '/Applications/Chromium.app/Contents/MacOS/Chromium',
  },
  {
    id: 'edge',
    kind: 'browser',
    command: '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
  },
];

const LINUX_BROWSER_GROUPS = [
  ['chrome', ['google-chrome', 'google-chrome-stable']],
  ['chromium', ['chromium', 'chromium-browser']],
  ['edge', ['microsoft-edge', 'microsoft-edge-stable']],
];

const WINDOWS_BROWSER_GROUPS = [
  {
    id: 'chrome',
    exe: 'chrome.exe',
    subpath: ['Google', 'Chrome', 'Application'],
  },
  {
    id: 'edge',
    exe: 'msedge.exe',
    subpath: ['Microsoft', 'Edge', 'Application'],
  },
];

function parsePngSize(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 24) return { ok: false };
  for (let i = 0; i < PNG_SIGNATURE.length; i += 1) {
    if (buf[i] !== PNG_SIGNATURE[i]) return { ok: false };
  }
  if (buf.readUInt32BE(8) !== 13) return { ok: false };
  if (buf.toString('ascii', 12, 16) !== 'IHDR') return { ok: false };
  const width = buf.readUInt32BE(16);
  const height = buf.readUInt32BE(20);
  if (width <= 0 || height <= 0 || width > MAX_PNG_SIDE || height > MAX_PNG_SIDE) {
    return { ok: false };
  }
  return { ok: true, width, height };
}

function parseRootAttributes(svg) {
  if (typeof svg !== 'string') return null;
  const trimmed = svg.trim();
  const rootMatch = /^<svg(?:\s([^<>]*))?>/.exec(trimmed);
  if (!rootMatch) return null;
  const rawAttrs = rootMatch[1] || '';
  const attrs = new Map();
  const attrRe = /([A-Za-z][A-Za-z0-9:-]*)\s*=\s*"([^"]*)"/g;
  let match;
  while ((match = attrRe.exec(rawAttrs)) !== null) {
    if (!attrs.has(match[1])) attrs.set(match[1], match[2]);
  }
  return { attrs, rootTagLength: rootMatch[0].length, rawAttrs, trimmed };
}

function parseLengthPx(value) {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (!/^(?:\d+(?:\.\d+)?|\.\d+)(?:px)?$/i.test(trimmed)) return null;
  const numeric = Number(trimmed.replace(/px$/i, ''));
  if (!Number.isFinite(numeric) || numeric <= 0) return null;
  return numeric;
}

function parseViewBox(value) {
  if (typeof value !== 'string') return null;
  const tokens = value.trim().split(/[\s,]+/).filter((token) => token !== '');
  if (tokens.length !== 4) return null;
  const numbers = tokens.map((token) => Number(token));
  if (!numbers.every((n) => Number.isFinite(n))) return null;
  if (numbers[2] <= 0 || numbers[3] <= 0) return null;
  return { width: numbers[2], height: numbers[3] };
}

function computeTargetSize(svg) {
  try {
    const root = parseRootAttributes(svg);
    if (!root) return { ok: false, reason: 'invalid_dimensions' };
    let base = parseViewBox(root.attrs.get('viewBox'));
    if (!base) {
      const width = parseLengthPx(root.attrs.get('width'));
      const height = parseLengthPx(root.attrs.get('height'));
      if (width === null || height === null) {
        return { ok: false, reason: 'invalid_dimensions' };
      }
      base = { width, height };
    }

    let width = base.width * 2;
    let height = base.height * 2;

    if (width < MIN_RENDER_WIDTH) {
      const factor = MIN_RENDER_WIDTH / width;
      if (height * factor <= MAX_RENDER_HEIGHT) {
        width = MIN_RENDER_WIDTH;
        height = height * factor;
      }
    }

    const maxSide = Math.max(width, height);
    const sideLimit = Math.min(MAX_RENDER_WIDTH, MAX_RENDER_HEIGHT);
    if (maxSide > sideLimit) {
      const factor = sideLimit / maxSide;
      width *= factor;
      height *= factor;
    }

    width = Math.max(1, Math.round(width));
    height = Math.max(1, Math.round(height));
    return { ok: true, width, height };
  } catch {
    return { ok: false, reason: 'invalid_dimensions' };
  }
}

function findInPath(name, env, existsSync) {
  const source = env && typeof env === 'object' ? env : {};
  const pathValue =
    typeof source.PATH === 'string'
      ? source.PATH
      : typeof source.Path === 'string'
        ? source.Path
        : '';
  for (const dir of pathValue.split(path.delimiter)) {
    if (dir === '') continue;
    const candidate = path.join(dir, name);
    if (existsSync(candidate)) return candidate;
  }
  return null;
}

function resolveRenderers(platform, env, existsSync = fs.existsSync) {
  const source = env && typeof env === 'object' ? env : {};
  const check = typeof existsSync === 'function' ? existsSync : fs.existsSync;

  if (platform === 'darwin') {
    const result = [];
    for (const entry of DARWIN_RENDERERS) {
      if (check(entry.command)) {
        result.push({ id: entry.id, kind: entry.kind, command: entry.command });
      }
    }
    return result;
  }

  if (platform === 'linux') {
    const result = [];
    const rsvg = findInPath('rsvg-convert', source, check);
    if (rsvg) result.push({ id: 'rsvg-convert', kind: 'rsvg', command: rsvg });
    for (const [id, names] of LINUX_BROWSER_GROUPS) {
      let found = null;
      for (const name of names) {
        found = findInPath(name, source, check);
        if (found) break;
      }
      if (found) result.push({ id, kind: 'browser', command: found });
    }
    return result;
  }

  if (platform === 'win32') {
    const result = [];
    const seen = new Set();
    const roots = [source.PROGRAMFILES, source['PROGRAMFILES(X86)'], source.LOCALAPPDATA];
    for (const group of WINDOWS_BROWSER_GROUPS) {
      for (const root of roots) {
        if (typeof root !== 'string' || root.trim() === '') continue;
        const command = path.win32.join(root, ...group.subpath, group.exe);
        if (!seen.has(command) && check(command)) {
          seen.add(command);
          result.push({ id: group.id, kind: 'browser', command });
        }
      }
      const fromPath = findInPath(group.exe, source, check);
      if (fromPath && !seen.has(fromPath)) {
        seen.add(fromPath);
        result.push({ id: group.id, kind: 'browser', command: fromPath });
      }
    }
    return result;
  }

  return [];
}

function buildInputSvg(svg, width, height, style) {
  const root = parseRootAttributes(svg);
  if (!root) return null;
  const { attrs, rootTagLength, trimmed } = root;
  const hasValidViewBox = parseViewBox(attrs.get('viewBox')) !== null;
  const parts = [];
  if (!attrs.has('xmlns')) parts.push('xmlns="http://www.w3.org/2000/svg"');
  for (const [name, value] of attrs) {
    if (name === 'width' || name === 'height') continue;
    if (name === 'viewBox' && !hasValidViewBox) continue;
    parts.push(`${name}="${value}"`);
  }
  if (!hasValidViewBox) {
    const origWidth = parseLengthPx(attrs.get('width'));
    const origHeight = parseLengthPx(attrs.get('height'));
    if (origWidth === null || origHeight === null) return null;
    parts.push(`viewBox="0 0 ${origWidth} ${origHeight}"`);
  }
  parts.push(`width="${width}"`, `height="${height}"`);
  const openTag = `<svg ${parts.join(' ')}>`;
  return openTag + style + trimmed.slice(rootTagLength);
}

function buildHtml(inputSvg, width, height) {
  return `<!doctype html><html><head><style>html,body{margin:0;padding:0;background:#fff}svg{display:block;width:${width}px;height:${height}px}</style></head><body>${inputSvg}</body></html>`;
}

function buildArgs(candidate, paths, width, height) {
  if (candidate.kind === 'sips') {
    return ['-s', 'format', 'png', paths.inputSvg, '--out', paths.outputPng];
  }
  if (candidate.kind === 'rsvg') {
    return ['-o', paths.outputPng, paths.inputSvg];
  }
  return [
    '--headless=new',
    '--disable-gpu',
    '--hide-scrollbars',
    '--no-sandbox',
    '--disable-background-networking',
    '--disable-extensions',
    '--no-first-run',
    `--user-data-dir=${paths.profileDir}`,
    `--window-size=${width},${height}`,
    `--screenshot=${paths.outputPng}`,
    paths.inputUrl,
  ];
}

function renderSvgToPng(svg, options = {}) {
  let dir = null;
  try {
    const opts = options && typeof options === 'object' ? options : {};
    const platform = typeof opts.platform === 'string' ? opts.platform : process.platform;
    const env = opts.env && typeof opts.env === 'object' ? opts.env : process.env;
    const timeoutMs =
      typeof opts.timeoutMs === 'number' && Number.isFinite(opts.timeoutMs) && opts.timeoutMs > 0
        ? opts.timeoutMs
        : DEFAULT_TIMEOUT_MS;
    const run = typeof opts.run === 'function' ? opts.run : childProcess.spawnSync;
    const existsSync = typeof opts.existsSync === 'function' ? opts.existsSync : fs.existsSync;
    const disabled = opts.disabled instanceof Set ? opts.disabled : new Set();
    const deadline =
      typeof opts.deadline === 'number' && Number.isFinite(opts.deadline) ? opts.deadline : null;

    const validation = validateSvgFragment(svg);
    if (!validation || !validation.ok) return { ok: false, reason: 'invalid_svg' };

    const size = computeTargetSize(svg);
    if (!size.ok) return { ok: false, reason: 'invalid_dimensions' };

    if (deadline !== null && Date.now() >= deadline) {
      return { ok: false, reason: 'failed' };
    }

    const candidates = resolveRenderers(platform, env, existsSync).filter(
      (candidate) => !disabled.has(candidate.id)
    );
    if (candidates.length === 0) return { ok: false, reason: 'unavailable' };

    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'guide-svg-'));
    const inputSvgPath = path.join(dir, 'input.svg');
    const inputHtmlPath = path.join(dir, 'input.html');
    const outputPngPath = path.join(dir, 'output.png');
    const profileDir = path.join(dir, 'profile');

    const paths = {
      inputSvg: inputSvgPath,
      outputPng: outputPngPath,
      profileDir,
      inputUrl: url.pathToFileURL(inputHtmlPath).href,
    };

    for (const candidate of candidates) {
      if (disabled.has(candidate.id)) continue;
      const inputSvg = buildInputSvg(
        svg,
        size.width,
        size.height,
        svgStyleFor(candidate.kind)
      );
      if (inputSvg === null) return { ok: false, reason: 'failed' };
      fs.writeFileSync(inputSvgPath, inputSvg, 'utf8');
      fs.writeFileSync(inputHtmlPath, buildHtml(inputSvg, size.width, size.height), 'utf8');
      const now = Date.now();
      const effTimeout =
        deadline !== null ? Math.max(1, Math.min(timeoutMs, deadline - now)) : timeoutMs;
      const args = buildArgs(candidate, paths, size.width, size.height);
      try {
        fs.rmSync(outputPngPath, { force: true });
      } catch {
        // stale output removal is best-effort
      }
      const result = run(candidate.command, args, {
        timeout: effTimeout,
        killSignal: 'SIGKILL',
        stdio: 'ignore',
        windowsHide: true,
        shell: false,
        maxBuffer: 0,
      });
      if (result && result.error) {
        disabled.add(candidate.id);
        continue;
      }
      if (!result || result.status !== 0) continue;

      let stat;
      try {
        stat = fs.statSync(outputPngPath);
      } catch {
        continue;
      }
      if (!stat.isFile() || stat.size > MAX_IMAGE_BYTES) continue;
      let png;
      try {
        png = fs.readFileSync(outputPngPath);
      } catch {
        continue;
      }
      const parsed = parsePngSize(png);
      if (!parsed.ok || parsed.width !== size.width || parsed.height !== size.height) continue;
      return { ok: true, png, renderer: candidate.id };
    }

    return { ok: false, reason: 'failed' };
  } catch {
    return { ok: false, reason: 'failed' };
  } finally {
    if (dir !== null) {
      try {
        fs.rmSync(dir, { recursive: true, force: true });
      } catch {
        // cleanup must never throw
      }
    }
  }
}

module.exports = {
  computeTargetSize,
  resolveRenderers,
  renderSvgToPng,
  parsePngSize,
};
