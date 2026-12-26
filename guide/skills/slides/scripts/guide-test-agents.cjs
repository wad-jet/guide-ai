#!/usr/bin/env node
'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { validateDeckHtml } = require('./qa.cjs');

const KNOWN_FILES = ['designer.html', 'designer.baseline', 'charts.svg', 'images.svg'];
const DEFAULT_DIR = path.resolve(process.cwd(), '.slides/.server/guide-test-agents');

const FIXTURE_HTML = [
  '<section>',
  '  <h2>Продажи по кварталам</h2>',
  '  <p>Q1 — 12, Q2 — 18, Q3 — 15, Q4 — 24.</p>',
  '  <ul>',
  '    <li>Лучший квартал — Q4 (24).</li>',
  '    <li>Минимум — Q1 (12).</li>',
  '  </ul>',
  '</section>',
  '<section>',
  '  <h2>Что дальше</h2>',
  '  <p>Проверить оформление &amp; сохранить смысл.</p>',
  '  <ul>',
  '    <li>Не менять текст и числа.</li>',
  '    <li>Не менять порядок слайдов.</li>',
  '  </ul>',
  '</section>',
].join('\n');

const NAMED_ENTITIES = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: '\u00a0',
  mdash: '\u2014',
  ndash: '\u2013',
  laquo: '\u00ab',
  raquo: '\u00bb',
  hellip: '\u2026',
};

const SLIDE_RE = /<section(?:\s[^>]*)?>[\s\S]*?<\/section>/g;
const TAG_RE = /<[^>]*>/g;
const ENTITY_RE = /&(?:#(\d+)|#x([0-9a-fA-F]+)|([a-zA-Z][a-zA-Z0-9]*));/g;
const NON_WORD_RE = /[^\p{L}\p{N}\s]+/gu;
const SPACE_RE = /\s+/g;

class CliError extends Error {
  constructor(code) {
    super(code);
    this.code = code;
  }
}

function fail(code) {
  throw new CliError(code);
}

function isPlainObject(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function parseCli(argv, env = process.env) {
  let flagDir;
  let stdin = false;
  const positional = [];

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--stdin') {
      stdin = true;
      continue;
    }
    if (arg === '--dir') {
      const value = argv[i + 1];
      if (value === undefined || value === '' || value.startsWith('-')) fail('USAGE');
      flagDir = value;
      i += 1;
      continue;
    }
    if (arg.startsWith('-')) fail('USAGE');
    positional.push(arg);
  }

  const dir = resolveDir(flagDir, env);
  return { dir, stdin, positional };
}

function resolveDir(flagDir, env = process.env) {
  const dir = env.GUIDE_TEST_AGENTS_DIR || flagDir || DEFAULT_DIR;
  return path.resolve(dir);
}

function sha256(text) {
  return crypto.createHash('sha256').update(text, 'utf8').digest('hex');
}

function codePointOr(code, fallback) {
  if (!Number.isInteger(code) || code < 0 || code > 0x10ffff) return fallback;
  try {
    return String.fromCodePoint(code);
  } catch {
    return fallback;
  }
}

function decodeEntities(text) {
  return text.replace(ENTITY_RE, (whole, dec, hex, name) => {
    if (dec !== undefined) return codePointOr(Number(dec), whole);
    if (hex !== undefined) return codePointOr(parseInt(hex, 16), whole);
    if (Object.prototype.hasOwnProperty.call(NAMED_ENTITIES, name)) {
      return NAMED_ENTITIES[name];
    }
    return whole;
  });
}

function normalizeText(fragment) {
  return decodeEntities(String(fragment).replace(TAG_RE, ' '))
    .toLowerCase()
    .replace(NON_WORD_RE, ' ')
    .replace(SPACE_RE, ' ')
    .trim();
}

function extractSlideTexts(html) {
  const matches = String(html).match(SLIDE_RE) || [];
  return matches.map(normalizeText);
}

function removeKnownFiles(dir) {
  for (const name of KNOWN_FILES) {
    try {
      fs.unlinkSync(path.join(dir, name));
    } catch (err) {
      if (!err || err.code !== 'ENOENT') throw err;
    }
  }
}

function prep(dir) {
  fs.mkdirSync(dir, { recursive: true });
  removeKnownFiles(dir);
  const deck = path.join(dir, 'designer.html');
  const baselinePath = path.join(dir, 'designer.baseline');
  const html = FIXTURE_HTML;
  const baseline = {
    hash: sha256(html),
    slides: extractSlideTexts(html),
  };
  fs.writeFileSync(deck, html, 'utf8');
  fs.writeFileSync(baselinePath, JSON.stringify(baseline) + '\n', 'utf8');
  return {
    ok: true,
    dir,
    deck,
    charts: path.join(dir, 'charts.svg'),
    images: path.join(dir, 'images.svg'),
  };
}

