'use strict';

const zlib = require('node:zlib');
const crypto = require('node:crypto');
const fs = require('node:fs');
const {
  validateDeckHtml,
  validateSvgFragment,
  decodeHtmlReferences,
} = require('./qa.cjs');
const { parsePngSize, renderSvgToPng } = require('./svg-render.cjs');

const MAX_PLAN_BYTES = 4 * 1024 * 1024;
const MAX_SLIDES = 1000;
const MAX_BLOCKS = 30;
const MAX_ITEMS = 50;
const MAX_STRING = 16000;
const MAX_SVG_BYTES = 256 * 1024;
const MAX_PPTX_BYTES = 20 * 1024 * 1024;
const MAX_IMAGE_BYTES = 5 * 1024 * 1024;
const MAX_PPTX_IMAGES = 100;
const MAX_MEDIA_BYTES = 12 * 1024 * 1024;
const TOTAL_RENDER_BUDGET_MS = 60000;

const NS_P = 'http://schemas.openxmlformats.org/presentationml/2006/main';
const NS_A = 'http://schemas.openxmlformats.org/drawingml/2006/main';
const NS_R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const NS_REL = 'http://schemas.openxmlformats.org/package/2006/relationships';
const NS_CT = 'http://schemas.openxmlformats.org/package/2006/content-types';

const REL_BASE = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/';
const CORE_REL = 'http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties';
const REL_TYPES = {
  officeDocument: `${REL_BASE}officeDocument`,
  extendedProperties: `${REL_BASE}extended-properties`,
  coreProperties: CORE_REL,
  slide: `${REL_BASE}slide`,
  slideMaster: `${REL_BASE}slideMaster`,
  slideLayout: `${REL_BASE}slideLayout`,
  notesMaster: `${REL_BASE}notesMaster`,
  notesSlide: `${REL_BASE}notesSlide`,
  theme: `${REL_BASE}theme`,
  presProps: `${REL_BASE}presProps`,
  viewProps: `${REL_BASE}viewProps`,
  tableStyles: `${REL_BASE}tableStyles`,
  image: `${REL_BASE}image`,
};
const ALLOWED_REL_TYPES = new Set(Object.values(REL_TYPES));

const CT_PREFIX = 'application/vnd.openxmlformats-officedocument';
const CONTENT_TYPES = {
  presentation: `${CT_PREFIX}.presentationml.presentation.main+xml`,
  slideMaster: `${CT_PREFIX}.presentationml.slideMaster+xml`,
  slideLayout: `${CT_PREFIX}.presentationml.slideLayout+xml`,
  slide: `${CT_PREFIX}.presentationml.slide+xml`,
  notesMaster: `${CT_PREFIX}.presentationml.notesMaster+xml`,
  notesSlide: `${CT_PREFIX}.presentationml.notesSlide+xml`,
  theme: `${CT_PREFIX}.theme+xml`,
  presProps: `${CT_PREFIX}.presentationml.presProps+xml`,
  viewProps: `${CT_PREFIX}.presentationml.viewProps+xml`,
  tableStyles: `${CT_PREFIX}.presentationml.tableStyles+xml`,
  core: 'application/vnd.openxmlformats-package.core-properties+xml',
  app: `${CT_PREFIX}.extended-properties+xml`,
};

const SLIDE_W = 12192000;
const SLIDE_H = 6858000;
const MARGIN_X = 548640;
const MARGIN_Y = 457200;
const CONTENT_W = SLIDE_W - 2 * MARGIN_X;
const MAX_VISUAL_H = Math.round((SLIDE_H - 2 * MARGIN_Y) * 0.6);
const GAP = 137160;
const TEXT_INSET_X = 91440;
const MIN_FONT_SZ = 1200;
const EMU_PER_PT = 12700;
const PALETTE = {
  accent: '2563EB',
  text: '111827',
  muted: '6B7280',
  card: 'F8FAFC',
  border: 'E2E8F0',
  white: 'FFFFFF',
};

const SLIDE_KINDS = new Set(['content', 'group-intro']);
const BLOCK_TYPES = new Set([
  'paragraph',
  'bullets',
  'stats',
  'bars',
  'pros-cons',
  'steps',
  'visual',
]);

const TRUNCATED_SUFFIX = ' … (сокращено)';
const BLOCK_STUB_TEXT = '… (сокращено)';
const CONTINUATION_TITLE = 'Продолжение в исходной колоде';
const VISUAL_DEFAULT_LABEL = 'Иллюстрация';
const PROS_DEFAULT_TITLE = 'За';
const CONS_DEFAULT_TITLE = 'Против';

const BLOCK_TAGS = new Set(['h1', 'h2', 'h4', 'p', 'ul', 'ol', 'div', 'section', 'svg']);

class PptxError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'PptxError';
    this.code = code;
  }
}

// ---------------------------------------------------------------------------
// validatePlan

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function isNonEmptyString(value) {
  return typeof value === 'string' && value.trim() !== '';
}

function checkStringField(value) {
  if (!isNonEmptyString(value)) return { ok: false, reason: 'invalid_block_field' };
  if (value.length > MAX_STRING) return { ok: false, reason: 'string_too_long' };
  return { ok: true };
}

function checkStringList(items) {
  if (!Array.isArray(items)) return { ok: false, reason: 'invalid_block_field' };
  if (items.length === 0) return { ok: false, reason: 'invalid_block_field' };
  if (items.length > MAX_ITEMS) return { ok: false, reason: 'too_many_items' };
  for (const item of items) {
    const res = checkStringField(item);
    if (!res.ok) return res;
  }
  return { ok: true };
}

function checkListItems(items, fields) {
  if (!Array.isArray(items)) return { ok: false, reason: 'invalid_block_field' };
  if (items.length === 0) return { ok: false, reason: 'invalid_block_field' };
  if (items.length > MAX_ITEMS) return { ok: false, reason: 'too_many_items' };
  for (const item of items) {
    if (!isPlainObject(item)) return { ok: false, reason: 'invalid_block_field' };
    for (const field of fields) {
      const res = checkStringField(item[field]);
      if (!res.ok) return res;
    }
  }
  return { ok: true };
}

function hasOnlyFinitePercent(percent) {
  return typeof percent === 'number' && Number.isFinite(percent) && percent >= 0 && percent <= 100;
}

function checkBlock(block) {
  if (!isPlainObject(block)) return { ok: false, reason: 'invalid_block' };
  if (!BLOCK_TYPES.has(block.type)) return { ok: false, reason: 'invalid_block_type' };

  switch (block.type) {
    case 'paragraph':
      return checkStringField(block.text);
    case 'visual': {
      const labelRes = checkStringField(block.label);
      if (!labelRes.ok) return labelRes;
      if (block.svg !== undefined) {
        if (typeof block.svg !== 'string') return { ok: false, reason: 'invalid_block_field' };
        if (Buffer.byteLength(block.svg, 'utf8') > MAX_SVG_BYTES) {
          return { ok: false, reason: 'string_too_long' };
        }
        if (!validateSvgFragment(block.svg).ok) {
          return { ok: false, reason: 'invalid_block_field' };
        }
      }
      return { ok: true };
    }
    case 'bullets': {
      if (block.ordered !== undefined && typeof block.ordered !== 'boolean') {
        return { ok: false, reason: 'invalid_block_field' };
      }
      return checkStringList(block.items);
    }
    case 'stats':
      return checkListItems(block.items, ['value', 'label']);
    case 'bars': {
      if (!Array.isArray(block.items)) return { ok: false, reason: 'invalid_block_field' };
      if (block.items.length === 0) return { ok: false, reason: 'invalid_block_field' };
      if (block.items.length > MAX_ITEMS) return { ok: false, reason: 'too_many_items' };
      for (const item of block.items) {
        if (!isPlainObject(item)) return { ok: false, reason: 'invalid_block_field' };
        for (const field of ['label', 'value']) {
          const res = checkStringField(item[field]);
          if (!res.ok) return res;
        }
        if (!hasOnlyFinitePercent(item.percent)) {
          return { ok: false, reason: 'invalid_block_field' };
        }
      }
      return { ok: true };
    }
    case 'steps':
      return checkListItems(block.items, ['num', 'text']);
    case 'pros-cons': {
      for (const key of ['pros', 'cons']) {
        const column = block[key];
        if (!isPlainObject(column)) return { ok: false, reason: 'invalid_block_field' };
        const titleRes = checkStringField(column.title);
        if (!titleRes.ok) return titleRes;
        const itemsRes = checkStringList(column.items);
        if (!itemsRes.ok) return itemsRes;
      }
      return { ok: true };
    }
    default:
      return { ok: false, reason: 'invalid_block_type' };
  }
}

function checkBlocks(blocks) {
  if (!Array.isArray(blocks)) return { ok: false, reason: 'invalid_block' };
  if (blocks.length > MAX_BLOCKS) return { ok: false, reason: 'too_many_blocks' };
  for (const block of blocks) {
    const res = checkBlock(block);
    if (!res.ok) return res;
  }
  return { ok: true };
}

function checkSlide(slide) {
  if (!isPlainObject(slide)) return { ok: false, reason: 'invalid_slide' };
  if (slide.kind !== undefined && !SLIDE_KINDS.has(slide.kind)) {
    return { ok: false, reason: 'invalid_kind' };
  }
  if (typeof slide.title !== 'string') return { ok: false, reason: 'invalid_title' };
  if (slide.title.trim() === '') return { ok: false, reason: 'empty_title' };
  if (slide.title.length > MAX_STRING) return { ok: false, reason: 'string_too_long' };
  for (const key of ['lead', 'note', 'notes']) {
    const value = slide[key];
    if (value === undefined) continue;
    if (!isNonEmptyString(value)) return { ok: false, reason: 'invalid_optional_string' };
    if (value.length > MAX_STRING) return { ok: false, reason: 'string_too_long' };
  }
  if (slide.blocks !== undefined) {
    const res = checkBlocks(slide.blocks);
    if (!res.ok) return res;
  }
  return { ok: true };
}

function validatePlan(plan) {
  if (!isPlainObject(plan)) return { ok: false, reason: 'not_object' };
  if (plan.version !== 1) return { ok: false, reason: 'invalid_version' };
  if (!Array.isArray(plan.slides) || plan.slides.length === 0) {
    return { ok: false, reason: 'invalid_slides' };
  }
  if (plan.slides.length > MAX_SLIDES) return { ok: false, reason: 'too_many_slides' };
  for (const slide of plan.slides) {
    const res = checkSlide(slide);
    if (!res.ok) return res;
  }
  let serialized;
  try {
    serialized = JSON.stringify(plan);
  } catch {
    return { ok: false, reason: 'not_object' };
  }
  if (typeof serialized !== 'string') return { ok: false, reason: 'not_object' };
  if (Buffer.byteLength(serialized, 'utf8') > MAX_PLAN_BYTES) {
    return { ok: false, reason: 'plan_too_large' };
  }
  return { ok: true };
}

// ---------------------------------------------------------------------------
// HTML scanner and DOM tree (only runs after validateDeckHtml)

function decodeEntities(text) {
  if (typeof text !== 'string' || text.indexOf('&') === -1) return text;
  return text.replace(/&(#[xX][0-9a-fA-F]+|#\d+|amp|lt|gt|quot|apos|nbsp);/g, (whole, body) => {
    if (body[0] === '#') {
      const hex = body[1] === 'x' || body[1] === 'X';
      const code = hex ? parseInt(body.slice(2), 16) : parseInt(body.slice(1), 10);
      if (!Number.isInteger(code) || code <= 0 || code > 0x10ffff) return whole;
      if (code >= 0xd800 && code <= 0xdfff) return whole;
      try {
        return String.fromCodePoint(code);
      } catch {
        return whole;
      }
    }
    switch (body) {
      case 'amp':
        return '&';
      case 'lt':
        return '<';
      case 'gt':
        return '>';
      case 'quot':
        return '"';
      case 'apos':
        return "'";
      case 'nbsp':
        return ' ';
      default:
        return whole;
    }
  });
}

function collapseText(value) {
  return String(value).replace(/\s+/g, ' ').trim();
}

function parseAttrs(raw) {
  const attrs = new Map();
  const re = /([A-Za-z][A-Za-z0-9-]*)\s*=\s*"([^"]*)"/g;
  let match = re.exec(raw);
  while (match) {
    attrs.set(match[1], match[2]);
    match = re.exec(raw);
  }
  return attrs;
}

function parseHtmlTree(html) {
  const root = { type: 'root', children: [] };
  const stack = [root];
  const pushText = (value) => {
    if (value === '') return;
    stack[stack.length - 1].children.push({ type: 'text', value });
  };
  let i = 0;
  while (i < html.length) {
    const lt = html.indexOf('<', i);
    if (lt === -1) {
      pushText(html.slice(i));
      break;
    }
    if (lt > i) pushText(html.slice(i, lt));
    if (html.startsWith('<!--', lt)) {
      const end = html.indexOf('-->', lt + 4);
      i = end === -1 ? html.length : end + 3;
      continue;
    }
    const rest = html.slice(lt);
    const closeMatch = /^<\/([A-Za-z][A-Za-z0-9-]*)([^<>]*)>/.exec(rest);
    if (closeMatch) {
      const tag = closeMatch[1];
      for (let k = stack.length - 1; k > 0; k -= 1) {
        if (stack[k].tag === tag) {
          stack.length = k;
          break;
        }
      }
      i = lt + closeMatch[0].length;
      continue;
    }
    const openMatch = /^<([A-Za-z][A-Za-z0-9-]*)([^<>]*)>/.exec(rest);
    if (!openMatch) {
      i = lt + 1;
      continue;
    }
    const tag = openMatch[1];
    const rawAttrs = openMatch[2];
    const selfClosing = /\/\s*$/.test(rawAttrs);
    const attrsRaw = selfClosing ? rawAttrs.replace(/\/\s*$/, '') : rawAttrs;
    const node = { type: 'element', tag, attrs: parseAttrs(attrsRaw), children: [] };
    stack[stack.length - 1].children.push(node);
    if (!selfClosing) stack.push(node);
    i = lt + openMatch[0].length;
  }
  return root;
}

function serializeSvgNode(node) {
  const attrs = [];
  for (const [name, raw] of node.attrs) {
    attrs.push(` ${name}="${escapeXmlAttr(decodeHtmlReferences(raw))}"`);
  }
  const open = `<${node.tag}${attrs.join('')}`;
  if (node.tag !== 'svg' && node.children.length === 0) return `${open}/>`;
  let inner = '';
  for (const child of node.children) {
    if (child.type === 'text') {
      inner += escapeXmlText(decodeHtmlReferences(child.value));
    } else if (child.type === 'element') {
      inner += serializeSvgNode(child);
    }
  }
  return `${open}>${inner}</${node.tag}>`;
}

