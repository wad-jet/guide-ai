'use strict';

const { validateDeckHtml } = require('./qa.cjs');

const MAX_PLAN_BYTES = 4 * 1024 * 1024;
const MAX_SLIDES = 1000;
const MAX_BLOCKS = 30;
const MAX_ITEMS = 50;
const MAX_STRING = 16000;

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
    case 'visual':
      return checkStringField(block.label);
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
    case 'svg':
      ctx.blocks.push({ type: 'visual', label: extractVisualLabel(node) });
      return;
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
    const groupNumbers = new Map();
    const groupWords = new Map();
    let groupLen = 0;
    let satisfied = false;
    let failure = 'word_coverage';
    while (groupLen < maxLen) {
      addSlideTokens(candidateSlides[j + groupLen], groupNumbers, groupWords);
      groupLen += 1;
      if (!numbersPreserved(draftNumbers, groupNumbers)) {
        failure = 'numbers_missing';
        continue;
      }
      if (!wordCoverageOk(draftWords, groupWords)) {
        failure = 'word_coverage';
        continue;
      }
      satisfied = true;
      break;
    }
    if (!satisfied) return { ok: false, reason: failure };
    j += groupLen;
  }
  return { ok: true };
}

module.exports = {
  PptxError,
  deckHtmlToPlan,
  validatePlan,
  planPreservesDraft,
};