function cleanup(dir) {
  removeKnownFiles(dir);
  try {
    fs.rmdirSync(dir);
  } catch (err) {
    if (!err || !['ENOENT', 'ENOTEMPTY', 'EEXIST'].includes(err.code)) throw err;
  }
  return { ok: true };
}

function isValidBaseline(value) {
  if (!isPlainObject(value)) return false;
  if (typeof value.hash !== 'string' || !/^[0-9a-f]{64}$/.test(value.hash)) return false;
  if (!Array.isArray(value.slides)) return false;
  return value.slides.every((slide) => typeof slide === 'string');
}

function readBaseline(file) {
  let raw;
  try {
    raw = fs.readFileSync(file, 'utf8');
  } catch {
    return null;
  }
  let data;
  try {
    data = JSON.parse(raw);
  } catch {
    return null;
  }
  return isValidBaseline(data) ? data : null;
}

function checkDesigner(dir) {
  const deckPath = path.join(dir, 'designer.html');
  const baselinePath = path.join(dir, 'designer.baseline');

  let html;
  try {
    html = fs.readFileSync(deckPath, 'utf8');
  } catch {
    return { ok: false, reason: 'missing_file' };
  }

  const baseline = readBaseline(baselinePath);
  if (!baseline) return { ok: false, reason: 'missing_baseline' };

  const validation = validateDeckHtml(html);
  if (!validation.ok) return { ok: false, reason: validation.reason };

  if (sha256(html) === baseline.hash) return { ok: false, reason: 'unchanged' };

  const slides = extractSlideTexts(html);
  if (slides.length !== baseline.slides.length) {
    return { ok: false, reason: 'slide_count_changed' };
  }
  for (let i = 0; i < slides.length; i += 1) {
    if (slides[i] !== baseline.slides[i]) {
      return { ok: false, reason: 'slide_content_changed' };
    }
  }
  return { ok: true, changed: true };
}

function checkSvgFragment(input) {
  const raw = typeof input === 'string' ? input.trim() : '';
  if (raw === '') return { ok: false, reason: 'not_svg_fragment' };
  if (!raw.startsWith('<svg') || !raw.endsWith('</svg>')) {
    return { ok: false, reason: 'not_svg_fragment' };
  }

  const openings = raw.match(/<svg(?=[\s>])/g);
  if ((openings ? openings.length : 0) > 1) {
    return { ok: false, reason: 'multiple_svg' };
  }

  const gt = raw.indexOf('>');
  const openTag = gt === -1 ? raw : raw.slice(0, gt);
  const viewBox = /\bviewBox="([^"]*)"/.exec(openTag);
  if (!viewBox || viewBox[1].trim() === '') {
    return { ok: false, reason: 'missing_viewbox' };
  }

  const validation = validateDeckHtml(`<section>${raw}</section>`);
  if (!validation.ok) return { ok: false, reason: validation.reason };
  return { ok: true };
}

function checkSvgCommand(rest, stdin) {
  let input;
  try {
    input = stdin ? fs.readFileSync(0, 'utf8') : fs.readFileSync(rest[0], 'utf8');
  } catch {
    return { ok: false, reason: 'read_error' };
  }
  return checkSvgFragment(input);
}

function toResult(result) {
  return { code: result.ok ? 0 : 1, out: result };
}

function run(argv, env = process.env) {
  const { dir, stdin, positional } = parseCli(argv, env);
  const [command, ...rest] = positional;

  if (command === 'prep') {
    if (rest.length !== 0 || stdin) fail('USAGE');
    return { code: 0, out: prep(dir) };
  }
  if (command === 'check-designer') {
    if (rest.length !== 0 || stdin) fail('USAGE');
    return toResult(checkDesigner(dir));
  }
  if (command === 'check-svg') {
    if (stdin ? rest.length !== 0 : rest.length !== 1) fail('USAGE');
    return toResult(checkSvgCommand(rest, stdin));
  }
  if (command === 'cleanup') {
    if (rest.length !== 0 || stdin) fail('USAGE');
    return { code: 0, out: cleanup(dir) };
  }
  fail('USAGE');
}

function main() {
  try {
    const { code, out } = run(process.argv.slice(2));
    process.stdout.write(JSON.stringify(out) + '\n');
    process.exitCode = code;
  } catch (err) {
    const code = err instanceof CliError ? err.code : 'IO_ERROR';
    process.stderr.write(JSON.stringify({ error: code }) + '\n');
    process.exitCode = 1;
  }
}

main();