function textContent(node) {
  if (!node) return '';
  if (node.type === 'text') return decodeEntities(node.value);
  if (node.type === 'root') return '';
  if (node.tag === 'svg') return '';
  let out = '';
  for (const child of node.children) out += textContent(child);
  return out;
}

function classTokens(element) {
  const raw = element.attrs.get('class');
  if (typeof raw !== 'string') return [];
  return raw.trim().split(/\s+/).filter((token) => token !== '');
}

function elementText(element) {
  return collapseText(textContent(element));
}

function findFirstOutsideSvg(node, predicate) {
  for (const child of node.children) {
    if (child.type !== 'element') continue;
    if (child.tag === 'svg') continue;
    if (predicate(child)) return child;
    const found = findFirstOutsideSvg(child, predicate);
    if (found) return found;
  }
  return null;
}

function findFirstElement(node, predicate) {
  for (const child of node.children) {
    if (child.type !== 'element') continue;
    if (predicate(child)) return child;
    const found = findFirstElement(child, predicate);
    if (found) return found;
  }
  return null;
}

function findFirstByClass(node, className) {
  return findFirstElement(node, (element) => classTokens(element).includes(className));
}

function collectDescendantsByClass(node, className) {
  const out = [];
  const visit = (current) => {
    for (const child of current.children) {
      if (child.type !== 'element') continue;
      if (child.tag === 'svg') continue;
      if (classTokens(child).includes(className)) {
        out.push(child);
        continue;
      }
      visit(child);
    }
  };
  visit(node);
  return out;
}

function collectItemsByTag(node, tag) {
  const out = [];
  const visit = (current) => {
    for (const child of current.children) {
      if (child.type !== 'element') continue;
      if (child.tag === 'svg') continue;
      if (child.tag === tag) {
        const text = elementText(child);
        if (text !== '') out.push(text);
        continue;
      }
      visit(child);
    }
  };
  visit(node);
  return out;
}

// ---------------------------------------------------------------------------
// deckHtmlToPlan

function extractVisualLabel(svgNode) {
  const aria = svgNode.attrs.get('aria-label');
  if (typeof aria === 'string') {
    const label = collapseText(decodeEntities(aria));
    if (label !== '') return label;
  }
  const titleNode = findFirstElement(svgNode, (element) => element.tag === 'title');
  if (titleNode) {
    const label = elementText(titleNode);
    if (label !== '') return label;
  }
  return VISUAL_DEFAULT_LABEL;
}

function parseStatNode(statNode) {
  const numNode = findFirstOutsideSvg(statNode, (element) => classTokens(element).includes('stat-num'));
  const labelNode = findFirstOutsideSvg(statNode, (element) => classTokens(element).includes('stat-label'));
  if (!numNode || !labelNode) return null;
  const value = elementText(numNode);
  const label = elementText(labelNode);
  if (value === '' || label === '') return null;
  return { value, label };
}

function parseStatsBlock(container) {
  const items = [];
  for (const statNode of collectDescendantsByClass(container, 'stat')) {
    const item = parseStatNode(statNode);
    if (item) items.push(item);
  }
  if (items.length === 0) return null;
  return { type: 'stats', items };
}

function parseBarRow(barRow) {
  const labelNode = findFirstOutsideSvg(barRow, (element) => classTokens(element).includes('bar-label'));
  const valueNode = findFirstOutsideSvg(barRow, (element) => classTokens(element).includes('bar-value'));
  const fillNode = findFirstOutsideSvg(barRow, (element) => classTokens(element).includes('bar-fill'));
  if (!labelNode || !valueNode) return null;
  const label = elementText(labelNode);
  const value = elementText(valueNode);
  if (label === '' || value === '') return null;
  let percent = 0;
  if (fillNode) {
    const style = fillNode.attrs.get('style');
    if (typeof style === 'string') {
      const match = /^width:\s*(\d{1,3})%$/.exec(style);
      if (match) {
        const parsed = Number(match[1]);
        if (Number.isInteger(parsed) && parsed >= 0 && parsed <= 100) percent = parsed;
      }
    }
  }
  return { label, value, percent };
}

function parseBarsBlock(container) {
  const items = [];
  for (const rowNode of collectDescendantsByClass(container, 'bar-row')) {
    const item = parseBarRow(rowNode);
    if (item) items.push(item);
  }
  if (items.length === 0) return null;
  return { type: 'bars', items };
}

function parseStepNode(stepNode) {
  const numNode = findFirstOutsideSvg(stepNode, (element) => classTokens(element).includes('step-num'));
  const textNode = findFirstOutsideSvg(stepNode, (element) => classTokens(element).includes('step-text'));
  if (!numNode || !textNode) return null;
  const num = elementText(numNode);
  const text = elementText(textNode);
  if (num === '' || text === '') return null;
  return { num, text };
}

function parseStepsBlock(container) {
  const items = [];
  for (const stepNode of collectDescendantsByClass(container, 'step')) {
    const item = parseStepNode(stepNode);
    if (item) items.push(item);
  }
  if (items.length === 0) return null;
  return { type: 'steps', items };
}

function parseColumn(columnNode, defaultTitle) {
  if (!columnNode) return null;
  const titleNode = findFirstOutsideSvg(columnNode, (element) => element.tag === 'h4');
  const rawTitle = titleNode ? elementText(titleNode) : '';
  const title = rawTitle !== '' ? rawTitle : defaultTitle;
  const items = collectItemsByTag(columnNode, 'li');
  return { title, items };
}

function emitProsCons(container, ctx) {
  const prosNode = findFirstByClass(container, 'pros');
  const consNode = findFirstByClass(container, 'cons');
  const pros = parseColumn(prosNode, PROS_DEFAULT_TITLE);
  const cons = parseColumn(consNode, CONS_DEFAULT_TITLE);
  if (pros && cons && pros.items.length > 0 && cons.items.length > 0) {
    ctx.blocks.push({
      type: 'pros-cons',
      pros: { title: pros.title, items: pros.items },
      cons: { title: cons.title, items: cons.items },
    });
    return;
  }
  for (const column of [pros, cons]) {
    if (column && column.items.length > 0) {
      ctx.blocks.push({ type: 'bullets', ordered: false, items: column.items });
    }
  }
}

function parseDiv(node, ctx) {
  const classes = classTokens(node);
  if (classes.includes('stats')) {
    const block = parseStatsBlock(node);
    if (block) ctx.blocks.push(block);
    return;
  }
  if (classes.includes('bars')) {
    const block = parseBarsBlock(node);
    if (block) ctx.blocks.push(block);
    return;
  }
  if (classes.includes('steps')) {
    const block = parseStepsBlock(node);
    if (block) ctx.blocks.push(block);
    return;
  }
  if (classes.includes('pros-cons')) {
    emitProsCons(node, ctx);
    return;
  }
  if (classes.includes('stat')) {
    const item = parseStatNode(node);
    if (item) ctx.blocks.push({ type: 'stats', items: [item] });
    return;
  }
  if (classes.includes('bar-row')) {
    const item = parseBarRow(node);
    if (item) ctx.blocks.push({ type: 'bars', items: [item] });
    return;
  }
  if (classes.includes('step')) {
    const item = parseStepNode(node);
    if (item) ctx.blocks.push({ type: 'steps', items: [item] });
    return;
  }
  if (classes.includes('pros') || classes.includes('cons')) {
    const isPros = classes.includes('pros');
    const column = parseColumn(node, isPros ? PROS_DEFAULT_TITLE : CONS_DEFAULT_TITLE);
    if (column && column.items.length > 0) {
      ctx.blocks.push({ type: 'bullets', ordered: false, items: column.items });
    }
    return;
  }
  walkNodes(node.children, ctx);
}

function handleBlockElement(node, ctx) {
  switch (node.tag) {
    case 'p': {
      const text = elementText(node);
      if (text === '') return;
      const classes = classTokens(node);
      if (classes.includes('lead') && ctx.lead === null) {
        ctx.lead = text;
        return;
      }
      if (classes.includes('note') && ctx.note === null) {
        ctx.note = text;
        return;
      }
      ctx.blocks.push({ type: 'paragraph', text });
      return;
    }
    case 'h1':
    case 'h2':
    case 'h4': {
      const text = elementText(node);
      if (text !== '') ctx.blocks.push({ type: 'paragraph', text });
      return;
    }
    case 'ul':
    case 'ol': {
      const items = collectItemsByTag(node, 'li');
      if (items.length > 0) {
        ctx.blocks.push({ type: 'bullets', ordered: node.tag === 'ol', items });
      }
      return;
    }
    case 'div':
      parseDiv(node, ctx);
      return;
    case 'svg': {
      const block = { type: 'visual', label: extractVisualLabel(node) };
      try {
        block.svg = serializeSvgNode(node);
      } catch {
        // Unexpected serialization failure degrades to a label-only visual block.
      }
      ctx.blocks.push(block);
      return;
    }
    default:
      walkNodes(node.children, ctx);
  }
}

function walkNodes(nodes, ctx) {
  let buffer = '';
  const flushParagraph = () => {
    const text = collapseText(buffer);
    buffer = '';
    if (text !== '') ctx.blocks.push({ type: 'paragraph', text });
  };
  for (const node of nodes) {
    if (node.type === 'text') {
      buffer += decodeEntities(node.value);
      continue;
    }
    if (node.type !== 'element') continue;
    if (node === ctx.titleElement) continue;
    if (!BLOCK_TAGS.has(node.tag)) {
      // Inline tags (strong/em/code) and unknown tags are flattened into text.
      buffer += textContent(node);
      continue;
    }
    flushParagraph();
    handleBlockElement(node, ctx);
  }
  flushParagraph();
}

function sectionToSlide(section, index) {
  const kind = classTokens(section).includes('group-intro') ? 'group-intro' : 'content';
  const titleElement = findFirstOutsideSvg(
    section,
    (element) => element.tag === 'h1' || element.tag === 'h2'
  );
  let title = titleElement ? elementText(titleElement) : '';
  if (title === '') title = `Слайд ${index}`;
  const ctx = { titleElement, lead: null, note: null, blocks: [] };
  walkNodes(section.children, ctx);
  const slide = { kind, title };
  if (ctx.lead !== null) slide.lead = ctx.lead;
  slide.blocks = ctx.blocks;
  if (ctx.note !== null) slide.note = ctx.note;
  return slide;
}

function truncateBlockItems(block) {
  switch (block.type) {
    case 'bullets':
      if (block.items.length > MAX_ITEMS) {
        block.items = block.items.slice(0, MAX_ITEMS);
        block.items[MAX_ITEMS - 1] += TRUNCATED_SUFFIX;
      }
      break;
    case 'stats':
    case 'bars':
      if (block.items.length > MAX_ITEMS) {
        block.items = block.items.slice(0, MAX_ITEMS);
        block.items[MAX_ITEMS - 1].label += TRUNCATED_SUFFIX;
      }
      break;
    case 'steps':
      if (block.items.length > MAX_ITEMS) {
        block.items = block.items.slice(0, MAX_ITEMS);
        block.items[MAX_ITEMS - 1].text += TRUNCATED_SUFFIX;
      }
      break;
    case 'pros-cons':
      for (const key of ['pros', 'cons']) {
        const column = block[key];
        if (column.items.length > MAX_ITEMS) {
          column.items = column.items.slice(0, MAX_ITEMS);
          column.items[MAX_ITEMS - 1] += TRUNCATED_SUFFIX;
        }
      }
      break;
    default:
      break;
  }
}

function truncatePlan(plan) {
  for (const slide of plan.slides) {
    if (slide.blocks.length > MAX_BLOCKS) {
      slide.blocks = slide.blocks.slice(0, MAX_BLOCKS - 1);
      slide.blocks.push({ type: 'paragraph', text: BLOCK_STUB_TEXT });
    }
    for (const block of slide.blocks) truncateBlockItems(block);
  }
}

function trimString(value) {
  if (typeof value !== 'string') return value;
  if (value.length <= MAX_STRING) return value;
  return value.slice(0, MAX_STRING - 1) + '…';
}

function finalTrimStrings(plan) {
  for (const slide of plan.slides) {
    slide.title = trimString(slide.title);
    if (typeof slide.lead === 'string') slide.lead = trimString(slide.lead);
    if (typeof slide.note === 'string') slide.note = trimString(slide.note);
    if (typeof slide.notes === 'string') slide.notes = trimString(slide.notes);
    for (const block of slide.blocks) {
      switch (block.type) {
        case 'paragraph':
          block.text = trimString(block.text);
          break;
        case 'visual':
          block.label = trimString(block.label);
          // block.svg is intentionally left verbatim (MAX_SVG_BYTES, not MAX_STRING).
          break;
        case 'bullets':
          block.items = block.items.map(trimString);
          break;
        case 'stats':
          for (const item of block.items) {
            item.value = trimString(item.value);
            item.label = trimString(item.label);
          }
          break;
        case 'bars':
          for (const item of block.items) {
            item.label = trimString(item.label);
            item.value = trimString(item.value);
          }
          break;
        case 'steps':
          for (const item of block.items) {
            item.num = trimString(item.num);
            item.text = trimString(item.text);
          }
          break;
        case 'pros-cons':
          for (const key of ['pros', 'cons']) {
            const column = block[key];
            column.title = trimString(column.title);
            column.items = column.items.map(trimString);
          }
          break;
        default:
          break;
      }
    }
  }
}

function deckHtmlToPlan(html) {
  const validation = validateDeckHtml(html);
  if (!validation.ok) {
    throw new PptxError('INVALID_DECK', validation.reason);
  }
  const root = parseHtmlTree(html);
  const sections = root.children.filter(
    (node) => node.type === 'element' && node.tag === 'section'
  );
  const total = sections.length;
  const parsedCount = total > MAX_SLIDES ? MAX_SLIDES - 1 : total;
  const slides = [];
  for (let i = 0; i < parsedCount; i += 1) {
    slides.push(sectionToSlide(sections[i], i + 1));
  }
  if (total > MAX_SLIDES) {
    const skipped = total - (MAX_SLIDES - 1);
    slides.push({
      kind: 'content',
      title: CONTINUATION_TITLE,
      blocks: [
        {
          type: 'paragraph',
          text: `Ещё ${skipped} слайдов не вошло в экспорт`,
        },
      ],
    });
  }
  const plan = { version: 1, slides };
  truncatePlan(plan);
  finalTrimStrings(plan);
  return plan;
}

// ---------------------------------------------------------------------------
// planPreservesDraft

function pushString(list, value) {
  if (typeof value === 'string') list.push(value);
}

function pushStrings(list, values) {
  if (!Array.isArray(values)) return;
  for (const value of values) pushString(list, value);
}

function collectVisibleTexts(slide) {
  const texts = [];
  if (!slide || typeof slide !== 'object') return texts;
  pushString(texts, slide.title);
  pushString(texts, slide.lead);
  pushString(texts, slide.note);
  if (!Array.isArray(slide.blocks)) return texts;
  for (const block of slide.blocks) {
    if (!block || typeof block !== 'object') continue;
    switch (block.type) {
      case 'paragraph':
        pushString(texts, block.text);
        break;
      case 'bullets':
        pushStrings(texts, block.items);
        break;
      case 'stats':
        if (Array.isArray(block.items)) {
          for (const item of block.items) {
            if (!item || typeof item !== 'object') continue;
            pushString(texts, item.value);
            pushString(texts, item.label);
          }
        }
        break;
      case 'bars':
        if (Array.isArray(block.items)) {
          for (const item of block.items) {
            if (!item || typeof item !== 'object') continue;
            pushString(texts, item.label);
            pushString(texts, item.value);
          }
        }
        break;
      case 'pros-cons':
        for (const key of ['pros', 'cons']) {
          const column = block[key];
          if (!column || typeof column !== 'object') continue;
          pushString(texts, column.title);
          pushStrings(texts, column.items);
        }
        break;
      case 'steps':
        if (Array.isArray(block.items)) {
          for (const item of block.items) {
            if (!item || typeof item !== 'object') continue;
            pushString(texts, item.num);
            pushString(texts, item.text);
          }
        }
        break;
      case 'visual':
        pushString(texts, block.label);
        break;
      default:
        break;
    }
  }
  return texts;
}

function addToCounts(map, token) {
  map.set(token, (map.get(token) || 0) + 1);
}

function addSlideTokens(slide, numbers, words) {
  for (const text of collectVisibleTexts(slide)) {
    const numberMatches = text.match(/\d+(?:[.,]\d+)?/g) || [];
    for (const token of numberMatches) addToCounts(numbers, token);
    const wordMatches = text.toLowerCase().match(/[\p{L}]{4,}/gu) || [];
    for (const token of wordMatches) addToCounts(words, token);
  }
}

function numbersPreserved(draftNumbers, groupNumbers) {
  for (const [token, count] of draftNumbers) {
    if ((groupNumbers.get(token) || 0) < count) return false;
  }
  return true;
}

function wordCoverageOk(draftWords, groupWords) {
  let total = 0;
  let covered = 0;
  for (const [word, count] of draftWords) {
    total += count;
    covered += Math.min(count, groupWords.get(word) || 0);
  }
  if (total === 0) return true;
  return covered / total >= 0.5;
}

function collectSlideSvgMultiset(slide, target) {
  if (!slide || typeof slide !== 'object' || !Array.isArray(slide.blocks)) return target;
  for (const block of slide.blocks) {
    if (!block || typeof block !== 'object') continue;
    if (typeof block.svg === 'string') addToCounts(target, block.svg);
  }
  return target;
}

function collectSvgMultiset(plan) {
  const counts = new Map();
  if (!plan || !Array.isArray(plan.slides)) return counts;
  for (const slide of plan.slides) collectSlideSvgMultiset(slide, counts);
  return counts;
}

function multisetEqual(a, b) {
  if (a.size !== b.size) return false;
  for (const [key, count] of a) {
    if (b.get(key) !== count) return false;
  }
  return true;
}

function planPreservesDraft(draftPlan, candidatePlan) {
  const draftSlides =
    draftPlan && Array.isArray(draftPlan.slides) ? draftPlan.slides : [];
  const candidateSlides =
    candidatePlan && Array.isArray(candidatePlan.slides) ? candidatePlan.slides : [];
  if (candidateSlides.length < draftSlides.length) {
    return { ok: false, reason: 'slides_removed' };
  }
  let j = 0;
  for (let i = 0; i < draftSlides.length; i += 1) {
    const draftSlide = draftSlides[i];
    const maxLen = candidateSlides.length - j - (draftSlides.length - i - 1);
    const draftNumbers = new Map();
    const draftWords = new Map();
    addSlideTokens(draftSlide, draftNumbers, draftWords);
    const draftSvg = collectSlideSvgMultiset(draftSlide, new Map());
    const groupNumbers = new Map();
    const groupWords = new Map();
    const groupSvg = new Map();
    let groupLen = 0;
    let satisfied = false;
    let failure = 'word_coverage';
    while (groupLen < maxLen) {
      addSlideTokens(candidateSlides[j + groupLen], groupNumbers, groupWords);
      collectSlideSvgMultiset(candidateSlides[j + groupLen], groupSvg);
      groupLen += 1;
      if (!numbersPreserved(draftNumbers, groupNumbers)) {
        failure = 'numbers_missing';
        continue;
      }
      if (!wordCoverageOk(draftWords, groupWords)) {
        failure = 'word_coverage';
        continue;
      }
      if (!multisetEqual(groupSvg, draftSvg)) {
        failure = 'images_changed';
        continue;
      }
      satisfied = true;
      break;
    }
    if (!satisfied) return { ok: false, reason: failure };
    j += groupLen;
  }
  if (!multisetEqual(collectSvgMultiset(candidatePlan), collectSvgMultiset(draftPlan))) {
    return { ok: false, reason: 'images_changed' };
  }
  return { ok: true };
}

// ---------------------------------------------------------------------------
// XML escaping and minimal scanner

const XML_ILLEGAL_CHARS_RE = /[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g;

function sanitizeXmlString(value) {
  return String(value).replace(XML_ILLEGAL_CHARS_RE, '');
}

function escapeXmlText(value) {
  return sanitizeXmlString(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function escapeXmlAttr(value) {
  return escapeXmlText(value);
}

function isValidXmlEntities(text) {
  let i = 0;
  while (i < text.length) {
    if (text[i] !== '&') {
      i += 1;
      continue;
    }
    const semi = text.indexOf(';', i + 1);
    if (semi === -1) return false;
    const body = text.slice(i + 1, semi);
    if (/^(amp|lt|gt|quot|apos)$/.test(body)) {
      i = semi + 1;
      continue;
    }
    const numMatch = /^#(x[0-9A-Fa-f]+|[0-9]+)$/.exec(body);
    if (!numMatch) return false;
    const code = numMatch[1][0] === 'x' ? parseInt(numMatch[1].slice(1), 16) : parseInt(numMatch[1], 10);
    if (!Number.isInteger(code) || code <= 0 || code > 0x10ffff) return false;
    if (code >= 0xd800 && code <= 0xdfff) return false;
    if (code < 0x20 && code !== 0x09 && code !== 0x0a && code !== 0x0d) return false;
    i = semi + 1;
  }
  return true;
}

function decodeXmlEntities(text) {
  return text.replace(/&(#x[0-9A-Fa-f]+|#[0-9]+|amp|lt|gt|quot|apos);/g, (whole, body) => {
    switch (body) {
      case 'amp':
        return '&';
      case 'lt':
        return '<';
      case 'gt':
        return '>';
      case 'quot':
        return '"';
      case 'apos':
        return "'";
      default: {
        const code = body[1] === 'x' ? parseInt(body.slice(2), 16) : parseInt(body.slice(1), 10);
        try {
          return String.fromCodePoint(code);
        } catch {
          return whole;
        }
      }
    }
  });
}

function parseStartTagName(xml, start) {
  const match = /^[A-Za-z_][A-Za-z0-9_.:-]*/.exec(xml.slice(start));
  return match ? match[0] : null;
}

function parseXmlDocument(xml) {
  if (typeof xml !== 'string' || xml.length < 10) return null;
  if (!xml.startsWith('<?xml')) return null;
  const declEnd = xml.indexOf('?>', 5);
  if (declEnd === -1) return null;
  const decl = xml.slice(5, declEnd);
  if (!/\bversion\s*=\s*["']1\.[0-9]+["']/.test(decl)) return null;
  let pos = declEnd + 2;
  const len = xml.length;
  const holder = { name: '#root', attrs: {}, children: [] };
  const stack = [holder];
  let rootCount = 0;

  while (pos < len) {
    if (xml[pos] === '<') {
      if (xml.startsWith('<?', pos) || xml.startsWith('<!', pos)) return null;
      if (xml.startsWith('</', pos)) {
        const end = xml.indexOf('>', pos + 2);
        if (end === -1) return null;
        const name = xml.slice(pos + 2, end).trim();
        if (!/^[A-Za-z_][A-Za-z0-9_.:-]*$/.test(name)) return null;
        if (stack.length === 1) return null;
        const current = stack.pop();
        if (current.name !== name) return null;
        pos = end + 1;
        continue;
      }
      pos += 1;
      const name = parseStartTagName(xml, pos);
      if (!name) return null;
      pos += name.length;
      const attrs = {};
      let selfClosing = false;
      let closed = false;
      while (pos < len) {
        const wsStart = pos;
        while (pos < len && /\s/.test(xml[pos])) pos += 1;
        if (xml[pos] === '>') {
          closed = true;
          pos += 1;
          break;
        }
        if (xml.startsWith('/>', pos)) {
          selfClosing = true;
          closed = true;
          pos += 2;
          break;
        }
        if (pos === wsStart) return null;
        const attrMatch = /^([A-Za-z_][A-Za-z0-9_.:-]*)\s*=\s*/.exec(xml.slice(pos));
        if (!attrMatch) return null;
        const attrName = attrMatch[1];
        pos += attrMatch[0].length;
        const quote = xml[pos];
        if (quote !== '"' && quote !== "'") return null;
        pos += 1;
        const valueEnd = xml.indexOf(quote, pos);
        if (valueEnd === -1) return null;
        const rawValue = xml.slice(pos, valueEnd);
        if (rawValue.includes('<')) return null;
        if (!isValidXmlEntities(rawValue)) return null;
        if (Object.prototype.hasOwnProperty.call(attrs, attrName)) return null;
        attrs[attrName] = decodeXmlEntities(rawValue);
        pos = valueEnd + 1;
      }
      if (!closed) return null;
      const parent = stack[stack.length - 1];
      const node = { name, attrs, children: [], text: '' };
      if (parent === holder) {
        rootCount += 1;
        if (rootCount > 1) return null;
      }
      parent.children.push(node);
      if (!selfClosing) stack.push(node);
      continue;
    }
    const lt = xml.indexOf('<', pos);
    const end = lt === -1 ? len : lt;
    const raw = xml.slice(pos, end);
    if (stack.length === 1) {
      if (raw.trim() !== '') return null;
    } else {
      if (/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/.test(raw)) return null;
      if (!isValidXmlEntities(raw)) return null;
      stack[stack.length - 1].text += decodeXmlEntities(raw);
    }
    pos = end;
    if (lt === -1) break;
  }
  if (stack.length !== 1 || rootCount !== 1) return null;
  return holder.children[0];
}

function childElements(node, name) {
  if (!node) return [];
  return node.children.filter((child) => (name ? child.name === name : true));
}

function xmlFindElements(node, name, out = []) {
  if (!node) return out;
  for (const child of node.children) {
    if (child.name === name) out.push(child);
    xmlFindElements(child, name, out);
  }
  return out;
}

function xmlFindFirst(node, name) {
  const found = xmlFindElements(node, name, []);
  return found.length > 0 ? found[0] : null;
}

// ---------------------------------------------------------------------------
// ZIP writer and reader

function crc32(buf) {
  if (!crc32.table) {
    const table = new Uint32Array(256);
    for (let n = 0; n < 256; n += 1) {
      let c = n;
      for (let k = 0; k < 8; k += 1) {
        c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
      }
      table[n] = c >>> 0;
    }
    crc32.table = table;
  }
  let crc = 0xffffffff;
  for (let i = 0; i < buf.length; i += 1) {
    crc = crc32.table[(crc ^ buf[i]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function buildZip(entries) {
  const chunks = [];
  const central = [];
  let offset = 0;
  for (const [name, data] of entries) {
    const nameBuf = Buffer.from(name, 'ascii');
    const compressed = zlib.deflateRawSync(data);
    const crc = crc32(data);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0, 6);
    local.writeUInt16LE(8, 8);
    local.writeUInt16LE(0, 10);
    local.writeUInt16LE(0x0021, 12);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(compressed.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(nameBuf.length, 26);
    local.writeUInt16LE(0, 28);
    chunks.push(local, nameBuf, compressed);
    const cd = Buffer.alloc(46);
    cd.writeUInt32LE(0x02014b50, 0);
    cd.writeUInt16LE(20, 4);
    cd.writeUInt16LE(20, 6);
    cd.writeUInt16LE(0, 8);
    cd.writeUInt16LE(8, 10);
    cd.writeUInt16LE(0, 12);
    cd.writeUInt16LE(0x0021, 14);
    cd.writeUInt32LE(crc, 16);
    cd.writeUInt32LE(compressed.length, 20);
    cd.writeUInt32LE(data.length, 24);
    cd.writeUInt16LE(nameBuf.length, 28);
    cd.writeUInt16LE(0, 30);
    cd.writeUInt16LE(0, 32);
    cd.writeUInt16LE(0, 34);
    cd.writeUInt16LE(0, 36);
    cd.writeUInt32LE(0, 38);
    cd.writeUInt32LE(offset, 42);
    central.push(cd, nameBuf);
    offset += local.length + nameBuf.length + compressed.length;
  }
  const cdStart = offset;
  let cdSize = 0;
  for (const part of central) cdSize += part.length;
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(cdSize, 12);
  eocd.writeUInt32LE(cdStart, 16);
  eocd.writeUInt16LE(0, 20);
  return Buffer.concat([...chunks, ...central, eocd]);
}

function isValidPartName(buf) {
  if (!buf || buf.length === 0) return false;
  for (const byte of buf) {
    if (byte < 0x20 || byte >= 0x7f) return false;
  }
  const name = buf.toString('ascii');
  if (name.startsWith('/') || name.includes('\\')) return false;
  const segments = name.split('/');
  for (const segment of segments) {
    if (segment === '' || segment === '.' || segment === '..') return false;
  }
  return true;
}

function parseZip(buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length < 22) {
    return { ok: false, reason: 'invalid_zip' };
  }
  const minPos = Math.max(0, buffer.length - 65557);
  let eocd = -1;
  for (let i = buffer.length - 22; i >= minPos; i -= 1) {
    if (buffer.readUInt32LE(i) !== 0x06054b50) continue;
    const commentLen = buffer.readUInt16LE(i + 20);
    if (i + 22 + commentLen === buffer.length) {
      eocd = i;
      break;
    }
  }
  if (eocd === -1) return { ok: false, reason: 'invalid_zip' };
  const disk = buffer.readUInt16LE(eocd + 4);
  const cdDisk = buffer.readUInt16LE(eocd + 6);
  const countDisk = buffer.readUInt16LE(eocd + 8);
  const count = buffer.readUInt16LE(eocd + 10);
  const cdSize = buffer.readUInt32LE(eocd + 12);
  const cdOffset = buffer.readUInt32LE(eocd + 16);
  if (disk !== 0 || cdDisk !== 0 || countDisk !== count) {
    return { ok: false, reason: 'invalid_zip' };
  }
  if (cdOffset + cdSize > eocd) return { ok: false, reason: 'invalid_zip' };

  const entries = new Map();
  let p = cdOffset;
  const cdEnd = cdOffset + cdSize;
  for (let n = 0; n < count; n += 1) {
    if (p + 46 > cdEnd || buffer.readUInt32LE(p) !== 0x02014b50) {
      return { ok: false, reason: 'invalid_zip' };
    }
    const flags = buffer.readUInt16LE(p + 8);
    const method = buffer.readUInt16LE(p + 10);
    const crc = buffer.readUInt32LE(p + 16);
    const compSize = buffer.readUInt32LE(p + 20);
    const uncompSize = buffer.readUInt32LE(p + 24);
    const nameLen = buffer.readUInt16LE(p + 28);
    const extraLen = buffer.readUInt16LE(p + 30);
    const commentLen = buffer.readUInt16LE(p + 32);
    const localOffset = buffer.readUInt32LE(p + 42);
    if (p + 46 + nameLen + extraLen + commentLen > cdEnd) {
      return { ok: false, reason: 'invalid_zip' };
    }
    if (flags & 0x1) return { ok: false, reason: 'invalid_zip' };
    if (method !== 0 && method !== 8) return { ok: false, reason: 'invalid_zip' };
    const nameBuf = buffer.subarray(p + 46, p + 46 + nameLen);
    if (!isValidPartName(nameBuf)) return { ok: false, reason: 'invalid_zip' };
    const name = nameBuf.toString('ascii');
    if (entries.has(name)) return { ok: false, reason: 'invalid_zip' };
    if (localOffset + 30 > buffer.length) return { ok: false, reason: 'invalid_zip' };
    if (buffer.readUInt32LE(localOffset) !== 0x04034b50) {
      return { ok: false, reason: 'invalid_zip' };
    }
    const lFlags = buffer.readUInt16LE(localOffset + 6);
    const lMethod = buffer.readUInt16LE(localOffset + 8);
    const lNameLen = buffer.readUInt16LE(localOffset + 26);
    const lExtraLen = buffer.readUInt16LE(localOffset + 28);
    if (lFlags & 0x1) return { ok: false, reason: 'invalid_zip' };
    if (lMethod !== method) return { ok: false, reason: 'invalid_zip' };
    const lNameStart = localOffset + 30;
    if (lNameStart + lNameLen > buffer.length) return { ok: false, reason: 'invalid_zip' };
    if (!buffer.subarray(lNameStart, lNameStart + lNameLen).equals(nameBuf)) {
      return { ok: false, reason: 'invalid_zip' };
    }
    const dataStart = lNameStart + lNameLen + lExtraLen;
    if (dataStart + compSize > buffer.length) return { ok: false, reason: 'invalid_zip' };
    const raw = buffer.subarray(dataStart, dataStart + compSize);
    let data;
    try {
      data = method === 0 ? Buffer.from(raw) : zlib.inflateRawSync(raw);
    } catch {
      return { ok: false, reason: 'invalid_zip' };
    }
    if (data.length !== uncompSize) return { ok: false, reason: 'invalid_zip' };
    if (crc32(data) !== crc) return { ok: false, reason: 'crc_mismatch' };
    entries.set(name, data);
    p += 46 + nameLen + extraLen + commentLen;
  }
  if (p !== cdEnd) return { ok: false, reason: 'invalid_zip' };
  return { ok: true, entries };
}

// ---------------------------------------------------------------------------
// OOXML part builders

const XML_DECL = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>';

function buildRelsXml(rels) {
  const body = rels
    .map((rel) => {
      const mode = rel.mode ? ` TargetMode="${escapeXmlAttr(rel.mode)}"` : '';
      return `<Relationship Id="${escapeXmlAttr(rel.id)}" Type="${escapeXmlAttr(rel.type)}" Target="${escapeXmlAttr(rel.target)}"${mode}/>`;
    })
    .join('');
  return `${XML_DECL}<Relationships xmlns="${NS_REL}">${body}</Relationships>`;
}

function buildContentTypes(slideCount, hasNotes, notesIndexes, hasImages = false) {
  const items = [];
  items.push(
    '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>'
  );
  items.push('<Default Extension="xml" ContentType="application/xml"/>');
  if (hasImages) {
    items.push('<Default Extension="png" ContentType="image/png"/>');
  }
  const override = (partName, contentType) => {
    items.push(`<Override PartName="${partName}" ContentType="${contentType}"/>`);
  };
  override('/ppt/presentation.xml', CONTENT_TYPES.presentation);
  override('/ppt/slideMasters/slideMaster1.xml', CONTENT_TYPES.slideMaster);
  if (hasNotes) override('/ppt/notesMasters/notesMaster1.xml', CONTENT_TYPES.notesMaster);
  override('/ppt/slideLayouts/slideLayout1.xml', CONTENT_TYPES.slideLayout);
  override('/ppt/theme/theme1.xml', CONTENT_TYPES.theme);
  if (hasNotes) override('/ppt/theme/theme2.xml', CONTENT_TYPES.theme);
  override('/ppt/presProps.xml', CONTENT_TYPES.presProps);
  override('/ppt/viewProps.xml', CONTENT_TYPES.viewProps);
  override('/ppt/tableStyles.xml', CONTENT_TYPES.tableStyles);
  for (let i = 1; i <= slideCount; i += 1) {
    override(`/ppt/slides/slide${i}.xml`, CONTENT_TYPES.slide);
  }
  if (hasNotes) {
    for (const i of notesIndexes) {
      override(`/ppt/notesSlides/notesSlide${i}.xml`, CONTENT_TYPES.notesSlide);
    }
  }
  override('/docProps/core.xml', CONTENT_TYPES.core);
  override('/docProps/app.xml', CONTENT_TYPES.app);
  return `${XML_DECL}<Types xmlns="${NS_CT}">${items.join('')}</Types>`;
}

function buildCoreXml() {
  return (
    `${XML_DECL}<cp:coreProperties` +
    ' xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties"' +
    ' xmlns:dc="http://purl.org/dc/elements/1.1/"' +
    ' xmlns:dcterms="http://purl.org/dc/terms/"' +
    ' xmlns:dcmitype="http://purl.org/dc/dcmitype/"' +
    ' xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">' +
    '<dc:title>Презентация Guide</dc:title><dc:creator>Guide</dc:creator>' +
    '</cp:coreProperties>'
  );
}

function buildAppXml(slideCount) {
  return (
    `${XML_DECL}<Properties` +
    ' xmlns="http://schemas.openxmlformats.org/officeDocument/2006/extended-properties"' +
    ' xmlns:vt="http://schemas.openxmlformats.org/officeDocument/2006/docPropsVTypes">' +
    `<Application>Guide</Application><Slides>${slideCount}</Slides>` +
    '</Properties>'
  );
}

function buildPresPropsXml() {
  return `${XML_DECL}<p:presentationPr xmlns:a="${NS_A}" xmlns:r="${NS_R}" xmlns:p="${NS_P}"/>`;
}

function buildViewPropsXml() {
  return (
    `${XML_DECL}<p:viewPr xmlns:a="${NS_A}" xmlns:r="${NS_R}" xmlns:p="${NS_P}">` +
    '<p:normalViewPr><p:restoredLeft sz="15620"/><p:restoredTop sz="94660"/></p:normalViewPr>' +
    '<p:slideViewPr><p:cSldViewPr><p:cViewPr varScale="1">' +
    '<p:scale><a:sx n="100" d="100"/><a:sy n="100" d="100"/></p:scale>' +
    '<p:origin x="0" y="0"/></p:cViewPr></p:cSldViewPr></p:slideViewPr>' +
    '</p:viewPr>'
  );
}

function buildTableStylesXml() {
  return (
    `${XML_DECL}<a:tblStyleLst xmlns:a="${NS_A}" ` +
    'def="{5C22544A-7EE6-4342-B048-85BDC9FD1C3A}"/>'
  );
}

function buildThemeXml(name) {
  const clrSlots = [
    '<a:dk1><a:sysClr val="windowText" lastClr="000000"/></a:dk1>',
    '<a:lt1><a:sysClr val="window" lastClr="FFFFFF"/></a:lt1>',
    `<a:dk2><a:srgbClr val="${PALETTE.text}"/></a:dk2>`,
    `<a:lt2><a:srgbClr val="${PALETTE.card}"/></a:lt2>`,
    `<a:accent1><a:srgbClr val="${PALETTE.accent}"/></a:accent1>`,
    `<a:accent2><a:srgbClr val="${PALETTE.muted}"/></a:accent2>`,
    `<a:accent3><a:srgbClr val="${PALETTE.border}"/></a:accent3>`,
    '<a:accent4><a:srgbClr val="1D4ED8"/></a:accent4>',
    '<a:accent5><a:srgbClr val="3B82F6"/></a:accent5>',
    '<a:accent6><a:srgbClr val="94A3B8"/></a:accent6>',
    `<a:hlink><a:srgbClr val="${PALETTE.accent}"/></a:hlink>`,
    '<a:folHlink><a:srgbClr val="1D4ED8"/></a:folHlink>',
  ].join('');
  const font = (tag) =>
    `<a:${tag}><a:latin typeface="Calibri"/><a:ea typeface="Calibri"/><a:cs typeface="Calibri"/></a:${tag}>`;
  const solid = '<a:solidFill><a:schemeClr val="phClr"/></a:solidFill>';
  const line = (w) => `<a:ln w="${w}">${solid}</a:ln>`;
  const fillStyleLst = `<a:fillStyleLst>${solid}${solid}${solid}</a:fillStyleLst>`;
  const lnStyleLst = `<a:lnStyleLst>${line(9525)}${line(12700)}${line(19050)}</a:lnStyleLst>`;
  const effectStyleLst =
    '<a:effectStyleLst><a:effectStyle><a:effectLst/></a:effectStyle>' +
    '<a:effectStyle><a:effectLst/></a:effectStyle>' +
    '<a:effectStyle><a:effectLst/></a:effectStyle></a:effectStyleLst>';
  const bgFillStyleLst = `<a:bgFillStyleLst>${solid}${solid}${solid}</a:bgFillStyleLst>`;
  return (
    `${XML_DECL}<a:theme xmlns:a="${NS_A}" name="${escapeXmlAttr(name)}">` +
    '<a:themeElements>' +
    `<a:clrScheme name="Guide">${clrSlots}</a:clrScheme>` +
    `<a:fontScheme name="Guide">${font('majorFont')}${font('minorFont')}</a:fontScheme>` +
    `<a:fmtScheme name="Guide">${fillStyleLst}${lnStyleLst}${effectStyleLst}${bgFillStyleLst}</a:fmtScheme>` +
    '</a:themeElements></a:theme>'
  );
}

function groupShapeXml() {
  return (
    '<p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr>' +
    '<p:grpSpPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/>' +
    '<a:chOff x="0" y="0"/><a:chExt cx="0" cy="0"/></a:xfrm></p:grpSpPr>'
  );
}

function buildSlideMasterXml() {
  return (
    `${XML_DECL}<p:sldMaster xmlns:a="${NS_A}" xmlns:r="${NS_R}" xmlns:p="${NS_P}">` +
    '<p:cSld><p:bg><p:bgPr><a:solidFill><a:srgbClr val="FFFFFF"/></a:solidFill><a:effectLst/></p:bgPr></p:bg>' +
    `<p:spTree>${groupShapeXml()}</p:spTree></p:cSld>` +
    '<p:clrMap bg1="lt1" tx1="dk1" bg2="lt2" tx2="dk2" accent1="accent1" accent2="accent2" ' +
    'accent3="accent3" accent4="accent4" accent5="accent5" accent6="accent6" hlink="hlink" folHlink="folHlink"/>' +
    '<p:sldLayoutIdLst><p:sldLayoutId id="2147483649" r:id="rId1"/></p:sldLayoutIdLst>' +
    '<p:txStyles>' +
    '<p:titleStyle><a:lvl1pPr algn="l"><a:defRPr sz="2800" b="1"/></a:lvl1pPr></p:titleStyle>' +
    '<p:bodyStyle><a:lvl1pPr><a:defRPr sz="1800"/></a:lvl1pPr></p:bodyStyle>' +
    '<p:otherStyle><a:defPPr><a:defRPr lang="ru-RU"/></a:defPPr></p:otherStyle>' +
    '</p:txStyles></p:sldMaster>'
  );
}

function buildSlideMasterRels() {
  return buildRelsXml([
    { id: 'rId1', type: REL_TYPES.slideLayout, target: '../slideLayouts/slideLayout1.xml' },
    { id: 'rId2', type: REL_TYPES.theme, target: '../theme/theme1.xml' },
  ]);
}

function buildSlideLayoutXml() {
  return (
    `${XML_DECL}<p:sldLayout xmlns:a="${NS_A}" xmlns:r="${NS_R}" xmlns:p="${NS_P}" type="blank" preserve="1">` +
    `<p:cSld name="Пустой"><p:spTree>${groupShapeXml()}</p:spTree></p:cSld>` +
    '<p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr></p:sldLayout>'
  );
}

function buildSlideLayoutRels() {
  return buildRelsXml([
    { id: 'rId1', type: REL_TYPES.slideMaster, target: '../slideMasters/slideMaster1.xml' },
  ]);
}

function buildNotesMasterXml() {
  return (
    `${XML_DECL}<p:notesMaster xmlns:a="${NS_A}" xmlns:r="${NS_R}" xmlns:p="${NS_P}">` +
    '<p:cSld><p:bg><p:bgPr><a:solidFill><a:srgbClr val="FFFFFF"/></a:solidFill><a:effectLst/></p:bgPr></p:bg>' +
    `<p:spTree>${groupShapeXml()}` +
    '<p:sp><p:nvSpPr><p:cNvPr id="2" name="Заметки"/>' +
    '<p:cNvSpPr><a:spLocks noGrp="1"/></p:cNvSpPr>' +
    '<p:nvPr><p:ph type="body" idx="1"/></p:nvPr></p:nvSpPr>' +
    '<p:spPr><a:xfrm><a:off x="685800" y="4343400"/><a:ext cx="5486400" cy="8229600"/></a:xfrm>' +
    '<a:prstGeom prst="rect"><a:avLst/></a:prstGeom></p:spPr>' +
    '<p:txBody><a:bodyPr wrap="square"/><a:lstStyle/><a:p><a:endParaRPr lang="ru-RU"/></a:p></p:txBody>' +
    '</p:sp></p:spTree></p:cSld>' +
    '<p:clrMap bg1="lt1" tx1="dk1" bg2="lt2" tx2="dk2" accent1="accent1" accent2="accent2" ' +
    'accent3="accent3" accent4="accent4" accent5="accent5" accent6="accent6" hlink="hlink" folHlink="folHlink"/>' +
    '</p:notesMaster>'
  );
}

function buildNotesMasterRels() {
  return buildRelsXml([
    { id: 'rId1', type: REL_TYPES.theme, target: '../theme/theme2.xml' },
  ]);
}

function buildNotesSlideXml(notes) {
  const text = escapeXmlText(notes);
  return (
    `${XML_DECL}<p:notes xmlns:a="${NS_A}" xmlns:r="${NS_R}" xmlns:p="${NS_P}">` +
    '<p:cSld><p:spTree>' +
    groupShapeXml() +
    '<p:sp><p:nvSpPr><p:cNvPr id="2" name="Заметки"/>' +
    '<p:cNvSpPr><a:spLocks noGrp="1"/></p:cNvSpPr>' +
    '<p:nvPr><p:ph type="body" idx="1"/></p:nvPr></p:nvSpPr>' +
    '<p:spPr><a:xfrm><a:off x="685800" y="4343400"/><a:ext cx="5486400" cy="8229600"/></a:xfrm>' +
    '<a:prstGeom prst="rect"><a:avLst/></a:prstGeom></p:spPr>' +
    '<p:txBody><a:bodyPr wrap="square"/><a:lstStyle/>' +
    `<a:p><a:r><a:rPr lang="ru-RU" sz="1200"/><a:t>${text}</a:t></a:r></a:p>` +
    '</p:txBody></p:sp></p:spTree></p:cSld>' +
    '<p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr></p:notes>'
  );
}

function buildNotesSlideRels(slideIndex) {
  return buildRelsXml([
    { id: 'rId1', type: REL_TYPES.notesMaster, target: '../notesMasters/notesMaster1.xml' },
    { id: 'rId2', type: REL_TYPES.slide, target: `../slides/slide${slideIndex}.xml` },
  ]);
}

function buildSlideRels(slideIndex, hasNotes, mediaIndexes = []) {
  const rels = [
    { id: 'rId1', type: REL_TYPES.slideLayout, target: '../slideLayouts/slideLayout1.xml' },
  ];
  if (hasNotes) {
    rels.push({
      id: 'rId2',
      type: REL_TYPES.notesSlide,
      target: `../notesSlides/notesSlide${slideIndex}.xml`,
    });
  }
  const rIdByMedia = new Map();
  let nextRelId = hasNotes ? 3 : 2;
  for (const mediaIndex of mediaIndexes) {
    if (rIdByMedia.has(mediaIndex)) continue;
    const id = `rId${nextRelId}`;
    nextRelId += 1;
    rels.push({
      id,
      type: REL_TYPES.image,
      target: `../media/image${mediaIndex}.png`,
    });
    rIdByMedia.set(mediaIndex, id);
  }
  return { xml: buildRelsXml(rels), rIdByMedia };
}

function buildPackageRelsXml() {
  return buildRelsXml([
    { id: 'rId1', type: REL_TYPES.officeDocument, target: 'ppt/presentation.xml' },
    { id: 'rId2', type: REL_TYPES.coreProperties, target: 'docProps/core.xml' },
    { id: 'rId3', type: REL_TYPES.extendedProperties, target: 'docProps/app.xml' },
  ]);
}

function buildPresentationParts(plan) {
  const slides = plan.slides;
  const notesIndexes = [];
  for (let i = 0; i < slides.length; i += 1) {
    if (typeof slides[i].notes === 'string' && slides[i].notes !== '') notesIndexes.push(i + 1);
  }
  const hasNotes = notesIndexes.length > 0;
  const rels = [];
  let nextRelId = 1;
  const slideRelIds = new Map();
  rels.push({
    id: `rId${nextRelId++}`,
    type: REL_TYPES.slideMaster,
    target: 'slideMasters/slideMaster1.xml',
  });
  const masterRelId = rels[0].id;
  let notesMasterRelId = null;
  if (hasNotes) {
    notesMasterRelId = `rId${nextRelId++}`;
    rels.push({
      id: notesMasterRelId,
      type: REL_TYPES.notesMaster,
      target: 'notesMasters/notesMaster1.xml',
    });
  }
  for (let i = 1; i <= slides.length; i += 1) {
    const id = `rId${nextRelId++}`;
    slideRelIds.set(i, id);
    rels.push({ id, type: REL_TYPES.slide, target: `slides/slide${i}.xml` });
  }
  rels.push({ id: `rId${nextRelId++}`, type: REL_TYPES.presProps, target: 'presProps.xml' });
  rels.push({ id: `rId${nextRelId++}`, type: REL_TYPES.viewProps, target: 'viewProps.xml' });
  rels.push({ id: `rId${nextRelId++}`, type: REL_TYPES.tableStyles, target: 'tableStyles.xml' });
  rels.push({ id: `rId${nextRelId++}`, type: REL_TYPES.theme, target: 'theme/theme1.xml' });

  const masterIds = `<p:sldMasterIdLst><p:sldMasterId id="2147483648" r:id="${masterRelId}"/></p:sldMasterIdLst>`;
  const notesMasterIds = hasNotes
    ? `<p:notesMasterIdLst><p:notesMasterId r:id="${notesMasterRelId}"/></p:notesMasterIdLst>`
    : '';
  let sldIds = '';
  for (let i = 1; i <= slides.length; i += 1) {
    sldIds += `<p:sldId id="${256 + i - 1}" r:id="${slideRelIds.get(i)}"/>`;
  }
  const defaultTextStyle =
    '<p:defaultTextStyle><a:defPPr><a:defRPr lang="ru-RU"/></a:defPPr>' +
    '<a:lvl1pPr marL="0" algn="l"><a:defRPr sz="1800" kern="1200">' +
    `<a:solidFill><a:srgbClr val="${PALETTE.text}"/></a:solidFill>` +
    '<a:latin typeface="Calibri"/></a:defRPr></a:lvl1pPr></p:defaultTextStyle>';
  const presentationXml =
    `${XML_DECL}<p:presentation xmlns:a="${NS_A}" xmlns:r="${NS_R}" xmlns:p="${NS_P}">` +
    masterIds +
    notesMasterIds +
    `<p:sldIdLst>${sldIds}</p:sldIdLst>` +
    `<p:sldSz cx="${SLIDE_W}" cy="${SLIDE_H}" type="screen16x9"/>` +
    '<p:notesSz cx="6858000" cy="9144000"/>' +
    defaultTextStyle +
    '</p:presentation>';
  return {
    presentationXml,
    presentationRelsXml: buildRelsXml(rels),
    hasNotes,
    notesIndexes,
    slideCount: slides.length,
  };
}

// ---------------------------------------------------------------------------
// Slide layout

function scaledSz(base, scale) {
  return Math.max(1, Math.round(base * scale));
}

function scaledLen(base, scale) {
  return Math.max(1, Math.round(base * scale));
}

function scaledPad(base, scale) {
  return Math.max(0, Math.round(base * scale));
}

function gapFor(scale) {
  return Math.max(0, Math.round(GAP * scale));
}

function lineHeightFor(sz) {
  return Math.round(sz * 158.75);
}

function charsPerLine(width, sz) {
  return Math.max(8, Math.floor(width / (sz * 63.5)));
}

function countLines(text, width, sz) {
  const cpl = charsPerLine(width, sz);
  let lines = 0;
  for (const part of String(text).split('\n')) {
    lines += Math.max(1, Math.ceil(part.length / cpl));
  }
  return lines;
}

function textHeight(text, width, sz, pad) {
  return countLines(text, width, sz) * lineHeightFor(sz) + pad;
}

function truncateTextToFit(text, width, sz, pad, maxHeight) {
  if (textHeight(text, width, sz, pad) <= maxHeight) return text;
  let lo = 0;
  let hi = text.length;
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2);
    const candidate = `${text.slice(0, mid).trimEnd()}…`;
    if (textHeight(candidate, width, sz, pad) <= maxHeight) lo = mid;
    else hi = mid - 1;
  }
  const head = text.slice(0, lo).trimEnd();
  return head === '' ? '…' : `${head}…`;
}

function makeTextItem(text, baseSz, color, bold) {
  return {
    height(scale, width) {
      const sz = scaledSz(baseSz, scale);
      return textHeight(text, Math.max(1, width - 2 * TEXT_INSET_X), sz, scaledPad(60960, scale));
    },
    emit(x, y, w, h, scale, out) {
      const sz = scaledSz(baseSz, scale);
      out.push({
        x,
        y,
        cx: w,
        cy: h,
        paras: [{ runs: [{ text, sz, b: !!bold, color }] }],
      });
    },
  };
}

function makeStatsItems(block, width) {
  const items = block.items;
  const rows = [];
  for (let i = 0; i < items.length; i += 4) rows.push(items.slice(i, i + 4));
  return rows.map((row) => ({
    height(scale, w) {
      const gap = gapFor(scale);
      const cardW = Math.floor((w - gap * (row.length - 1)) / row.length);
      const innerW = Math.max(1, cardW - 2 * TEXT_INSET_X);
      const valueSz = scaledSz(2400, scale);
      const labelSz = scaledSz(1600, scale);
      const pad = scaledPad(45720, scale);
      const extra = scaledLen(182880, scale);
      let maxH = 0;
      for (const item of row) {
        const h =
          textHeight(item.value, innerW, valueSz, pad) +
          textHeight(item.label, innerW, labelSz, pad) +
          extra;
        if (h > maxH) maxH = h;
      }
      return maxH;
    },
    emit(x, y, w, h, scale, out) {
      const gap = gapFor(scale);
      const cardW = Math.floor((w - gap * (row.length - 1)) / row.length);
      row.forEach((item, idx) => {
        out.push({
          x: x + idx * (cardW + gap),
          y,
          cx: cardW,
          cy: h,
          fill: PALETTE.card,
          line: PALETTE.border,
          paras: [
            { align: 'ctr', runs: [{ text: item.value, sz: scaledSz(2400, scale), b: true, color: PALETTE.accent }] },
            { align: 'ctr', runs: [{ text: item.label, sz: scaledSz(1600, scale), color: PALETTE.muted }] },
          ],
        });
      });
    },
  }));
}

function makeBarsItems(block) {
  return block.items.map((item) => ({
    height(scale, w) {
      const sz = scaledSz(1400, scale);
      const pad = scaledPad(45720, scale);
      const labelW = Math.floor(w * 0.3);
      const valueW = Math.floor(w * 0.14);
      return Math.max(
        scaledLen(365760, scale),
        textHeight(item.label, Math.max(1, labelW - 2 * TEXT_INSET_X), sz, pad),
        textHeight(item.value, Math.max(1, valueW - 2 * TEXT_INSET_X), sz, pad)
      );
    },
    emit(x, y, w, h, scale, out) {
      const sz = scaledSz(1400, scale);
      const labelW = Math.floor(w * 0.3);
      const valueW = Math.floor(w * 0.14);
      const halfGap = Math.floor(GAP / 2);
      const trackX = x + labelW + halfGap;
      const trackW = Math.max(0, w - labelW - valueW - GAP);
      const trackH = Math.max(1, Math.min(h, scaledLen(182880, scale)));
      const trackY = y + Math.floor((h - trackH) / 2);
      out.push({ x, y, cx: labelW, cy: h, paras: [{ runs: [{ text: item.label, sz, color: PALETTE.text }] }] });
      out.push({ x: trackX, y: trackY, cx: trackW, cy: trackH, fill: PALETTE.border });
      const fillW = Math.round((trackW * item.percent) / 100);
      if (fillW > 0) out.push({ x: trackX, y: trackY, cx: fillW, cy: trackH, fill: PALETTE.accent });
      out.push({
        x: x + w - valueW,
        y,
        cx: valueW,
        cy: h,
        paras: [{ align: 'r', runs: [{ text: item.value, sz, b: true, color: PALETTE.text }] }],
      });
    },
  }));
}

function makeStepsItems(block) {
  return block.items.map((item) => ({
    height(scale, w) {
      const sz = scaledSz(1600, scale);
      const badge = scaledLen(457200, scale);
      const gap = gapFor(scale);
      const pad = scaledPad(60960, scale);
      const textW = Math.max(1, w - badge - gap - 2 * TEXT_INSET_X);
      const numW = Math.max(1, badge - 2 * TEXT_INSET_X);
      return Math.max(
        badge,
        textHeight(item.text, textW, sz, pad),
        textHeight(item.num, numW, sz, pad)
      );
    },
    emit(x, y, w, h, scale, out) {
      const sz = scaledSz(1600, scale);
      const badgeBase = scaledLen(457200, scale);
      const gap = gapFor(scale);
      const numNeed = textHeight(
        item.num,
        Math.max(1, badgeBase - 2 * TEXT_INSET_X),
        sz,
        scaledPad(60960, scale)
      );
      const badgeH = Math.max(1, Math.min(h, Math.max(badgeBase, numNeed)));
      out.push({
        x,
        y: y + Math.floor((h - badgeH) / 2),
        cx: badgeH,
        cy: badgeH,
        prst: 'ellipse',
        fill: PALETTE.accent,
        anchor: 'ctr',
        paras: [{ align: 'ctr', runs: [{ text: item.num, sz, b: true, color: PALETTE.white }] }],
      });
      const textX = x + badgeBase + gap;
      const textW = Math.max(0, w - badgeBase - gap);
      out.push({ x: textX, y, cx: textW, cy: h, paras: [{ runs: [{ text: item.text, sz, color: PALETTE.text }] }] });
    },
  }));
}

function prosConsColumnHeight(column, width, scale) {
  const titleSz = scaledSz(1800, scale);
  const itemSz = scaledSz(1600, scale);
  const pad = scaledPad(45720, scale);
  const innerW = Math.max(1, width - 2 * TEXT_INSET_X);
  let h = textHeight(column.title, innerW, titleSz, pad);
  for (const item of column.items) {
    h += textHeight(`• ${item}`, innerW, itemSz, pad);
  }
  return h + scaledLen(91440, scale);
}

function makeProsCons(block) {
  const gap = 182880;
  return {
    height(scale, w) {
      const colW = Math.floor((w - gap) / 2);
      return Math.max(
        prosConsColumnHeight(block.pros, colW, scale),
        prosConsColumnHeight(block.cons, colW, scale)
      );
    },
    emit(x, y, w, h, scale, out) {
      const colW = Math.floor((w - gap) / 2);
      const titleSz = scaledSz(1800, scale);
      const itemSz = scaledSz(1600, scale);
      [block.pros, block.cons].forEach((column, idx) => {
        const paras = [{ runs: [{ text: column.title, sz: titleSz, b: true, color: PALETTE.text }] }];
        for (const item of column.items) {
          paras.push({ runs: [{ text: `• ${item}`, sz: itemSz, color: PALETTE.text }] });
        }
        out.push({
          x: x + idx * (colW + gap),
          y,
          cx: colW,
          cy: h,
          fill: PALETTE.card,
          line: PALETTE.border,
          paras,
        });
      });
    },
  };
}

function makeVisual(block) {
  return {
    height(scale, w) {
      const sz = scaledSz(1800, scale);
      return Math.max(
        scaledLen(914400, scale),
        textHeight(block.label, Math.max(1, w - 2 * 182880), sz, scaledPad(182880, scale))
      );
    },
    emit(x, y, w, h, scale, out) {
      out.push({
        x,
        y,
        cx: w,
        cy: h,
        fill: PALETTE.card,
        line: PALETTE.border,
        anchor: 'ctr',
        paras: [{ align: 'ctr', runs: [{ text: block.label, sz: scaledSz(1800, scale), color: PALETTE.muted }] }],
      });
    },
  };
}

function makePicture(block, info) {
  return {
    height(scale, w) {
      const baseH = Math.min(
        Math.round((w * info.heightPx) / info.widthPx),
        MAX_VISUAL_H
      );
      return Math.max(1, Math.round(baseH * scale));
    },
    emit(x, y, w, h, scale, out) {
      const k = Math.min(w / info.widthPx, h / info.heightPx);
      const drawW = Math.round(info.widthPx * k);
      const drawH = Math.round(info.heightPx * k);
      const drawX = x + Math.round((w - drawW) / 2);
      const drawY = y + Math.round((h - drawH) / 2);
      out.push({
        kind: 'picture',
        x: drawX,
        y: drawY,
        cx: drawW,
        cy: drawH,
        mediaIndex: info.mediaIndex,
        label: info.label,
      });
    },
  };
}

function makeBlockItems(block, imageInfo) {
  switch (block.type) {
    case 'paragraph':
      return [makeTextItem(block.text, 1600, PALETTE.text, false)];
    case 'bullets':
      return block.items.map((item, idx) =>
        makeTextItem(block.ordered ? `${idx + 1}. ${item}` : `• ${item}`, 1600, PALETTE.text, false)
      );
    case 'stats':
      return makeStatsItems(block);
    case 'bars':
      return makeBarsItems(block);
    case 'steps':
      return makeStepsItems(block);
    case 'pros-cons':
      return [makeProsCons(block)];
    case 'visual':
      return [imageInfo ? makePicture(block, imageInfo) : makeVisual(block)];
    default:
      return [];
  }
}

function buildSlideShapes(slide, images) {
  const shapes = [];
  if (slide.kind === 'group-intro') {
    shapes.push({
      x: 274320,
      y: MARGIN_Y,
      cx: 91440,
      cy: SLIDE_H - 2 * MARGIN_Y,
      fill: PALETTE.accent,
    });
  }
  const items = [];
  items.push(makeTextItem(slide.title, 2800, PALETTE.text, true));
  if (typeof slide.lead === 'string' && slide.lead !== '') {
    items.push(makeTextItem(slide.lead, 1800, PALETTE.accent, true));
  }
  if (Array.isArray(slide.blocks)) {
    for (let blockIdx = 0; blockIdx < slide.blocks.length; blockIdx += 1) {
      const block = slide.blocks[blockIdx];
      const info = images instanceof Map ? images.get(blockIdx) : undefined;
      for (const item of makeBlockItems(block, info)) items.push(item);
    }
  }

  const hasNote = typeof slide.note === 'string' && slide.note !== '';
  const noteSz = 1100;
  const noteInnerW = Math.max(1, CONTENT_W - 2 * TEXT_INSET_X);
  const usableH = SLIDE_H - 2 * MARGIN_Y;
  const maxNoteH = Math.floor(usableH * 0.4);
  let noteText = hasNote ? slide.note : '';
  let noteH = 0;
  if (hasNote) {
    noteText = truncateTextToFit(noteText, noteInnerW, noteSz, 60960, maxNoteH);
    noteH = textHeight(noteText, noteInnerW, noteSz, 60960);
    if (noteH > maxNoteH) noteH = maxNoteH;
  }
  const bottom = SLIDE_H - MARGIN_Y;
  const noteY = hasNote ? bottom - noteH : bottom;
  const blocksBottom = hasNote ? noteY - GAP : bottom;
  const available = Math.max(0, blocksBottom - MARGIN_Y);

  const measureAt = (scale) => {
    const heights = items.map((item) => Math.max(0, Math.round(item.height(scale, CONTENT_W))));
    let total = 0;
    for (const h of heights) total += h;
    const gap = gapFor(scale);
    if (items.length > 1) total += gap * (items.length - 1);
    return { total, heights, gap };
  };

  let scale = 1;
  let measured = measureAt(1);
  if (measured.total > available) {
    let lo = 1 / 2800;
    let hi = 1;
    if (measureAt(lo).total > available) {
      scale = lo;
    } else {
      for (let iter = 0; iter < 60; iter += 1) {
        const mid = (lo + hi) / 2;
        if (measureAt(mid).total <= available) lo = mid;
        else hi = mid;
      }
      scale = lo;
    }
    measured = measureAt(scale);
  }

  let y = MARGIN_Y;
  for (let idx = 0; idx < items.length; idx += 1) {
    const h = measured.heights[idx];
    if (h <= 0) continue;
    if (y + h > blocksBottom) continue;
    items[idx].emit(MARGIN_X, y, CONTENT_W, h, scale, shapes);
    y += h + measured.gap;
    if (y >= blocksBottom) y = blocksBottom;
  }

  if (hasNote && noteH > 0) {
    shapes.push({
      x: MARGIN_X,
      y: noteY,
      cx: CONTENT_W,
      cy: noteH,
      paras: [{ runs: [{ text: noteText, sz: noteSz, color: PALETTE.muted }] }],
    });
  }
  return shapes;
}

function renderShape(shape, id) {
  const parts = [];
  parts.push('<p:sp>');
  parts.push(
    `<p:nvSpPr><p:cNvPr id="${id}" name="Shape ${id}"/><p:cNvSpPr txBox="1"/><p:nvPr/></p:nvSpPr>`
  );
  let spPr =
    `<p:spPr><a:xfrm><a:off x="${shape.x}" y="${shape.y}"/><a:ext cx="${shape.cx}" cy="${shape.cy}"/></a:xfrm>` +
    `<a:prstGeom prst="${shape.prst || 'rect'}"><a:avLst/></a:prstGeom>`;
  if (shape.fill) spPr += `<a:solidFill><a:srgbClr val="${shape.fill}"/></a:solidFill>`;
  if (shape.line) {
    spPr += `<a:ln w="12700"><a:solidFill><a:srgbClr val="${shape.line}"/></a:solidFill></a:ln>`;
  }
  spPr += '</p:spPr>';
  parts.push(spPr);
  let bodyPr = `<a:bodyPr wrap="square" lIns="${TEXT_INSET_X}" tIns="30480" rIns="${TEXT_INSET_X}" bIns="30480"`;
  if (shape.anchor) bodyPr += ` anchor="${shape.anchor}"`;
  bodyPr += '/>';
  parts.push(`<p:txBody>${bodyPr}<a:lstStyle/>`);
  const paras = shape.paras && shape.paras.length > 0 ? shape.paras : [{ runs: [] }];
  for (const para of paras) {
    parts.push('<a:p>');
    if (para.align) parts.push(`<a:pPr algn="${para.align}"/>`);
    for (const run of para.runs) {
      parts.push(
        `<a:r><a:rPr lang="ru-RU" sz="${run.sz}"${run.b ? ' b="1"' : ''}>` +
          `<a:solidFill><a:srgbClr val="${run.color}"/></a:solidFill>` +
          `<a:latin typeface="Calibri"/><a:cs typeface="Calibri"/></a:rPr>` +
          `<a:t>${escapeXmlText(run.text)}</a:t></a:r>`
      );
    }
    parts.push('<a:endParaRPr lang="ru-RU"/></a:p>');
  }
  parts.push('</p:txBody></p:sp>');
  return parts.join('');
}

function renderPicture(pic, id, rId) {
  return (
    '<p:pic>' +
    '<p:nvPicPr>' +
    `<p:cNvPr id="${id}" name="Picture ${id}" descr="${escapeXmlAttr(pic.label)}"/>` +
    '<p:cNvPicPr><a:picLocks noChangeAspect="1"/></p:cNvPicPr>' +
    '<p:nvPr/>' +
    '</p:nvPicPr>' +
    '<p:blipFill>' +
    `<a:blip r:embed="${escapeXmlAttr(rId)}"/>` +
    '<a:stretch><a:fillRect/></a:stretch>' +
    '</p:blipFill>' +
    '<p:spPr>' +
    `<a:xfrm><a:off x="${pic.x}" y="${pic.y}"/><a:ext cx="${pic.cx}" cy="${pic.cy}"/></a:xfrm>` +
    '<a:prstGeom prst="rect"><a:avLst/></a:prstGeom>' +
    '</p:spPr>' +
    '</p:pic>'
  );
}

function buildSlideXml(slide, images, rIdByMedia) {
  const shapes = buildSlideShapes(slide, images).filter(
    (shape) =>
      shape.cx > 0 &&
      shape.cy > 0 &&
      shape.x >= 0 &&
      shape.y >= 0 &&
      shape.x + shape.cx <= SLIDE_W &&
      shape.y + shape.cy <= SLIDE_H
  );
  let shapeXml = '';
  for (let i = 0; i < shapes.length; i += 1) {
    const shape = shapes[i];
    const id = i + 2;
    if (shape.kind === 'picture') {
      const rId = rIdByMedia instanceof Map ? rIdByMedia.get(shape.mediaIndex) : undefined;
      shapeXml += renderPicture(shape, id, rId);
    } else {
      shapeXml += renderShape(shape, id);
    }
  }
  return (
    `${XML_DECL}<p:sld xmlns:a="${NS_A}" xmlns:r="${NS_R}" xmlns:p="${NS_P}">` +
    '<p:cSld><p:bg><p:bgPr><a:solidFill><a:srgbClr val="FFFFFF"/></a:solidFill><a:effectLst/></p:bgPr></p:bg>' +
    `<p:spTree>${groupShapeXml()}${shapeXml}</p:spTree></p:cSld>` +
    '<p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr></p:sld>'
  );
}

function prepareImages(plan, renderSvg, shared = {}) {
  const render = typeof renderSvg === 'function' ? renderSvg : renderSvgToPng;
  const deadline =
    shared && typeof shared.deadline === 'number' && Number.isFinite(shared.deadline)
      ? shared.deadline
      : Date.now() + TOTAL_RENDER_BUDGET_MS;
  const disabled = shared && shared.disabled instanceof Set ? shared.disabled : new Set();
  const media = [];
  const images = new Map();
  const cache = new Map();
  let attempts = 0;
  let mediaBytes = 0;
  const slides = plan && Array.isArray(plan.slides) ? plan.slides : [];
  for (let slideIdx = 0; slideIdx < slides.length; slideIdx += 1) {
    const slide = slides[slideIdx];
    if (!slide || !Array.isArray(slide.blocks)) continue;
    for (let blockIdx = 0; blockIdx < slide.blocks.length; blockIdx += 1) {
      const block = slide.blocks[blockIdx];
      if (!block || block.type !== 'visual' || typeof block.svg !== 'string') continue;
      const svg = block.svg;
      let mediaIndex;
      if (cache.has(svg)) {
        mediaIndex = cache.get(svg);
        if (mediaIndex === null) continue;
      } else {
        if (attempts >= MAX_PPTX_IMAGES) {
          cache.set(svg, null);
          continue;
        }
        attempts += 1;
        let result = null;
        try {
          result = render(svg, { deadline, disabled });
        } catch {
          result = null;
        }
        if (
          !result ||
          result.ok !== true ||
          !Buffer.isBuffer(result.png) ||
          result.png.length > MAX_IMAGE_BYTES
        ) {
          cache.set(svg, null);
          continue;
        }
        const parsed = parsePngSize(result.png);
        if (!parsed.ok || parsed.width <= 0 || parsed.height <= 0) {
          cache.set(svg, null);
          continue;
        }
        if (mediaBytes + result.png.length > MAX_MEDIA_BYTES) {
          cache.set(svg, null);
          continue;
        }
        media.push({
          png: result.png,
          widthPx: parsed.width,
          heightPx: parsed.height,
          renderer: result.renderer,
        });
        mediaIndex = media.length;
        mediaBytes += result.png.length;
        cache.set(svg, mediaIndex);
      }
      const meta = media[mediaIndex - 1];
      let slideImages = images.get(slideIdx);
      if (!slideImages) {
        slideImages = new Map();
        images.set(slideIdx, slideImages);
      }
      slideImages.set(blockIdx, {
        mediaIndex,
        widthPx: meta.widthPx,
        heightPx: meta.heightPx,
        label: block.label,
      });
    }
  }
  return { media, images };
}

function buildPackageParts(plan, prepared) {
  const pres = buildPresentationParts(plan);
  const media = prepared && Array.isArray(prepared.media) ? prepared.media : [];
  const imagesBySlide =
    prepared && prepared.images instanceof Map ? prepared.images : new Map();
  const hasImages = media.length > 0;
  const parts = [];
  const add = (name, content) => parts.push([name, content]);
  add(
    '[Content_Types].xml',
    buildContentTypes(pres.slideCount, pres.hasNotes, pres.notesIndexes, hasImages)
  );
  add('_rels/.rels', buildPackageRelsXml());
  add('docProps/core.xml', buildCoreXml());
  add('docProps/app.xml', buildAppXml(pres.slideCount));
  add('ppt/presentation.xml', pres.presentationXml);
  add('ppt/_rels/presentation.xml.rels', pres.presentationRelsXml);
  add('ppt/presProps.xml', buildPresPropsXml());
  add('ppt/viewProps.xml', buildViewPropsXml());
  add('ppt/tableStyles.xml', buildTableStylesXml());
  add('ppt/theme/theme1.xml', buildThemeXml('Guide'));
  add('ppt/slideMasters/slideMaster1.xml', buildSlideMasterXml());
  add('ppt/slideMasters/_rels/slideMaster1.xml.rels', buildSlideMasterRels());
  add('ppt/slideLayouts/slideLayout1.xml', buildSlideLayoutXml());
  add('ppt/slideLayouts/_rels/slideLayout1.xml.rels', buildSlideLayoutRels());
  const notesSet = new Set(pres.notesIndexes);
  for (let i = 1; i <= pres.slideCount; i += 1) {
    const slide = plan.slides[i - 1];
    const slideImages = imagesBySlide.get(i - 1);
    const mediaIndexes = [];
    if (slideImages instanceof Map) {
      for (const info of slideImages.values()) {
        if (!mediaIndexes.includes(info.mediaIndex)) mediaIndexes.push(info.mediaIndex);
      }
    }
    const rels = buildSlideRels(i, notesSet.has(i), mediaIndexes);
    add(`ppt/slides/slide${i}.xml`, buildSlideXml(slide, slideImages, rels.rIdByMedia));
    add(`ppt/slides/_rels/slide${i}.xml.rels`, rels.xml);
  }
  if (pres.hasNotes) {
    add('ppt/notesMasters/notesMaster1.xml', buildNotesMasterXml());
    add('ppt/notesMasters/_rels/notesMaster1.xml.rels', buildNotesMasterRels());
    add('ppt/theme/theme2.xml', buildThemeXml('Guide Notes'));
    for (const i of pres.notesIndexes) {
      add(`ppt/notesSlides/notesSlide${i}.xml`, buildNotesSlideXml(plan.slides[i - 1].notes));
      add(`ppt/notesSlides/_rels/notesSlide${i}.xml.rels`, buildNotesSlideRels(i));
    }
  }
  for (let k = 1; k <= media.length; k += 1) {
    add(`ppt/media/image${k}.png`, media[k - 1].png);
  }
  return parts;
}

function buildPptx(plan, options = {}) {
  const check = validatePlan(plan);
  if (!check.ok) throw new PptxError('INVALID_PLAN', check.reason);
  const opts = options && typeof options === 'object' ? options : {};
  const renderSvg =
    typeof opts.renderSvg === 'function' ? opts.renderSvg : renderSvgToPng;
  const deadline = Date.now() + TOTAL_RENDER_BUDGET_MS;
  const disabled = new Set();
  const prepared = prepareImages(plan, renderSvg, { deadline, disabled });
  const parts = buildPackageParts(plan, prepared);
  let totalBytes = 0;
  for (const [, content] of parts) {
    totalBytes += Buffer.isBuffer(content) ? content.length : Buffer.byteLength(content, 'utf8');
  }
  if (totalBytes > MAX_PPTX_BYTES) throw new PptxError('BUILD_FAILED', 'too_large');
  const entries = parts.map(([name, content]) => [
    name,
    Buffer.isBuffer(content) ? content : Buffer.from(content, 'utf8'),
  ]);
  const buffer = buildZip(entries);
  if (buffer.length > MAX_PPTX_BYTES) throw new PptxError('BUILD_FAILED', 'too_large');
  const validation = validatePptx(buffer);
  if (!validation.ok) throw new PptxError('BUILD_FAILED', validation.reason);
  return buffer;
}

// ---------------------------------------------------------------------------
// validatePptx

const ALWAYS_PARTS = [
  '[Content_Types].xml',
  '_rels/.rels',
  'docProps/core.xml',
  'docProps/app.xml',
  'ppt/presentation.xml',
  'ppt/_rels/presentation.xml.rels',
  'ppt/presProps.xml',
  'ppt/viewProps.xml',
  'ppt/tableStyles.xml',
  'ppt/theme/theme1.xml',
  'ppt/slideMasters/slideMaster1.xml',
  'ppt/slideMasters/_rels/slideMaster1.xml.rels',
  'ppt/slideLayouts/slideLayout1.xml',
  'ppt/slideLayouts/_rels/slideLayout1.xml.rels',
];

const THEME_SLOTS = [
  'dk1', 'lt1', 'dk2', 'lt2',
  'accent1', 'accent2', 'accent3', 'accent4', 'accent5', 'accent6',
  'hlink', 'folHlink',
];

function validateThemeTree(root) {
  if (!root || root.name !== 'a:theme') return false;
  if (!root.attrs.name) return false;
  const elements = childElements(root, 'a:themeElements')[0];
  if (!elements) return false;
  const clr = childElements(elements, 'a:clrScheme')[0];
  if (!clr || !clr.attrs.name) return false;
  const slots = childElements(clr);
  if (slots.length !== THEME_SLOTS.length) return false;
  for (let i = 0; i < THEME_SLOTS.length; i += 1) {
    const slot = slots[i];
    if (slot.name !== `a:${THEME_SLOTS[i]}`) return false;
    const color = childElements(slot).find(
      (child) => child.name === 'a:sysClr' || child.name === 'a:srgbClr'
    );
    if (!color) return false;
  }
  const font = childElements(elements, 'a:fontScheme')[0];
  if (!font || !font.attrs.name) return false;
  for (const fontTag of ['a:majorFont', 'a:minorFont']) {
    const fontNode = childElements(font, fontTag)[0];
    if (!fontNode) return false;
    for (const prop of ['a:latin', 'a:ea', 'a:cs']) {
      const propNode = childElements(fontNode, prop)[0];
      if (!propNode || !propNode.attrs.typeface) return false;
    }
  }
  const fmt = childElements(elements, 'a:fmtScheme')[0];
  if (!fmt || !fmt.attrs.name) return false;
  for (const listTag of ['a:fillStyleLst', 'a:lnStyleLst', 'a:effectStyleLst', 'a:bgFillStyleLst']) {
    const list = childElements(fmt, listTag)[0];
    if (!list) return false;
    if (childElements(list).length < 3) return false;
  }
  return true;
}

function validatePresentationTree(root, slideCount) {
  if (!root || root.name !== 'p:presentation') return false;
  const order = [
    'p:sldMasterIdLst',
    'p:notesMasterIdLst',
    'p:sldIdLst',
    'p:sldSz',
    'p:notesSz',
    'p:defaultTextStyle',
  ];
  let lastIdx = -1;
  const positions = {};
  for (const child of childElements(root)) {
    const idx = order.indexOf(child.name);
    if (idx === -1) continue;
    if (idx <= lastIdx) return false;
    lastIdx = idx;
    positions[child.name] = child;
  }
  for (const required of [
    'p:sldMasterIdLst',
    'p:sldIdLst',
    'p:sldSz',
    'p:notesSz',
    'p:defaultTextStyle',
  ]) {
    if (!positions[required]) return false;
  }
  const sldSz = positions['p:sldSz'];
  if (
    sldSz.attrs.cx !== String(SLIDE_W) ||
    sldSz.attrs.cy !== String(SLIDE_H) ||
    sldSz.attrs.type !== 'screen16x9'
  ) {
    return false;
  }
  if (childElements(positions['p:sldMasterIdLst'], 'p:sldMasterId').length < 1) return false;
  const sldIds = childElements(positions['p:sldIdLst'], 'p:sldId');
  if (sldIds.length !== slideCount) return false;
  const seenIds = new Set();
  for (const sldId of sldIds) {
    const idNum = Number(sldId.attrs.id);
    if (!Number.isInteger(idNum) || idNum < 256 || seenIds.has(idNum)) return false;
    seenIds.add(idNum);
    if (!sldId.attrs['r:id']) return false;
  }
  return true;
}

function relsSource(name) {
  if (name === '_rels/.rels') return { ok: true, source: '', baseDir: '' };
  const match = /^(.*?)_rels\/([^/]+)\.rels$/.exec(name);
  if (!match) return { ok: false };
  const baseDir = match[1].replace(/\/$/, '');
  return { ok: true, source: match[1] + match[2], baseDir };
}

function resolveRelTarget(baseDir, target) {
  if (typeof target !== 'string' || target === '') return null;
  if (target.startsWith('/') || target.includes('\\')) return null;
  const out = [];
  if (baseDir !== '') {
    for (const segment of baseDir.split('/')) {
      if (segment !== '') out.push(segment);
    }
  }
  for (const segment of target.split('/')) {
    if (segment === '' || segment === '.') continue;
    if (segment === '..') {
      if (out.length === 0) return null;
      out.pop();
    } else {
      out.push(segment);
    }
  }
  return out.join('/');
}

function parseRelsTree(tree) {
  if (!tree || tree.name !== 'Relationships') return null;
  const rels = [];
  for (const child of childElements(tree)) {
    if (child.name !== 'Relationship') return null;
    const id = child.attrs.Id;
    const type = child.attrs.Type;
    const target = child.attrs.Target;
    if (!id || !type || !target) return null;
    rels.push({ id, type, target, mode: child.attrs.TargetMode || null });
  }
  return rels;
}

function hasForbiddenElement(node, names) {
  if (!node) return false;
  if (names.has(node.name)) return true;
  for (const attrName of Object.keys(node.attrs)) {
    if (names.has(attrName)) return true;
  }
  for (const child of node.children) {
    if (hasForbiddenElement(child, names)) return true;
  }
  return false;
}

function validatePackage(parts) {
  for (const name of ALWAYS_PARTS) {
    if (!parts.has(name)) return { ok: false, reason: 'missing_part' };
  }

  for (const name of parts.keys()) {
    if (!name.startsWith('ppt/slides/')) continue;
    if (/^ppt\/slides\/slide\d+\.xml$/.test(name)) continue;
    if (/^ppt\/slides\/_rels\/slide\d+\.xml\.rels$/.test(name)) continue;
    return { ok: false, reason: 'invalid_slides' };
  }
  const slideNames = [...parts.keys()].filter((n) => /^ppt\/slides\/slide\d+\.xml$/.test(n));
  const slideIdx = slideNames
    .map((n) => Number(/slide(\d+)\.xml$/.exec(n)[1]))
    .sort((a, b) => a - b);
  if (slideIdx.length === 0) return { ok: false, reason: 'missing_part' };
  for (let i = 0; i < slideIdx.length; i += 1) {
    if (slideIdx[i] !== i + 1) return { ok: false, reason: 'missing_part' };
  }
  const slideCount = slideIdx.length;

  const notesNames = [...parts.keys()].filter((n) => /^ppt\/notesSlides\/notesSlide\d+\.xml$/.test(n));
  const notesIdx = notesNames
    .map((n) => Number(/notesSlide(\d+)\.xml$/.exec(n)[1]))
    .sort((a, b) => a - b);
  for (const idx of notesIdx) {
    if (idx < 1 || idx > slideCount) return { ok: false, reason: 'invalid_notes' };
  }

  for (let i = 1; i <= slideCount; i += 1) {
    if (!parts.has(`ppt/slides/slide${i}.xml`)) return { ok: false, reason: 'missing_part' };
    if (!parts.has(`ppt/slides/_rels/slide${i}.xml.rels`)) {
      return { ok: false, reason: 'missing_part' };
    }
  }
  for (const idx of notesIdx) {
    if (!parts.has(`ppt/notesSlides/_rels/notesSlide${idx}.xml.rels`)) {
      return { ok: false, reason: 'missing_part' };
    }
  }

  // Media parts: naming, contiguous numbering and PNG validation.
  const mediaNames = [...parts.keys()].filter((n) => n.startsWith('ppt/media/'));
  const mediaIdx = [];
  for (const name of mediaNames) {
    const match = /^ppt\/media\/image(\d+)\.png$/.exec(name);
    if (!match) return { ok: false, reason: 'invalid_image' };
    mediaIdx.push(Number(match[1]));
  }
  mediaIdx.sort((a, b) => a - b);
  for (let i = 0; i < mediaIdx.length; i += 1) {
    if (mediaIdx[i] !== i + 1) return { ok: false, reason: 'invalid_image' };
  }
  for (const name of mediaNames) {
    const data = parts.get(name);
    if (!data || data.length > MAX_IMAGE_BYTES) {
      return { ok: false, reason: 'invalid_image' };
    }
    const png = parsePngSize(data);
    if (!png.ok || png.width * png.height > 16000000) {
      return { ok: false, reason: 'invalid_image' };
    }
  }

  const trees = new Map();
  for (const [name, data] of parts) {
    if (!name.endsWith('.xml') && !name.endsWith('.rels')) continue;
    const tree = parseXmlDocument(data.toString('utf8'));
    if (!tree) return { ok: false, reason: 'invalid_xml' };
    trees.set(name, tree);
  }

  const forbidden = new Set(['a:hlinkClick', 'r:link', 'p:oleObj']);
  for (const tree of trees.values()) {
    if (hasForbiddenElement(tree, forbidden)) {
      return { ok: false, reason: 'forbidden_element' };
    }
  }

  const relsBySource = new Map();
  for (const [name, tree] of trees) {
    if (!name.endsWith('.rels')) continue;
    const info = relsSource(name);
    if (!info.ok) return { ok: false, reason: 'invalid_zip' };
    if (info.source !== '' && !parts.has(info.source)) {
      return { ok: false, reason: 'missing_part' };
    }
    const rels = parseRelsTree(tree);
    if (!rels) return { ok: false, reason: 'invalid_xml' };
    const ids = new Set();
    for (const rel of rels) {
      if (ids.has(rel.id)) return { ok: false, reason: 'invalid_rel' };
      ids.add(rel.id);
      if (rel.mode === 'External') return { ok: false, reason: 'external_target' };
      if (rel.mode !== null && rel.mode !== 'Internal') {
        return { ok: false, reason: 'invalid_rel' };
      }
      if (!ALLOWED_REL_TYPES.has(rel.type)) {
        return { ok: false, reason: 'invalid_rel_type' };
      }
      if (
        rel.type === REL_TYPES.image &&
        !/^ppt\/slides\/_rels\/slide\d+\.xml\.rels$/.test(name)
      ) {
        return { ok: false, reason: 'invalid_rel' };
      }
      const resolved = resolveRelTarget(info.baseDir, rel.target);
      if (!resolved) return { ok: false, reason: 'invalid_rel' };
      if (rel.type === REL_TYPES.image) {
        if (!resolved.startsWith('ppt/media/') || !parts.has(resolved)) {
          return { ok: false, reason: 'invalid_rel' };
        }
      } else if (!parts.has(resolved)) {
        return { ok: false, reason: 'missing_part' };
      }
      rel.resolved = resolved;
    }
    relsBySource.set(info.source, rels);
  }

  const pkgRels = relsBySource.get('');
  if (!pkgRels) return { ok: false, reason: 'missing_part' };
  for (const [type, target] of [
    [REL_TYPES.officeDocument, 'ppt/presentation.xml'],
    [REL_TYPES.coreProperties, 'docProps/core.xml'],
    [REL_TYPES.extendedProperties, 'docProps/app.xml'],
  ]) {
    if (!pkgRels.some((r) => r.type === type && r.resolved === target)) {
      return { ok: false, reason: 'invalid_rel' };
    }
  }

  for (let i = 1; i <= slideCount; i += 1) {
    const rels = relsBySource.get(`ppt/slides/slide${i}.xml`);
    if (!rels) return { ok: false, reason: 'missing_part' };
    const layoutRels = rels.filter((r) => r.type === REL_TYPES.slideLayout);
    if (layoutRels.length !== 1) return { ok: false, reason: 'invalid_rel' };
    const notesRels = rels.filter((r) => r.type === REL_TYPES.notesSlide);
    if (notesRels.length > 1) return { ok: false, reason: 'invalid_notes' };
    if (notesRels.length === 1) {
      const expected = `ppt/notesSlides/notesSlide${i}.xml`;
      if (notesRels[0].resolved !== expected) return { ok: false, reason: 'invalid_notes' };
    }
  }
  for (const idx of notesIdx) {
    const rels = relsBySource.get(`ppt/slides/slide${idx}.xml`);
    if (!rels || !rels.some((r) => r.type === REL_TYPES.notesSlide)) {
      return { ok: false, reason: 'invalid_notes' };
    }
  }

  const hasNotes = notesIdx.length > 0;

  const presTree = trees.get('ppt/presentation.xml');
  if (!validatePresentationTree(presTree, slideCount)) {
    return { ok: false, reason: 'missing_element' };
  }
  const presRels = relsBySource.get('ppt/presentation.xml');
  if (!presRels) return { ok: false, reason: 'missing_part' };
  for (const type of [
    REL_TYPES.slideMaster,
    REL_TYPES.presProps,
    REL_TYPES.viewProps,
    REL_TYPES.tableStyles,
    REL_TYPES.theme,
  ]) {
    if (!presRels.some((r) => r.type === type)) {
      return { ok: false, reason: 'invalid_rel' };
    }
  }
  const presSlideRels = presRels.filter((r) => r.type === REL_TYPES.slide);
  if (presSlideRels.length !== slideCount) return { ok: false, reason: 'invalid_rel' };
  for (let i = 1; i <= slideCount; i += 1) {
    if (!presSlideRels.some((r) => r.resolved === `ppt/slides/slide${i}.xml`)) {
      return { ok: false, reason: 'invalid_rel' };
    }
  }
  const sldIdLst = childElements(presTree, 'p:sldIdLst')[0];
  for (const sldId of childElements(sldIdLst, 'p:sldId')) {
    const relId = sldId.attrs['r:id'];
    if (!presRels.some((r) => r.id === relId && r.type === REL_TYPES.slide)) {
      return { ok: false, reason: 'invalid_rel' };
    }
  }
  if (hasNotes) {
    if (!presRels.some((r) => r.type === REL_TYPES.notesMaster)) {
      return { ok: false, reason: 'invalid_notes' };
    }
    if (childElements(presTree, 'p:notesMasterIdLst').length === 0) {
      return { ok: false, reason: 'invalid_notes' };
    }
  } else {
    if (presRels.some((r) => r.type === REL_TYPES.notesMaster)) {
      return { ok: false, reason: 'invalid_notes' };
    }
    if (childElements(presTree, 'p:notesMasterIdLst').length > 0) {
      return { ok: false, reason: 'invalid_notes' };
    }
    for (const name of [
      'ppt/notesMasters/notesMaster1.xml',
      'ppt/notesMasters/_rels/notesMaster1.xml.rels',
      'ppt/theme/theme2.xml',
    ]) {
      if (parts.has(name)) return { ok: false, reason: 'invalid_notes' };
    }
  }

  const masterTree = trees.get('ppt/slideMasters/slideMaster1.xml');
  if (!masterTree || masterTree.name !== 'p:sldMaster') {
    return { ok: false, reason: 'missing_element' };
  }
  if (!xmlFindFirst(masterTree, 'p:cSld')) return { ok: false, reason: 'missing_element' };
  if (childElements(masterTree, 'p:clrMap').length === 0) {
    return { ok: false, reason: 'missing_element' };
  }
  const layoutIdLst = childElements(masterTree, 'p:sldLayoutIdLst')[0];
  if (!layoutIdLst || childElements(layoutIdLst, 'p:sldLayoutId').length === 0) {
    return { ok: false, reason: 'missing_element' };
  }
  if (childElements(masterTree, 'p:txStyles').length === 0) {
    return { ok: false, reason: 'missing_element' };
  }
  const masterRels = relsBySource.get('ppt/slideMasters/slideMaster1.xml');
  if (!masterRels) return { ok: false, reason: 'missing_part' };
  if (
    !masterRels.some((r) => r.type === REL_TYPES.slideLayout) ||
    !masterRels.some((r) => r.type === REL_TYPES.theme && r.resolved === 'ppt/theme/theme1.xml')
  ) {
    return { ok: false, reason: 'invalid_rel' };
  }

  const layoutTree = trees.get('ppt/slideLayouts/slideLayout1.xml');
  if (!layoutTree || layoutTree.name !== 'p:sldLayout') {
    return { ok: false, reason: 'missing_element' };
  }
  if (!xmlFindFirst(layoutTree, 'p:cSld') || !xmlFindFirst(layoutTree, 'p:clrMapOvr')) {
    return { ok: false, reason: 'missing_element' };
  }
  const layoutRels = relsBySource.get('ppt/slideLayouts/slideLayout1.xml');
  if (!layoutRels) return { ok: false, reason: 'missing_part' };
  if (!layoutRels.some((r) => r.type === REL_TYPES.slideMaster)) {
    return { ok: false, reason: 'invalid_rel' };
  }

  for (let i = 1; i <= slideCount; i += 1) {
    const tree = trees.get(`ppt/slides/slide${i}.xml`);
    if (!tree || tree.name !== 'p:sld') return { ok: false, reason: 'missing_element' };
    if (!xmlFindFirst(tree, 'p:cSld') || !xmlFindFirst(tree, 'p:spTree')) {
      return { ok: false, reason: 'missing_element' };
    }
  }

  // Image relationships must be used by p:pic, and p:pic must reference
  // an existing image relationship of the same slide.
  const referencedMedia = new Set();
  for (let i = 1; i <= slideCount; i += 1) {
    const tree = trees.get(`ppt/slides/slide${i}.xml`);
    const rels = relsBySource.get(`ppt/slides/slide${i}.xml`);
    const imageRels = rels.filter((r) => r.type === REL_TYPES.image);
    for (const rel of imageRels) referencedMedia.add(rel.resolved);
    const usedRelIds = new Set();
    for (const pic of xmlFindElements(tree, 'p:pic')) {
      const blipFill = childElements(pic, 'p:blipFill')[0];
      const blip = blipFill ? childElements(blipFill, 'a:blip')[0] : null;
      const relId = blip ? blip.attrs['r:embed'] : undefined;
      if (typeof relId !== 'string' || relId === '') {
        return { ok: false, reason: 'invalid_image' };
      }
      const rel = rels.find((r) => r.id === relId);
      if (!rel) return { ok: false, reason: 'invalid_rel' };
      if (rel.type !== REL_TYPES.image) {
        return { ok: false, reason: 'invalid_image' };
      }
      usedRelIds.add(relId);
    }
    for (const rel of imageRels) {
      if (!usedRelIds.has(rel.id)) return { ok: false, reason: 'invalid_rel' };
    }
  }
  for (const name of mediaNames) {
    if (!referencedMedia.has(name)) return { ok: false, reason: 'invalid_rel' };
  }

  if (hasNotes) {
    const notesMasterTree = trees.get('ppt/notesMasters/notesMaster1.xml');
    if (!notesMasterTree || notesMasterTree.name !== 'p:notesMaster') {
      return { ok: false, reason: 'missing_part' };
    }
    if (
      !xmlFindFirst(notesMasterTree, 'p:cSld') ||
      !xmlFindFirst(notesMasterTree, 'p:clrMap')
    ) {
      return { ok: false, reason: 'missing_element' };
    }
    const notesMasterRels = relsBySource.get('ppt/notesMasters/notesMaster1.xml');
    if (
      !notesMasterRels ||
      !notesMasterRels.some(
        (r) => r.type === REL_TYPES.theme && r.resolved === 'ppt/theme/theme2.xml'
      )
    ) {
      return { ok: false, reason: 'invalid_rel' };
    }
    if (!trees.get('ppt/theme/theme2.xml')) {
      return { ok: false, reason: 'missing_part' };
    }
    for (const idx of notesIdx) {
      const tree = trees.get(`ppt/notesSlides/notesSlide${idx}.xml`);
      if (!tree || tree.name !== 'p:notes') return { ok: false, reason: 'invalid_notes' };
      if (!xmlFindFirst(tree, 'p:cSld')) return { ok: false, reason: 'missing_element' };
      const phNodes = xmlFindElements(tree, 'p:ph');
      if (!phNodes.some((node) => node.attrs.type === 'body')) {
        return { ok: false, reason: 'invalid_notes' };
      }
      const rels = relsBySource.get(`ppt/notesSlides/notesSlide${idx}.xml`);
      if (!rels) return { ok: false, reason: 'missing_part' };
      if (
        !rels.some(
          (r) => r.type === REL_TYPES.notesMaster && r.resolved === 'ppt/notesMasters/notesMaster1.xml'
        )
      ) {
        return { ok: false, reason: 'invalid_notes' };
      }
      if (
        !rels.some(
          (r) => r.type === REL_TYPES.slide && r.resolved === `ppt/slides/slide${idx}.xml`
        )
      ) {
        return { ok: false, reason: 'invalid_notes' };
      }
    }
  }

  if (!validateThemeTree(trees.get('ppt/theme/theme1.xml'))) {
    return { ok: false, reason: 'invalid_theme' };
  }
  if (hasNotes && !validateThemeTree(trees.get('ppt/theme/theme2.xml'))) {
    return { ok: false, reason: 'invalid_theme' };
  }

  const ctTree = trees.get('[Content_Types].xml');
  if (!ctTree || ctTree.name !== 'Types') {
    return { ok: false, reason: 'missing_override' };
  }
  const defaults = new Map();
  const overrides = new Map();
  for (const child of childElements(ctTree)) {
    if (child.name === 'Default') {
      if (!child.attrs.Extension || !child.attrs.ContentType) {
        return { ok: false, reason: 'missing_override' };
      }
      defaults.set(child.attrs.Extension, child.attrs.ContentType);
    } else if (child.name === 'Override') {
      if (!child.attrs.PartName || !child.attrs.ContentType) {
        return { ok: false, reason: 'missing_override' };
      }
      overrides.set(child.attrs.PartName, child.attrs.ContentType);
    } else {
      return { ok: false, reason: 'missing_override' };
    }
  }
  if (
    defaults.get('rels') !== 'application/vnd.openxmlformats-package.relationships+xml' ||
    defaults.get('xml') !== 'application/xml'
  ) {
    return { ok: false, reason: 'missing_override' };
  }
  if (mediaNames.length > 0 && defaults.get('png') !== 'image/png') {
    return { ok: false, reason: 'invalid_image' };
  }
  const expectedCt = new Map([
    ['/ppt/presentation.xml', CONTENT_TYPES.presentation],
    ['/ppt/slideMasters/slideMaster1.xml', CONTENT_TYPES.slideMaster],
    ['/ppt/slideLayouts/slideLayout1.xml', CONTENT_TYPES.slideLayout],
    ['/ppt/theme/theme1.xml', CONTENT_TYPES.theme],
    ['/ppt/presProps.xml', CONTENT_TYPES.presProps],
    ['/ppt/viewProps.xml', CONTENT_TYPES.viewProps],
    ['/ppt/tableStyles.xml', CONTENT_TYPES.tableStyles],
    ['/docProps/core.xml', CONTENT_TYPES.core],
    ['/docProps/app.xml', CONTENT_TYPES.app],
  ]);
  for (let i = 1; i <= slideCount; i += 1) {
    expectedCt.set(`/ppt/slides/slide${i}.xml`, CONTENT_TYPES.slide);
  }
  if (hasNotes) {
    expectedCt.set('/ppt/notesMasters/notesMaster1.xml', CONTENT_TYPES.notesMaster);
    expectedCt.set('/ppt/theme/theme2.xml', CONTENT_TYPES.theme);
    for (const idx of notesIdx) {
      expectedCt.set(`/ppt/notesSlides/notesSlide${idx}.xml`, CONTENT_TYPES.notesSlide);
    }
  }
  for (const [partName, contentType] of expectedCt) {
    if (!overrides.has(partName) || overrides.get(partName) !== contentType) {
      return { ok: false, reason: 'missing_override' };
    }
  }
  for (const partName of overrides.keys()) {
    if (!expectedCt.has(partName)) return { ok: false, reason: 'missing_part' };
  }
  for (const name of parts.keys()) {
    if (!name.endsWith('.xml') || name === '[Content_Types].xml') continue;
    if (!overrides.has(`/${name}`)) return { ok: false, reason: 'missing_override' };
  }

  return { ok: true };
}

function validatePptx(buffer) {
  try {
    if (!Buffer.isBuffer(buffer)) return { ok: false, reason: 'invalid_zip' };
    if (buffer.length > MAX_PPTX_BYTES) return { ok: false, reason: 'too_large' };
    const parsed = parseZip(buffer);
    if (!parsed.ok) return parsed;
    return validatePackage(parsed.entries);
  } catch {
    return { ok: false, reason: 'invalid_zip' };
  }
}

// ---------------------------------------------------------------------------
// writePptxAtomic

function writePptxAtomic(outPath, buffer) {
  const temp = `${outPath}.tmp-${process.pid}-${crypto.randomBytes(6).toString('hex')}`;
  try {
    fs.writeFileSync(temp, buffer);
    fs.renameSync(temp, outPath);
  } catch (err) {
    try {
      fs.rmSync(temp, { force: true });
    } catch {
      // ignore cleanup errors
    }
    throw err;
  }
}

module.exports = {
  PptxError,
  deckHtmlToPlan,
  validatePlan,
  planPreservesDraft,
  prepareImages,
  buildPptx,
  validatePptx,
  writePptxAtomic,
};
