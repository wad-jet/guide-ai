'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const zlib = require('node:zlib');

const {
  PptxError,
  deckHtmlToPlan,
  validatePlan,
  planPreservesDraft,
  buildPptx,
  validatePptx,
  writePptxAtomic,
} = require('./pptx.cjs');
const { validateSvgFragment } = require('./qa.cjs');

const MAX_PPTX_BYTES = 20 * 1024 * 1024;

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

function readZip(buffer) {
  let eocd = -1;
  const minPos = Math.max(0, buffer.length - 65557);
  for (let i = buffer.length - 22; i >= minPos; i -= 1) {
    if (buffer.readUInt32LE(i) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd === -1) throw new Error('EOCD not found');
  const count = buffer.readUInt16LE(eocd + 10);
  const cdOffset = buffer.readUInt32LE(eocd + 16);
  const entries = new Map();
  let p = cdOffset;
  for (let n = 0; n < count; n += 1) {
    if (buffer.readUInt32LE(p) !== 0x02014b50) throw new Error('bad central header');
    const method = buffer.readUInt16LE(p + 10);
    const crc = buffer.readUInt32LE(p + 16);
    const compSize = buffer.readUInt32LE(p + 20);
    const nameLen = buffer.readUInt16LE(p + 28);
    const extraLen = buffer.readUInt16LE(p + 30);
    const commentLen = buffer.readUInt16LE(p + 32);
    const localOffset = buffer.readUInt32LE(p + 42);
    const name = buffer.toString('utf8', p + 46, p + 46 + nameLen);
    if (buffer.readUInt32LE(localOffset) !== 0x04034b50) throw new Error('bad local header');
    const lNameLen = buffer.readUInt16LE(localOffset + 26);
    const lExtraLen = buffer.readUInt16LE(localOffset + 28);
    const dataStart = localOffset + 30 + lNameLen + lExtraLen;
    const raw = buffer.subarray(dataStart, dataStart + compSize);
    const data = method === 0 ? Buffer.from(raw) : zlib.inflateRawSync(raw);
    entries.set(name, { data, method, crc });
    p += 46 + nameLen + extraLen + commentLen;
  }
  return entries;
}

function makeZip(entries, options = {}) {
  const method = options.method === undefined ? 0 : options.method;
  const pairs = entries instanceof Map ? [...entries.entries()] : Object.entries(entries);
  const chunks = [];
  const central = [];
  let offset = 0;
  for (const [name, value] of pairs) {
    const data = Buffer.isBuffer(value) ? value : Buffer.from(value);
    const nameBuf = Buffer.from(name, 'utf8');
    const payload = method === 8 ? zlib.deflateRawSync(data) : data;
    const crc = crc32(data);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0, 6);
    local.writeUInt16LE(method, 8);
    local.writeUInt16LE(0, 10);
    local.writeUInt16LE(0x0021, 12);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(payload.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(nameBuf.length, 26);
    local.writeUInt16LE(0, 28);
    chunks.push(local, nameBuf, payload);
    const cd = Buffer.alloc(46);
    cd.writeUInt32LE(0x02014b50, 0);
    cd.writeUInt16LE(20, 4);
    cd.writeUInt16LE(20, 6);
    cd.writeUInt16LE(0, 8);
    cd.writeUInt16LE(method, 10);
    cd.writeUInt16LE(0, 12);
    cd.writeUInt16LE(0x0021, 14);
    cd.writeUInt32LE(crc, 16);
    cd.writeUInt32LE(payload.length, 20);
    cd.writeUInt32LE(data.length, 24);
    cd.writeUInt16LE(nameBuf.length, 28);
    cd.writeUInt16LE(0, 30);
    cd.writeUInt16LE(0, 32);
    cd.writeUInt16LE(0, 34);
    cd.writeUInt16LE(0, 36);
    cd.writeUInt32LE(0, 38);
    cd.writeUInt32LE(offset, 42);
    central.push(cd, nameBuf);
    offset += 30 + nameBuf.length + payload.length;
  }
  const cdStart = offset;
  let cdSize = 0;
  for (const part of central) cdSize += part.length;
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(pairs.length, 8);
  eocd.writeUInt16LE(pairs.length, 10);
  eocd.writeUInt32LE(cdSize, 12);
  eocd.writeUInt32LE(cdStart, 16);
  eocd.writeUInt16LE(0, 20);
  return Buffer.concat([...chunks, ...central, eocd]);
}

function validParts(plan) {
  const buf = buildPptx(plan);
  const entries = readZip(buf);
  const parts = new Map();
  for (const [name, entry] of entries) parts.set(name, entry.data);
  return parts;
}

function slideXml(parts, i) {
  return parts.get(`ppt/slides/slide${i}.xml`).toString('utf8');
}

function notesXml(parts, i) {
  return parts.get(`ppt/notesSlides/notesSlide${i}.xml`).toString('utf8');
}

function xmlText(parts, name) {
  return parts.get(name).toString('utf8');
}

function replaceOnce(text, search, replacement) {
  const idx = text.indexOf(search);
  assert.notEqual(idx, -1, `substring not found: ${search}`);
  return text.slice(0, idx) + replacement + text.slice(idx + search.length);
}

function withPart(parts, name, text) {
  const next = new Map(parts);
  next.set(name, Buffer.from(text, 'utf8'));
  return next;
}

function withoutPart(parts, name) {
  const next = new Map(parts);
  next.delete(name);
  return next;
}

const SLIDE_W = 12192000;
const SLIDE_H = 6858000;

function slideShapesFromXml(xml) {
  const shapes = [];
  const re = /<p:sp>([\s\S]*?)<\/p:sp>/g;
  let match = re.exec(xml);
  while (match) {
    const body = match[1];
    const box = /<a:off x="(-?\d+)" y="(-?\d+)"\/><a:ext cx="(-?\d+)" cy="(-?\d+)"\/>/.exec(body);
    if (box) {
      const texts = [...body.matchAll(/<a:t>([\s\S]*?)<\/a:t>/g)].map((m) => m[1]);
      shapes.push({
        x: Number(box[1]),
        y: Number(box[2]),
        cx: Number(box[3]),
        cy: Number(box[4]),
        texts,
      });
    }
    match = re.exec(xml);
  }
  return shapes;
}

function assertShapesInBounds(shapes) {
  assert.ok(shapes.length > 0, 'slide must emit shapes');
  for (const shape of shapes) {
    assert.ok(shape.x >= 0, `x >= 0 (${shape.x})`);
    assert.ok(shape.y >= 0, `y >= 0 (${shape.y})`);
    assert.ok(shape.cx > 0, `cx > 0 (${shape.cx})`);
    assert.ok(shape.cy > 0, `cy > 0 (${shape.cy})`);
    assert.ok(shape.x + shape.cx <= SLIDE_W, `x+cx <= ${SLIDE_W} (${shape.x + shape.cx})`);
    assert.ok(shape.y + shape.cy <= SLIDE_H, `y+cy <= ${SLIDE_H} (${shape.y + shape.cy})`);
  }
}

const SUFFIX = ' … (сокращено)';

function planOf(slides) {
  const plan = { version: 1, slides };
  const check = validatePlan(plan);
  assert.equal(check.ok, true, `test precondition: plan must be valid (${check.reason})`);
  return plan;
}

test('deckHtmlToPlan: canonical deck with all blocks', () => {
  const html = [
    '<section class="group-intro"><h1>Группа</h1><p class="lead">Введение</p></section>',
    '<section><h2>Итоги</h2><p class="lead">Мысль</p><p>Абзац <strong>жирный</strong> &amp; <code>x &lt; y</code></p>',
    '<ul><li>Пункт</li></ul><ol><li>Первый</li></ol>',
    '<div class="stats"><div class="stat"><div class="stat-num">3</div><div class="stat-label">файла</div></div></div>',
    '<div class="bars"><div class="bar-row"><div class="bar-label">Node</div><div class="bar-track"><div class="bar-fill" style="width: 18%"></div></div><div class="bar-value">18%</div></div></div>',
    '<div class="steps"><div class="step"><div class="step-num">1</div><div class="step-text">Шаг</div></div></div>',
    '<div class="pros-cons"><div class="pros"><h4>За</h4><ul><li>Плюс</li></ul></div><div class="cons"><h4>Против</h4><ul><li>Минус</li></ul></div></div>',
    '<svg viewBox="0 0 10 10" aria-label="График"><text>внутри</text></svg>',
    '<p class="note">Сноска</p></section>',
  ].join('');
  const plan = deckHtmlToPlan(html);
  assert.equal(plan.version, 1);
  assert.equal(plan.slides.length, 2);
  assert.deepEqual(plan.slides[0], {
    kind: 'group-intro',
    title: 'Группа',
    lead: 'Введение',
    blocks: [],
  });
  assert.deepEqual(plan.slides[1], {
    kind: 'content',
    title: 'Итоги',
    lead: 'Мысль',
    note: 'Сноска',
    blocks: [
      { type: 'paragraph', text: 'Абзац жирный & x < y' },
      { type: 'bullets', ordered: false, items: ['Пункт'] },
      { type: 'bullets', ordered: true, items: ['Первый'] },
      { type: 'stats', items: [{ value: '3', label: 'файла' }] },
      { type: 'bars', items: [{ label: 'Node', value: '18%', percent: 18 }] },
      { type: 'steps', items: [{ num: '1', text: 'Шаг' }] },
      {
        type: 'pros-cons',
        pros: { title: 'За', items: ['Плюс'] },
        cons: { title: 'Против', items: ['Минус'] },
      },
      {
        type: 'visual',
        label: 'График',
        svg: '<svg viewBox="0 0 10 10" aria-label="График"><text>внутри</text></svg>',
      },
    ],
  });
  assert.equal(validatePlan(plan).ok, true);
  // Review Focus 1: SVG inner <text> is not converted to a paragraph.
  const allTexts = plan.slides[1].blocks.filter((b) => b.type === 'paragraph').map((b) => b.text);
  assert.equal(allTexts.some((text) => text.includes('внутри')), false);
});

test('deckHtmlToPlan: fallbacks, entities, inline tags, nested div, empty items', () => {
  const html = [
    '<section><h1>Первый</h1><p>Первый абзац</p></section>',
    '<section></section>',
    '<section><h2>Заголовок</h2><ul><li>  </li><li>&#171;Цитата&#187; &lt;b&gt;</li></ul></section>',
    '<section><h2>Иллюстрации</h2><svg viewBox="0 0 1 1"><title>Диаграмма</title><text>т</text></svg><svg viewBox="0 0 1 1"></svg></section>',
    '<section><h1>Основной</h1><h4>Подзаголовок</h4><h2>Второй заголовок</h2><div><p>Вложено</p></div><p class="lead">Лид 1</p><p class="lead">Лид 2</p><p class="note">Сноска 1</p><p class="note">Сноска 2</p></section>',
    '<section><h2>Пустое</h2><ul><li>   </li></ul><div class="stats"></div></section>',
  ].join('');
  const plan = deckHtmlToPlan(html);
  assert.equal(plan.slides.length, 6);

  assert.deepEqual(plan.slides[0], {
    kind: 'content',
    title: 'Первый',
    blocks: [{ type: 'paragraph', text: 'Первый абзац' }],
  });

  assert.deepEqual(plan.slides[1], {
    kind: 'content',
    title: 'Слайд 2',
    blocks: [],
  });

  assert.deepEqual(plan.slides[2], {
    kind: 'content',
    title: 'Заголовок',
    blocks: [{ type: 'bullets', ordered: false, items: ['«Цитата» <b>'] }],
  });

  assert.deepEqual(plan.slides[3], {
    kind: 'content',
    title: 'Иллюстрации',
    blocks: [
      {
        type: 'visual',
        label: 'Диаграмма',
        svg: '<svg viewBox="0 0 1 1"><title>Диаграмма</title><text>т</text></svg>',
      },
      {
        type: 'visual',
        label: 'Иллюстрация',
        svg: '<svg viewBox="0 0 1 1"></svg>',
      },
    ],
  });

  assert.deepEqual(plan.slides[4], {
    kind: 'content',
    title: 'Основной',
    lead: 'Лид 1',
    note: 'Сноска 1',
    blocks: [
      { type: 'paragraph', text: 'Подзаголовок' },
      { type: 'paragraph', text: 'Второй заголовок' },
      { type: 'paragraph', text: 'Вложено' },
      { type: 'paragraph', text: 'Лид 2' },
      { type: 'paragraph', text: 'Сноска 2' },
    ],
  });

  assert.deepEqual(plan.slides[5], {
    kind: 'content',
    title: 'Пустое',
    blocks: [],
  });

  assert.equal(validatePlan(plan).ok, true);
});

test('deckHtmlToPlan: deterministic truncation by limits', () => {
  // 1001 sections -> 1000 slides, continuation slide as 1000th.
  const sections = [];
  for (let i = 1; i <= 1001; i += 1) {
    sections.push(`<section><h2>S${i}</h2></section>`);
  }
  const slidesPlan = deckHtmlToPlan(sections.join(''));
  assert.equal(slidesPlan.slides.length, 1000);
  assert.equal(slidesPlan.slides[0].title, 'S1');
  assert.equal(slidesPlan.slides[998].title, 'S999');
  assert.deepEqual(slidesPlan.slides[999], {
    kind: 'content',
    title: 'Продолжение в исходной колоде',
    blocks: [{ type: 'paragraph', text: 'Ещё 2 слайдов не вошло в экспорт' }],
  });
  assert.equal(validatePlan(slidesPlan).ok, true);

  // 31 blocks -> 30 blocks, 30th is the stub.
  const paragraphs = [];
  for (let i = 1; i <= 31; i += 1) paragraphs.push(`<p>Абзац ${i}</p>`);
  const blocksPlan = deckHtmlToPlan(`<section><h2>Много</h2>${paragraphs.join('')}</section>`);
  assert.equal(blocksPlan.slides[0].blocks.length, 30);
  assert.equal(blocksPlan.slides[0].blocks[28].text, 'Абзац 29');
  assert.deepEqual(blocksPlan.slides[0].blocks[29], {
    type: 'paragraph',
    text: '… (сокращено)',
  });
  assert.equal(validatePlan(blocksPlan).ok, true);

  // 51 bullets -> 50 items, suffix on 50th.
  const listItems = [];
  for (let i = 1; i <= 51; i += 1) listItems.push(`<li>Пункт ${i}</li>`);
  const ulPlan = deckHtmlToPlan(`<section><h2>Список</h2><ul>${listItems.join('')}</ul></section>`);
  const ulBlock = ulPlan.slides[0].blocks[0];
  assert.equal(ulBlock.type, 'bullets');
  assert.equal(ulBlock.items.length, 50);
  assert.equal(ulBlock.items[48], 'Пункт 49');
  assert.equal(ulBlock.items[49], `Пункт 50${SUFFIX}`);
  assert.equal(validatePlan(ulPlan).ok, true);

  // 51 stats -> 50 items, suffix on 50th label.
  const statItems = [];
  for (let i = 1; i <= 51; i += 1) {
    statItems.push(`<div class="stat"><div class="stat-num">N${i}</div><div class="stat-label">Метка ${i}</div></div>`);
  }
  const statsPlan = deckHtmlToPlan(`<section><h2>Статы</h2><div class="stats">${statItems.join('')}</div></section>`);
  const statsBlock = statsPlan.slides[0].blocks[0];
  assert.equal(statsBlock.type, 'stats');
  assert.equal(statsBlock.items.length, 50);
  assert.equal(statsBlock.items[49].value, 'N50');
  assert.equal(statsBlock.items[49].label, `Метка 50${SUFFIX}`);
  assert.equal(validatePlan(statsPlan).ok, true);

  // 51 steps -> 50 items, suffix on 50th text.
  const stepItems = [];
  for (let i = 1; i <= 51; i += 1) {
    stepItems.push(`<div class="step"><div class="step-num">N${i}</div><div class="step-text">Шаг ${i}</div></div>`);
  }
  const stepsPlan = deckHtmlToPlan(`<section><h2>Шаги</h2><div class="steps">${stepItems.join('')}</div></section>`);
  const stepsBlock = stepsPlan.slides[0].blocks[0];
  assert.equal(stepsBlock.type, 'steps');
  assert.equal(stepsBlock.items.length, 50);
  assert.equal(stepsBlock.items[49].num, 'N50');
  assert.equal(stepsBlock.items[49].text, `Шаг 50${SUFFIX}`);
  assert.equal(validatePlan(stepsPlan).ok, true);

  // pros-cons: 51 pros -> suffix only in pros, cons untouched.
  const prosItems = [];
  for (let i = 1; i <= 51; i += 1) prosItems.push(`<li>Плюс ${i}</li>`);
  const prosHtml = `<section><h2>Плюсы</h2><div class="pros-cons"><div class="pros"><h4>За</h4><ul>${prosItems.join('')}</ul></div><div class="cons"><h4>Против</h4><ul><li>Минус один</li><li>Минус два</li></ul></div></div></section>`;
  const prosPlan = deckHtmlToPlan(prosHtml);
  const prosBlock = prosPlan.slides[0].blocks[0];
  assert.equal(prosBlock.type, 'pros-cons');
  assert.equal(prosBlock.pros.items.length, 50);
  assert.equal(prosBlock.pros.items[49], `Плюс 50${SUFFIX}`);
  assert.deepEqual(prosBlock.cons.items, ['Минус один', 'Минус два']);
  assert.equal(validatePlan(prosPlan).ok, true);

  // pros-cons: 51 cons -> suffix only in cons, pros untouched.
  const consItems = [];
  for (let i = 1; i <= 51; i += 1) consItems.push(`<li>Минус ${i}</li>`);
  const consHtml = `<section><h2>Минусы</h2><div class="pros-cons"><div class="pros"><h4>За</h4><ul><li>Плюс один</li></ul></div><div class="cons"><h4>Против</h4><ul>${consItems.join('')}</ul></div></div></section>`;
  const consPlan = deckHtmlToPlan(consHtml);
  const consBlock = consPlan.slides[0].blocks[0];
  assert.equal(consBlock.cons.items.length, 50);
  assert.equal(consBlock.cons.items[49], `Минус 50${SUFFIX}`);
  assert.deepEqual(consBlock.pros.items, ['Плюс один']);
  assert.equal(validatePlan(consPlan).ok, true);

  // Strings: exactly 16000 kept as is, 16001 trimmed to 16000 ending with ellipsis.
  const long16000 = 'а'.repeat(16000);
  const long16001 = 'б'.repeat(16001);
  const keptPlan = deckHtmlToPlan(`<section><h2>Длина</h2><p>${long16000}</p></section>`);
  assert.equal(keptPlan.slides[0].blocks[0].text, long16000);
  assert.equal(validatePlan(keptPlan).ok, true);
  const trimmedPlan = deckHtmlToPlan(`<section><h2>Длина</h2><p>${long16001}</p></section>`);
  const trimmed = trimmedPlan.slides[0].blocks[0].text;
  assert.equal(trimmed.length, 16000);
  assert.equal(trimmed[trimmed.length - 1], '…');
  assert.equal(validatePlan(trimmedPlan).ok, true);

  // Suffix added before final trim may be cut off: 50th label 16000 chars + suffix.
  const longLabel = 'л'.repeat(16000);
  const bigStats = [];
  for (let i = 1; i <= 51; i += 1) {
    const label = i === 50 ? longLabel : `М${i}`;
    bigStats.push(`<div class="stat"><div class="stat-num">N${i}</div><div class="stat-label">${label}</div></div>`);
  }
  const cutPlan = deckHtmlToPlan(`<section><h2>Большая метка</h2><div class="stats">${bigStats.join('')}</div></section>`);
  const cutLabel = cutPlan.slides[0].blocks[0].items[49].label;
  assert.equal(cutLabel.length, 16000);
  assert.equal(cutLabel[cutLabel.length - 1], '…');
  assert.equal(validatePlan(cutPlan).ok, true);
});

test('deckHtmlToPlan: invalid input throws INVALID_DECK', () => {
  const badInputs = [
    null,
    42,
    '',
    '<section><script>x</script></section>',
    'текст<section><h1>T</h1></section>',
  ];
  for (const bad of badInputs) {
    assert.throws(
      () => deckHtmlToPlan(bad),
      (err) => err instanceof PptxError && err.name === 'PptxError' && err.code === 'INVALID_DECK'
    );
  }
});

test('deckHtmlToPlan: visual blocks carry serialized svg', () => {
  const source =
    '<svg viewBox="0 0 960 420" aria-label="График"><g fill="#123456"><rect x="0" y="0" width="5" height="5"/><text>a &amp; b</text></g></svg>';
  const plan = deckHtmlToPlan(`<section><h2>SVG</h2>${source}</section>`);
  const block = plan.slides[0].blocks.find((b) => b.type === 'visual');
  assert.deepEqual(block, {
    type: 'visual',
    label: 'График',
    svg: '<svg viewBox="0 0 960 420" aria-label="График"><g fill="#123456"><rect x="0" y="0" width="5" height="5"/><text>a &amp; b</text></g></svg>',
  });
  assert.equal(block.svg.includes('xmlns'), false);
  assert.ok(block.svg.indexOf('viewBox') < block.svg.indexOf('aria-label'));
  assert.ok(block.svg.includes('<rect x="0" y="0" width="5" height="5"/>'));
  assert.ok(block.svg.includes('<text>a &amp; b</text>'));
  assert.equal(validateSvgFragment(block.svg).ok, true);
  assert.equal(validatePlan(plan).ok, true);
  assert.deepEqual(planPreservesDraft(plan, plan), { ok: true });
});

test('deckHtmlToPlan: named entities in svg decode instead of leaking as literals', () => {
  const source =
    '<svg viewBox="0 0 480 240"><text>1&nbsp;000 &mdash; &laquo;A&raquo;</text></svg>';
  const plan = deckHtmlToPlan(`<section><h2>Entities</h2>${source}</section>`);
  const block = plan.slides[0].blocks.find((b) => b.type === 'visual');
  assert.ok(block && block.svg);
  assert.equal(validateSvgFragment(block.svg).ok, true);
  assert.ok(block.svg.includes('1\u00a0000 \u2014 \u00abA\u00bb'));
  assert.ok(!block.svg.includes('&amp;nbsp;'));
});

test('deckHtmlToPlan: svg survives truncation and long strings', () => {
  const longText = 'а'.repeat(16001);
  const longSvg = `<svg viewBox="0 0 10 10"><text>${longText}</text></svg>`;
  assert.ok(Buffer.byteLength(longSvg, 'utf8') < 256 * 1024);
  const longPlan = deckHtmlToPlan(`<section><h2>Длинный SVG</h2>${longSvg}</section>`);
  const longBlock = longPlan.slides[0].blocks.find((b) => b.type === 'visual');
  assert.ok(longBlock);
  assert.equal(longBlock.svg, longSvg);
  assert.ok(longBlock.svg.length > 16000);
  assert.equal(validatePlan(longPlan).ok, true);

  const svg =
    '<svg viewBox="0 0 10 10" aria-label="Середина"><rect x="0" y="0" width="2" height="2"/></svg>';
  const parts = [];
  for (let i = 1; i <= 15; i += 1) parts.push(`<p>До ${i}</p>`);
  parts.push(svg);
  for (let i = 1; i <= 15; i += 1) parts.push(`<p>После ${i}</p>`);
  const truncatedPlan = deckHtmlToPlan(`<section><h2>Много</h2>${parts.join('')}</section>`);
  assert.equal(truncatedPlan.slides[0].blocks.length, 30);
  const svgBlocks = truncatedPlan.slides[0].blocks.filter((b) => b.type === 'visual');
  assert.equal(svgBlocks.length, 1);
  assert.equal(svgBlocks[0].label, 'Середина');
  assert.equal(svgBlocks[0].svg, svg);
  assert.equal(validatePlan(truncatedPlan).ok, true);
});

test('deckHtmlToPlan: no svg field for non-svg visual fallbacks', () => {
  const plan = deckHtmlToPlan(
    '<section><h2>Только текст</h2><p>Абзац</p><ul><li>Пункт</li></ul></section>'
  );
  const visualBlocks = plan.slides[0].blocks.filter((b) => b.type === 'visual');
  assert.equal(visualBlocks.length, 0);
  const oldPlan = {
    version: 1,
    slides: [{ title: 'Старый', blocks: [{ type: 'visual', label: 'Подпись без svg' }] }],
  };
  assert.deepEqual(validatePlan(oldPlan), { ok: true });
  assert.equal(Object.prototype.hasOwnProperty.call(oldPlan.slides[0].blocks[0], 'svg'), false);
});

test('validatePlan: valid minimal and full plans', () => {
  assert.deepEqual(validatePlan({ version: 1, slides: [{ title: 'Т', blocks: [] }] }), { ok: true });
  assert.deepEqual(validatePlan({ version: 1, slides: [{ title: 'Т' }] }), { ok: true });

  const full = {
    version: 1,
    extra: { ignored: true },
    slides: [
      {
        kind: 'group-intro',
        title: 'Группа',
        lead: 'Лид',
        note: 'Сноска',
        notes: 'Заметки докладчика',
        extra: 1,
        blocks: [
          { type: 'paragraph', text: 'Абзац', extra: 'x' },
          { type: 'bullets', items: ['Пункт'], ordered: false },
          { type: 'bullets', ordered: true, items: ['Первый'] },
          { type: 'stats', items: [{ value: '3', label: 'файла' }] },
          {
            type: 'bars',
            items: [
              { label: 'Node', value: '18%', percent: 18 },
              { label: 'Пусто', value: '0%', percent: 0 },
              { label: 'Максимум', value: '100%', percent: 100 },
            ],
          },
          {
            type: 'pros-cons',
            pros: { title: 'За', items: ['Плюс'] },
            cons: { title: 'Против', items: ['Минус'] },
          },
          { type: 'steps', items: [{ num: '1', text: 'Шаг' }] },
          { type: 'visual', label: 'График' },
        ],
      },
      { title: 'Контент', blocks: [{ type: 'bullets', items: ['Без ordered'] }] },
    ],
  };
  assert.deepEqual(validatePlan(full), { ok: true });
});

test('validatePlan: rejects schema violations and limits', () => {
  const slideWithBlocks = (blocks) => ({ version: 1, slides: [{ title: 'Т', blocks }] });
  const bullets = (count) => {
    const items = [];
    for (let i = 0; i < count; i += 1) items.push(`П${i}`);
    return items;
  };

  const cases = [
    ['not_object', null],
    ['not_object', []],
    ['invalid_version', { version: 2, slides: [{ title: 'Т', blocks: [] }] }],
    ['invalid_version', { version: '1', slides: [{ title: 'Т', blocks: [] }] }],
    ['invalid_slides', { version: 1, slides: [] }],
    ['invalid_slides', { version: 1, slides: 'x' }],
    [
      'too_many_slides',
      {
        version: 1,
        slides: Array.from({ length: 1001 }, () => ({ title: 'Т', blocks: [] })),
      },
    ],
    ['invalid_slide', { version: 1, slides: [null] }],
    ['invalid_title', { version: 1, slides: [{ title: 1, blocks: [] }] }],
    ['empty_title', { version: 1, slides: [{ title: '', blocks: [] }] }],
    ['empty_title', { version: 1, slides: [{ title: '   ', blocks: [] }] }],
    ['invalid_kind', { version: 1, slides: [{ kind: 'cover', title: 'Т', blocks: [] }] }],
    ['invalid_optional_string', { version: 1, slides: [{ title: 'Т', lead: '', blocks: [] }] }],
    ['invalid_optional_string', { version: 1, slides: [{ title: 'Т', notes: 5, blocks: [] }] }],
    ['invalid_block', slideWithBlocks('x')],
    ['invalid_block', slideWithBlocks([null])],
    ['invalid_block_type', slideWithBlocks([{ type: 'note', text: 'x' }])],
    ['invalid_block_type', slideWithBlocks([{ type: 'unknown' }])],
    ['invalid_block_field', slideWithBlocks([{ type: 'paragraph', text: '' }])],
    ['invalid_block_field', slideWithBlocks([{ type: 'paragraph', text: '   ' }])],
    ['invalid_block_field', slideWithBlocks([{ type: 'bullets', items: [] }])],
    ['too_many_items', slideWithBlocks([{ type: 'bullets', items: bullets(51) }])],
    ['invalid_block_field', slideWithBlocks([{ type: 'bullets', items: [''] }])],
    ['invalid_block_field', slideWithBlocks([{ type: 'bullets', items: ['Ок'], ordered: 'да' }])],
    ['invalid_block_field', slideWithBlocks([{ type: 'stats', items: [{ value: '', label: 'файла' }] }])],
    ['invalid_block_field', slideWithBlocks([{ type: 'bars', items: [{ label: 'Node', value: '18%', percent: 101 }] }])],
    ['invalid_block_field', slideWithBlocks([{ type: 'bars', items: [{ label: 'Node', value: '18%', percent: -1 }] }])],
    ['invalid_block_field', slideWithBlocks([{ type: 'bars', items: [{ label: 'Node', value: '18%', percent: Number.NaN }] }])],
    ['invalid_block_field', slideWithBlocks([{ type: 'bars', items: [{ label: 'Node', value: '18%', percent: '18' }] }])],
    ['invalid_block_field', slideWithBlocks([{ type: 'pros-cons', pros: { title: 'За', items: ['Плюс'] } }])],
    ['invalid_block_field', slideWithBlocks([{ type: 'steps', items: [{ text: 'Шаг' }] }])],
    ['invalid_block_field', slideWithBlocks([{ type: 'visual', label: '' }])],
    ['string_too_long', slideWithBlocks([{ type: 'paragraph', text: 'а'.repeat(16001) }])],
    ['string_too_long', { version: 1, slides: [{ title: 'т'.repeat(16001), blocks: [] }] }],
  ];

  for (const [expected, bad] of cases) {
    const res = validatePlan(bad);
    assert.equal(res.ok, false, `expected rejection with ${expected}`);
    assert.equal(res.reason, expected);
    assert.match(res.reason, /^[a-z_]+$/);
  }

  // Serialized plan > 4 MB: 30 blocks x 10 items x 16000 chars.
  const bigString = '&'.repeat(16000);
  const bigItems = Array.from({ length: 10 }, () => bigString);
  const bigBlocks = Array.from({ length: 30 }, () => ({ type: 'bullets', items: bigItems }));
  const bigPlan = { version: 1, slides: [{ title: 'Большой', blocks: bigBlocks }] };
  const bigRes = validatePlan(bigPlan);
  assert.equal(bigRes.ok, false);
  assert.equal(bigRes.reason, 'plan_too_large');

  // JSON.stringify failure (cyclic data) -> not_object.
  const cyclic = { version: 1, slides: [{ title: 'Т', blocks: [] }] };
  cyclic.self = cyclic;
  const cyclicRes = validatePlan(cyclic);
  assert.equal(cyclicRes.ok, false);
  assert.equal(cyclicRes.reason, 'not_object');
});

test('validatePlan: optional svg field', () => {
  const validSvg = '<svg viewBox="0 0 10 10"><rect x="0" y="0" width="2" height="2"/></svg>';
  const withSvg = {
    version: 1,
    slides: [{ title: 'Т', blocks: [{ type: 'visual', label: 'График', svg: validSvg }] }],
  };
  assert.deepEqual(validatePlan(withSvg), { ok: true });
  const withoutSvg = {
    version: 1,
    slides: [{ title: 'Т', blocks: [{ type: 'visual', label: 'График' }] }],
  };
  assert.deepEqual(validatePlan(withoutSvg), { ok: true });

  const longSvg = `<svg viewBox="0 0 1 1"><text>${'а'.repeat(16001)}</text></svg>`;
  assert.ok(longSvg.length > 16000);
  assert.ok(Buffer.byteLength(longSvg, 'utf8') <= 256 * 1024);
  const longPlan = {
    version: 1,
    slides: [{ title: 'Т', blocks: [{ type: 'visual', label: 'Длинный', svg: longSvg }] }],
  };
  assert.deepEqual(validatePlan(longPlan), { ok: true });
});

test('validatePlan: rejects invalid svg', () => {
  const slideWithSvg = (svg) => ({
    version: 1,
    slides: [{ title: 'Т', blocks: [{ type: 'visual', label: 'График', svg }] }],
  });
  const cases = [
    ['invalid_block_field', 42],
    ['invalid_block_field', ''],
    ['string_too_long', `<svg viewBox="0 0 1 1"><text>${'a'.repeat(256 * 1024)}</text></svg>`],
    ['invalid_block_field', '<svg><script>x</script></svg>'],
    ['invalid_block_field', '<div/>'],
  ];
  for (const [expected, svg] of cases) {
    const res = validatePlan(slideWithSvg(svg));
    assert.equal(res.ok, false, `expected rejection with ${expected}`);
    assert.equal(res.reason, expected);
  }
});

test('planPreservesDraft: accepts unchanged and split slides', () => {
  const unchanged = planOf([
    {
      kind: 'content',
      title: 'Заголовок 1',
      blocks: [{ type: 'bullets', ordered: false, items: ['Пункт 1'] }],
    },
    {
      kind: 'content',
      title: 'Второй',
      blocks: [{ type: 'steps', items: [{ num: '1', text: 'Шаг' }] }],
    },
  ]);
  assert.deepEqual(planPreservesDraft(unchanged, unchanged), { ok: true });
  assert.deepEqual(
    planPreservesDraft(unchanged, JSON.parse(JSON.stringify(unchanged))),
    { ok: true }
  );

  const draft = planOf([
    {
      kind: 'content',
      title: 'Итоги 2026',
      blocks: [{ type: 'paragraph', text: 'Рост 18% за год' }],
    },
  ]);
  const candidate = planOf([
    {
      kind: 'content',
      title: 'Итоги',
      notes: 'Добавленные заметки ИИ',
      blocks: [{ type: 'paragraph', text: 'Рост 18%' }],
    },
    {
      kind: 'content',
      title: 'Год 2026',
      blocks: [{ type: 'paragraph', text: 'за год' }],
    },
  ]);
  assert.deepEqual(planPreservesDraft(draft, candidate), { ok: true });

  // Coverage boundary: 1 of 2 significant words -> 0.5 -> ok; 0 of 2 -> word_coverage.
  const thresholdDraft = planOf([{ title: 'Альфа бета', blocks: [] }]);
  const half = planOf([{ title: 'Альфа', blocks: [] }]);
  const none = planOf([{ title: 'Гамма', blocks: [] }]);
  assert.deepEqual(planPreservesDraft(thresholdDraft, half), { ok: true });
  assert.deepEqual(planPreservesDraft(thresholdDraft, none), {
    ok: false,
    reason: 'word_coverage',
  });
});

test('planPreservesDraft: rejects removed/reordered/lost numbers', () => {
  // Fewer slides -> slides_removed.
  const twoSlides = planOf([
    { title: 'Первый 2025', blocks: [] },
    { title: 'Второй 2026', blocks: [] },
  ]);
  const oneSlide = planOf([{ title: 'Первый 2025 2026', blocks: [] }]);
  assert.deepEqual(planPreservesDraft(twoSlides, oneSlide), {
    ok: false,
    reason: 'slides_removed',
  });

  // Reordered slides with different numbers -> numbers_missing.
  const ordered = planOf([
    { title: 'Год 2025', blocks: [] },
    { title: 'Год 2026', blocks: [] },
  ]);
  const reordered = planOf([
    { title: 'Год 2026', blocks: [] },
    { title: 'Год 2025', blocks: [] },
  ]);
  assert.deepEqual(planPreservesDraft(ordered, reordered), {
    ok: false,
    reason: 'numbers_missing',
  });

  // Lost number -> numbers_missing.
  const withNumber = planOf([{ title: 'Год 2026', blocks: [] }]);
  const withoutNumber = planOf([{ title: 'Год', blocks: [] }]);
  assert.deepEqual(planPreservesDraft(withNumber, withoutNumber), {
    ok: false,
    reason: 'numbers_missing',
  });

  // Multiplicity: 2026 2026 requires two occurrences.
  const doubled = planOf([{ title: 'Отчёт 2026 2026', blocks: [] }]);
  const single = planOf([{ title: 'Отчёт 2026', blocks: [] }]);
  assert.deepEqual(planPreservesDraft(doubled, single), {
    ok: false,
    reason: 'numbers_missing',
  });

  // 18,5 and 18.5 are different tokens; both must be present.
  const decimals = planOf([
    { title: 'Рост', blocks: [{ type: 'paragraph', text: 'Значения 18,5 и 18.5' }] },
  ]);
  const onlyComma = planOf([
    { title: 'Рост', blocks: [{ type: 'paragraph', text: '18,5' }] },
  ]);
  const both = planOf([
    { title: 'Рост', blocks: [{ type: 'paragraph', text: '18,5 и 18.5' }] },
  ]);
  assert.deepEqual(planPreservesDraft(decimals, onlyComma), {
    ok: false,
    reason: 'numbers_missing',
  });
  assert.deepEqual(planPreservesDraft(decimals, both), { ok: true });

  // percent is excluded: changing percent does not break preservation when value is kept.
  const barsDraft = planOf([
    {
      title: 'Метрика',
      blocks: [{ type: 'bars', items: [{ label: 'Node', value: '18%', percent: 18 }] }],
    },
  ]);
  const barsCandidate = planOf([
    {
      title: 'Метрика',
      blocks: [{ type: 'bars', items: [{ label: 'Node', value: '18%', percent: 90 }] }],
    },
  ]);
  assert.deepEqual(planPreservesDraft(barsDraft, barsCandidate), { ok: true });

  // notes are excluded: adding words to notes does not rescue low coverage.
  const notesDraft = planOf([{ title: 'Альфа бета гамма дельта', blocks: [] }]);
  const notesCandidate = planOf([
    { title: 'Альфа', notes: 'бета гамма дельта', blocks: [] },
  ]);
  assert.deepEqual(planPreservesDraft(notesDraft, notesCandidate), {
    ok: false,
    reason: 'word_coverage',
  });
});

test('planPreservesDraft: unicode words and zero significant words', () => {
  // Review Focus 2: [\p{L}]{4,} with u flag; short words ignored; lowercase match.
  const draft = planOf([
    {
      title: 'Ёлка 2026 2026',
      blocks: [{ type: 'paragraph', text: 'Код 1 и 1' }],
    },
  ]);
  const okCandidate = planOf([
    {
      title: 'ёлка',
      blocks: [{ type: 'paragraph', text: '2026 2026 1 1' }],
    },
  ]);
  assert.deepEqual(planPreservesDraft(draft, okCandidate), { ok: true });

  const badCandidate = planOf([
    {
      title: 'Год',
      blocks: [{ type: 'paragraph', text: '2026 2026 1 1' }],
    },
  ]);
  assert.deepEqual(planPreservesDraft(draft, badCandidate), {
    ok: false,
    reason: 'word_coverage',
  });

  // No significant words -> coverage is 1 (no division by zero).
  const zeroDraft = planOf([{ title: 'Шаг 1, 2', blocks: [] }]);
  const zeroCandidate = planOf([{ title: 'Другой 1, 2', blocks: [] }]);
  assert.deepEqual(planPreservesDraft(zeroDraft, zeroCandidate), { ok: true });
});

const SVG_A = '<svg viewBox="0 0 10 10"><rect x="0" y="0" width="2" height="2"/></svg>';
const SVG_A2 = '<svg viewBox="0 0 10 10"><rect x="0" y="0" width="3" height="3"/></svg>';
const SVG_B = '<svg viewBox="0 0 10 10"><circle cx="5" cy="5" r="2"/></svg>';

test('planPreservesDraft: rejects svg removal/change/duplication/insertion', () => {
  const draft = planOf([
    {
      title: 'Диаграмма',
      blocks: [{ type: 'visual', label: 'График', svg: SVG_A }],
    },
  ]);
  const withoutSvg = planOf([
    {
      title: 'Диаграмма',
      blocks: [{ type: 'visual', label: 'График' }],
    },
  ]);
  assert.deepEqual(planPreservesDraft(draft, withoutSvg), {
    ok: false,
    reason: 'images_changed',
  });

  const changedSvg = planOf([
    {
      title: 'Диаграмма',
      blocks: [{ type: 'visual', label: 'График', svg: SVG_A2 }],
    },
  ]);
  assert.deepEqual(planPreservesDraft(draft, changedSvg), {
    ok: false,
    reason: 'images_changed',
  });

  const duplicatedSvg = planOf([
    {
      title: 'Диаграмма',
      blocks: [
        { type: 'visual', label: 'График', svg: SVG_A },
        { type: 'visual', label: 'График', svg: SVG_A },
      ],
    },
  ]);
  assert.deepEqual(planPreservesDraft(draft, duplicatedSvg), {
    ok: false,
    reason: 'images_changed',
  });

  const insertedSvg = planOf([
    {
      title: 'Диаграмма',
      blocks: [
        { type: 'visual', label: 'График', svg: SVG_A },
        { type: 'visual', label: 'График', svg: SVG_B },
      ],
    },
  ]);
  assert.deepEqual(planPreservesDraft(draft, insertedSvg), {
    ok: false,
    reason: 'images_changed',
  });
});

test('planPreservesDraft: rejects svg injected into tail candidate slides', () => {
  // Review Focus 1: tail slide not consumed by greedy loop still carries foreign svg.
  const draft = planOf([
    {
      title: 'Отчёт',
      blocks: [{ type: 'visual', label: 'График', svg: SVG_A }],
    },
  ]);
  const candidate = planOf([
    {
      title: 'Отчёт',
      blocks: [{ type: 'visual', label: 'График', svg: SVG_A }],
    },
    {
      title: 'Отчёт',
      blocks: [{ type: 'visual', label: 'График', svg: SVG_B }],
    },
  ]);
  assert.deepEqual(planPreservesDraft(draft, candidate), {
    ok: false,
    reason: 'images_changed',
  });
});

test('planPreservesDraft: accepts split slide keeping svg and reworded label', () => {
  const draft = planOf([
    {
      title: 'Годовой отчёт',
      blocks: [
        { type: 'paragraph', text: 'Рост выручки 18' },
        { type: 'visual', label: 'Диаграмма роста', svg: SVG_A },
      ],
    },
  ]);
  const candidate = planOf([
    {
      title: 'Годовой отчёт',
      blocks: [{ type: 'paragraph', text: 'Рост выручки 18' }],
    },
    {
      title: 'Диаграмма',
      blocks: [{ type: 'visual', label: 'График выручки', svg: SVG_A }],
    },
  ]);
  assert.deepEqual(planPreservesDraft(draft, candidate), { ok: true });
});

test('planPreservesDraft: svg content invisible to text checks', () => {
  const svgWithSecrets =
    '<svg viewBox="0 0 10 10"><text>777 секретных данных</text></svg>';
  const draft = planOf([
    {
      title: 'Схема',
      blocks: [{ type: 'visual', label: 'График', svg: svgWithSecrets }],
    },
  ]);
  const candidate = planOf([
    {
      title: 'Схема',
      blocks: [{ type: 'visual', label: 'График', svg: svgWithSecrets }],
    },
  ]);
  assert.deepEqual(planPreservesDraft(draft, candidate), { ok: true });

  // Non-string svg values are ignored when collecting multisets.
  const rawDraft = {
    version: 1,
    slides: [{ title: 'Схема', blocks: [{ type: 'visual', label: 'График' }] }],
  };
  const rawCandidate = {
    version: 1,
    slides: [{ title: 'Схема', blocks: [{ type: 'visual', label: 'График', svg: 123 }] }],
  };
  assert.deepEqual(planPreservesDraft(rawDraft, rawCandidate), { ok: true });
});

function minimalPlan() {
  return planOf([
    {
      kind: 'content',
      title: 'Первый слайд',
      lead: 'Ключевая мысль',
      blocks: [
        { type: 'paragraph', text: 'Абзац текста' },
        { type: 'bullets', ordered: false, items: ['Пункт 1', 'Пункт 2'] },
      ],
    },
    { kind: 'content', title: 'Второй слайд', blocks: [] },
  ]);
}

function notesPlan() {
  return planOf([
    {
      kind: 'content',
      title: 'Слайд с заметками',
      lead: 'Лид первого',
      note: 'Сноска первого',
      notes: 'Секретные заметки докладчика',
      blocks: [{ type: 'paragraph', text: 'Абзац первого' }],
    },
    {
      kind: 'group-intro',
      title: 'Разделитель',
      lead: 'Лид второго',
      note: 'Сноска второго',
      blocks: [{ type: 'bullets', ordered: false, items: ['Пункт второго'] }],
    },
  ]);
}

function allBlocksPlan() {
  return planOf([
    {
      kind: 'content',
      title: 'Все блоки',
      lead: 'Лид со всеми блоками',
      note: 'Нижняя сноска',
      notes: 'Заметки со всех сторон',
      blocks: [
        { type: 'paragraph', text: 'Абзац' },
        { type: 'bullets', ordered: false, items: ['Пункт 1', 'Пункт 2'] },
        { type: 'bullets', ordered: true, items: ['Шаг 1', 'Шаг 2'] },
        { type: 'stats', items: [{ value: '3', label: 'файла' }, { value: '18%', label: 'рост' }] },
        { type: 'bars', items: [{ label: 'Node', value: '18%', percent: 18 }, { label: 'Пусто', value: '0%', percent: 0 }] },
        { type: 'steps', items: [{ num: '1', text: 'Первый шаг' }] },
        {
          type: 'pros-cons',
          pros: { title: 'За', items: ['Плюс 1'] },
          cons: { title: 'Против', items: ['Минус 1'] },
        },
        { type: 'visual', label: 'Подпись к графику' },
      ],
    },
  ]);
}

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

test('buildPptx: minimal plan yields valid package without notes parts', () => {
  const plan = minimalPlan();
  const buf = buildPptx(plan);
  assert.equal(buf[0], 0x50);
  assert.deepEqual(validatePptx(buf), { ok: true });

  const zip = readZip(buf);
  const names = [...zip.keys()];
  for (const name of ALWAYS_PARTS) assert.ok(zip.has(name), `missing ${name}`);
  assert.ok(zip.has('ppt/slides/slide1.xml'));
  assert.ok(zip.has('ppt/slides/_rels/slide1.xml.rels'));
  assert.ok(zip.has('ppt/slides/slide2.xml'));
  assert.ok(zip.has('ppt/slides/_rels/slide2.xml.rels'));

  assert.equal(names.some((n) => n.startsWith('ppt/notesSlides/')), false);
  assert.equal(names.some((n) => n.startsWith('ppt/notesMasters/')), false);
  assert.equal(zip.has('ppt/theme/theme2.xml'), false);

  const presentation = zip.get('ppt/presentation.xml').data.toString('utf8');
  assert.match(presentation, /<p:sldSz cx="12192000" cy="6858000" type="screen16x9"\/>/);
  assert.equal((presentation.match(/<p:sldId /g) || []).length, 2);
  assert.ok(presentation.includes('p:defaultTextStyle'));
  assert.equal(presentation.includes('p:notesMasterIdLst'), false);

  const app = zip.get('docProps/app.xml').data.toString('utf8');
  assert.ok(app.includes('<Slides>2</Slides>'));

  const presRels = zip.get('ppt/_rels/presentation.xml.rels').data.toString('utf8');
  for (const suffix of ['slide', 'slideMaster', 'presProps', 'viewProps', 'tableStyles', 'theme']) {
    assert.ok(
      presRels.includes(`http://schemas.openxmlformats.org/officeDocument/2006/relationships/${suffix}`),
      `presentation rels missing ${suffix}`
    );
  }

  const s1 = slideXml(validParts(plan), 1);
  for (const text of ['Первый слайд', 'Абзац текста', 'Пункт 1', 'Пункт 2']) {
    assert.ok(s1.includes(text), `slide1 missing ${text}`);
  }
  assert.equal(s1.includes('hlinkClick'), false);
  assert.equal(s1.includes('oleObj'), false);
  const allRels = names
    .filter((n) => n.endsWith('.rels'))
    .map((n) => zip.get(n).data.toString('utf8'))
    .join('\n');
  assert.equal(allRels.includes('TargetMode="External"'), false);

  // Store-only repackage must still validate (method 0 supported).
  const storeEntries = new Map();
  for (const [name, entry] of zip) storeEntries.set(name, entry.data);
  const storeZip = makeZip(storeEntries, { method: 0 });
  assert.deepEqual(validatePptx(storeZip), { ok: true });
});

test('buildPptx: notes only for slides with notes, note at bottom, presentation order', () => {
  const plan = notesPlan();
  const buf = buildPptx(plan);
  assert.deepEqual(validatePptx(buf), { ok: true });
  const parts = validParts(plan);
  const names = [...parts.keys()];

  assert.ok(parts.has('ppt/notesSlides/notesSlide1.xml'));
  assert.ok(parts.has('ppt/notesSlides/_rels/notesSlide1.xml.rels'));
  assert.equal(parts.has('ppt/notesSlides/notesSlide2.xml'), false);
  assert.equal(parts.has('ppt/notesSlides/_rels/notesSlide2.xml.rels'), false);

  const ns1Rels = xmlText(parts, 'ppt/notesSlides/_rels/notesSlide1.xml.rels');
  assert.ok(ns1Rels.includes('/relationships/notesMaster'));
  assert.ok(ns1Rels.includes('Target="../notesMasters/notesMaster1.xml"'));
  assert.ok(ns1Rels.includes('/relationships/slide'));
  assert.ok(ns1Rels.includes('Target="../slides/slide1.xml"'));

  const notesMaster = xmlText(parts, 'ppt/notesMasters/notesMaster1.xml');
  assert.ok(notesMaster.includes('<p:ph type="body"'));
  const notesMasterRels = xmlText(parts, 'ppt/notesMasters/_rels/notesMaster1.xml.rels');
  assert.ok(notesMasterRels.includes('Target="../theme/theme2.xml"'));

  const presentation = xmlText(parts, 'ppt/presentation.xml');
  assert.ok(presentation.includes('p:notesMasterIdLst'));
  const iMaster = presentation.indexOf('p:sldMasterIdLst');
  const iNotesMaster = presentation.indexOf('p:notesMasterIdLst');
  const iSlides = presentation.indexOf('p:sldIdLst');
  const iSz = presentation.indexOf('p:sldSz');
  const iNotesSz = presentation.indexOf('p:notesSz');
  const iDefault = presentation.indexOf('p:defaultTextStyle');
  assert.ok(iMaster < iNotesMaster && iNotesMaster < iSlides && iSlides < iSz && iSz < iNotesSz && iNotesSz < iDefault);

  const ns1 = notesXml(parts, 1);
  assert.ok(ns1.includes('Секретные заметки докладчика'));
  assert.equal(slideXml(parts, 1).includes('Секретные заметки докладчика'), false);
  assert.ok(slideXml(parts, 1).includes('Сноска первого'));
  assert.ok(slideXml(parts, 2).includes('Сноска второго'));

  const ct = xmlText(parts, '[Content_Types].xml');
  assert.ok(ct.includes('PartName="/ppt/notesMasters/notesMaster1.xml"'));
  assert.ok(ct.includes('PartName="/ppt/theme/theme2.xml"'));
  assert.ok(ct.includes('PartName="/ppt/notesSlides/notesSlide1.xml"'));

  // note is below every lead/block shape on both slide kinds.
  const shapesOf = (xml) => {
    const out = [];
    const re = /<p:sp>([\s\S]*?)<\/p:sp>/g;
    let m = re.exec(xml);
    while (m) {
      const body = m[1];
      const off = /<a:off x="(\d+)" y="(\d+)"\/>/.exec(body);
      const texts = [...body.matchAll(/<a:t>([\s\S]*?)<\/a:t>/g)].map((x) => x[1]);
      if (off) out.push({ y: Number(off[2]), texts });
      m = re.exec(xml);
    }
    return out;
  };
  for (const [slideIndex, noteText] of [[1, 'Сноска первого'], [2, 'Сноска второго']]) {
    const shapes = shapesOf(slideXml(parts, slideIndex));
    const noteShape = shapes.find((s) => s.texts.some((t) => t.includes(noteText)));
    assert.ok(noteShape, `note shape not found on slide ${slideIndex}`);
    const others = shapes.filter((s) => s !== noteShape && s.texts.length > 0 && s.texts.some((t) => t.trim() !== ''));
    assert.ok(others.length > 0);
    const maxOtherY = Math.max(...others.map((s) => s.y));
    assert.ok(noteShape.y > maxOtherY, `note y ${noteShape.y} must exceed ${maxOtherY} on slide ${slideIndex}`);
  }
});

test('buildPptx: escapes xml text and strips illegal control characters', () => {
  const plan = planOf([
    {
      kind: 'content',
      title: 'A & B <x> "q" \'s\'\u0001\u000b',
      blocks: [{ type: 'paragraph', text: 'Текст & ещё' }],
    },
  ]);
  const parts = validParts(plan);
  const s1 = slideXml(parts, 1);
  assert.deepEqual(validatePptx(buildPptx(plan)), { ok: true });
  assert.ok(s1.includes('&amp;'));
  assert.ok(s1.includes('&lt;'));
  assert.ok(s1.includes('&gt;'));
  assert.equal(s1.includes('\u0001'), false);
  assert.equal(s1.includes('\u000b'), false);
  assert.equal(s1.includes('<x>'), false);
  const decoded = s1
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, '&');
  assert.ok(decoded.includes('A & B <x> "q" \'s\''));
  assert.ok(decoded.includes('Текст & ещё'));
});

test('buildPptx: deterministic bytes', () => {
  const plan = allBlocksPlan();
  assert.deepEqual(buildPptx(plan), buildPptx(plan));
});

test('buildPptx: invalid plan throws INVALID_PLAN', () => {
  assert.throws(
    () => buildPptx({ version: 2, slides: [] }),
    (e) => e instanceof PptxError && e.code === 'INVALID_PLAN'
  );
});

test('buildPptx: oversized xml throws BUILD_FAILED before zip', () => {
  const item = '&'.repeat(2790);
  const items = Array.from({ length: 50 }, () => item);
  const blocks = Array.from({ length: 30 }, () => ({ type: 'bullets', items }));
  const plan = { version: 1, slides: [{ title: 'Большой', blocks }] };
  assert.equal(validatePlan(plan).ok, true);
  assert.throws(
    () => buildPptx(plan),
    (e) => e instanceof PptxError && e.code === 'BUILD_FAILED'
  );
});

const IMAGE_REL_TYPE =
  'http://schemas.openxmlformats.org/officeDocument/2006/relationships/image';
const PIC_XML =
  '<p:pic><p:nvPicPr><p:cNvPr id="9" name="Picture 9" descr="Рисунок"/>' +
  '<p:cNvPicPr><a:picLocks noChangeAspect="1"/></p:cNvPicPr><p:nvPr/></p:nvPicPr>' +
  '<p:blipFill><a:blip r:embed="rId2"/><a:stretch><a:fillRect/></a:stretch></p:blipFill>' +
  '<p:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="100" cy="100"/></a:xfrm>' +
  '<a:prstGeom prst="rect"><a:avLst/></a:prstGeom></p:spPr></p:pic>';

function makeFakePng(width, height) {
  const buf = Buffer.alloc(24);
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(buf, 0);
  buf.writeUInt32BE(13, 8);
  buf.write('IHDR', 12, 'ascii');
  buf.writeUInt32BE(width, 16);
  buf.writeUInt32BE(height, 20);
  return buf;
}

function validMediaParts() {
  const parts = validParts(minimalPlan());
  const ct = replaceOnce(
    xmlText(parts, '[Content_Types].xml'),
    '<Default Extension="xml" ContentType="application/xml"/>',
    '<Default Extension="xml" ContentType="application/xml"/>' +
      '<Default Extension="png" ContentType="image/png"/>'
  );
  let next = withPart(parts, '[Content_Types].xml', ct);
  const rels = replaceOnce(
    xmlText(next, 'ppt/slides/_rels/slide1.xml.rels'),
    '</Relationships>',
    `<Relationship Id="rId2" Type="${IMAGE_REL_TYPE}" Target="../media/image1.png"/>` +
      '</Relationships>'
  );
  next = withPart(next, 'ppt/slides/_rels/slide1.xml.rels', rels);
  const slide = replaceOnce(
    xmlText(next, 'ppt/slides/slide1.xml'),
    '</p:spTree>',
    `${PIC_XML}</p:spTree>`
  );
  next = withPart(next, 'ppt/slides/slide1.xml', slide);
  next.set('ppt/media/image1.png', makeFakePng(800, 600));
  return next;
}

test('validatePptx: accepts hand-built package with media', () => {
  const parts = validMediaParts();
  assert.deepEqual(validatePptx(makeZip(parts)), { ok: true });
});

test('validatePptx: rejects invalid png signature/IHDR/dims/oversize', () => {
  const base = validMediaParts();
  const cases = [];

  const badSignature = makeFakePng(800, 600);
  badSignature[0] = 0x00;
  cases.push(badSignature);

  const badIhdrLength = makeFakePng(800, 600);
  badIhdrLength.writeUInt32BE(12, 8);
  cases.push(badIhdrLength);

  const badIhdrType = makeFakePng(800, 600);
  badIhdrType.write('IHDX', 12, 'ascii');
  cases.push(badIhdrType);

  cases.push(makeFakePng(0, 600));
  cases.push(makeFakePng(800, 0));
  cases.push(makeFakePng(4097, 600));
  cases.push(makeFakePng(800, 4097));
  cases.push(makeFakePng(5000, 4000));
  cases.push(makeFakePng(4000, 4001));
  cases.push(
    Buffer.concat([makeFakePng(800, 600), Buffer.alloc(5 * 1024 * 1024)])
  );

  for (const png of cases) {
    const parts = new Map(base);
    parts.set('ppt/media/image1.png', png);
    const res = validatePptx(makeZip(parts));
    assert.equal(res.ok, false);
    assert.equal(res.reason, 'invalid_image');
  }
});

test('validatePptx: rejects media violations', () => {
  const base = validMediaParts();

  // Media present without <Default Extension="png" ContentType="image/png"/>.
  {
    const ct = replaceOnce(
      xmlText(base, '[Content_Types].xml'),
      '<Default Extension="png" ContentType="image/png"/>',
      ''
    );
    const res = validatePptx(makeZip(withPart(base, '[Content_Types].xml', ct)));
    assert.equal(res.ok, false);
    assert.equal(res.reason, 'invalid_image');
  }

  // Alien file in ppt/media/.
  {
    const parts = new Map(base);
    parts.set('ppt/media/other.txt', Buffer.from('x'));
    const res = validatePptx(makeZip(parts));
    assert.equal(res.ok, false);
    assert.equal(res.reason, 'invalid_image');
  }

  // Numbering gap: image2 without image1.
  {
    let parts = new Map(base);
    parts.delete('ppt/media/image1.png');
    parts.set('ppt/media/image2.png', makeFakePng(800, 600));
    const rels = replaceOnce(
      xmlText(parts, 'ppt/slides/_rels/slide1.xml.rels'),
      '../media/image1.png',
      '../media/image2.png'
    );
    parts = withPart(parts, 'ppt/slides/_rels/slide1.xml.rels', rels);
    const res = validatePptx(makeZip(parts));
    assert.equal(res.ok, false);
    assert.equal(res.reason, 'invalid_image');
  }

  // Orphan media: valid media part that no slide references.
  {
    const parts = validParts(minimalPlan());
    const ct = replaceOnce(
      xmlText(parts, '[Content_Types].xml'),
      '<Default Extension="xml" ContentType="application/xml"/>',
      '<Default Extension="xml" ContentType="application/xml"/>' +
        '<Default Extension="png" ContentType="image/png"/>'
    );
    const next = withPart(parts, '[Content_Types].xml', ct);
    next.set('ppt/media/image1.png', makeFakePng(800, 600));
    const res = validatePptx(makeZip(next));
    assert.equal(res.ok, false);
    assert.equal(res.reason, 'invalid_rel');
  }

  // Image relationship target resolving to a missing media part.
  {
    const rels = replaceOnce(
      xmlText(base, 'ppt/slides/_rels/slide1.xml.rels'),
      '../media/image1.png',
      '../media/image2.png'
    );
    const res = validatePptx(
      makeZip(withPart(base, 'ppt/slides/_rels/slide1.xml.rels', rels))
    );
    assert.equal(res.ok, false);
    assert.equal(res.reason, 'invalid_rel');
  }

  // Image relationship in presentation rels instead of slide rels.
  {
    const presRels = replaceOnce(
      xmlText(base, 'ppt/_rels/presentation.xml.rels'),
      '</Relationships>',
      `<Relationship Id="rId99" Type="${IMAGE_REL_TYPE}" Target="media/image1.png"/>` +
        '</Relationships>'
    );
    const res = validatePptx(
      makeZip(withPart(base, 'ppt/_rels/presentation.xml.rels', presRels))
    );
    assert.equal(res.ok, false);
    assert.equal(res.reason, 'invalid_rel');
  }
});

test('validatePptx: rejects pic/rel mismatches', () => {
  const base = validMediaParts();
  const slide1 = xmlText(base, 'ppt/slides/slide1.xml');
  const withSlide = (xml) => withPart(base, 'ppt/slides/slide1.xml', xml);

  // p:pic without a:blip/@r:embed.
  {
    const xml = replaceOnce(slide1, '<a:blip r:embed="rId2"/>', '<a:blip/>');
    const res = validatePptx(makeZip(withSlide(xml)));
    assert.equal(res.ok, false);
    assert.equal(res.reason, 'invalid_image');
  }

  // p:pic without p:blipFill.
  {
    const xml = replaceOnce(
      slide1,
      '<p:blipFill><a:blip r:embed="rId2"/><a:stretch><a:fillRect/></a:stretch></p:blipFill>',
      ''
    );
    const res = validatePptx(makeZip(withSlide(xml)));
    assert.equal(res.ok, false);
    assert.equal(res.reason, 'invalid_image');
  }

  // r:embed to a non-existent rId.
  {
    const xml = replaceOnce(slide1, 'r:embed="rId2"', 'r:embed="rId99"');
    const res = validatePptx(makeZip(withSlide(xml)));
    assert.equal(res.ok, false);
    assert.equal(res.reason, 'invalid_rel');
  }

  // r:embed to the slideLayout relationship.
  {
    const xml = replaceOnce(slide1, 'r:embed="rId2"', 'r:embed="rId1"');
    const res = validatePptx(makeZip(withSlide(xml)));
    assert.equal(res.ok, false);
    assert.equal(res.reason, 'invalid_image');
  }

  // Image relationship not used by any p:pic.
  {
    const xml = replaceOnce(slide1, PIC_XML, '');
    const res = validatePptx(makeZip(withSlide(xml)));
    assert.equal(res.ok, false);
    assert.equal(res.reason, 'invalid_rel');
  }
});

test('validatePptx: package without media still passes', () => {
  const plan = minimalPlan();
  const buf = buildPptx(plan);
  assert.deepEqual(validatePptx(buf), { ok: true });
  const parts = validParts(plan);
  assert.equal([...parts.keys()].some((n) => n.startsWith('ppt/media/')), false);
  assert.deepEqual(validatePptx(makeZip(parts)), { ok: true });
});

test('validatePptx: rejects empty, non-zip, truncated and oversized buffers', () => {
  const valid = buildPptx(minimalPlan());
  for (const bad of [Buffer.alloc(0), Buffer.from('not a zip'), valid.subarray(0, valid.length - 12)]) {
    const res = validatePptx(bad);
    assert.equal(res.ok, false);
    assert.equal(typeof res.reason, 'string');
  }
  assert.deepEqual(validatePptx(Buffer.alloc(MAX_PPTX_BYTES + 1)), {
    ok: false,
    reason: 'too_large',
  });
});

function corruptFirstEntry(zipBuf) {
  const buf = Buffer.from(zipBuf);
  let eocd = buf.length - 22;
  while (buf.readUInt32LE(eocd) !== 0x06054b50) eocd -= 1;
  const cdOffset = buf.readUInt32LE(eocd + 16);
  const localOffset = buf.readUInt32LE(cdOffset + 42);
  const lNameLen = buf.readUInt16LE(localOffset + 26);
  const lExtraLen = buf.readUInt16LE(localOffset + 28);
  const dataStart = localOffset + 30 + lNameLen + lExtraLen;
  buf[dataStart] ^= 0xff;
  return buf;
}

test('validatePptx: rejects corrupted crc and malformed zip names', () => {
  const parts = validParts(minimalPlan());
  const store = makeZip(parts, { method: 0 });
  assert.deepEqual(validatePptx(store), { ok: true });
  assert.deepEqual(validatePptx(corruptFirstEntry(store)), {
    ok: false,
    reason: 'crc_mismatch',
  });

  const evil = new Map(parts);
  evil.set('../evil.xml', Buffer.from('<x/>'));
  const res = validatePptx(makeZip(evil));
  assert.deepEqual(res, { ok: false, reason: 'invalid_zip' });
});

test('validatePptx: rejects missing parts and overrides', () => {
  const parts = validParts(minimalPlan());
  const ct = parts.get('[Content_Types].xml').toString('utf8');

  const cases = [];
  cases.push(withoutPart(parts, '[Content_Types].xml'));
  cases.push(withoutPart(parts, 'ppt/presentation.xml'));
  cases.push(withoutPart(parts, 'ppt/slides/slide1.xml'));
  cases.push(withoutPart(parts, 'ppt/slides/_rels/slide1.xml.rels'));
  cases.push(
    withPart(
      parts,
      '[Content_Types].xml',
      ct.replace(
        /<Override PartName="\/ppt\/slides\/slide1\.xml" ContentType="[^"]*"\/>/,
        ''
      )
    )
  );
  cases.push(
    withPart(
      parts,
      '[Content_Types].xml',
      ct.replace(
        /(<Override PartName="\/ppt\/slides\/slide1\.xml" ContentType=")[^"]*(")/,
        '$1application/vnd.openxmlformats-officedocument.theme+xml$2'
      )
    )
  );
  cases.push(
    withPart(
      parts,
      '[Content_Types].xml',
      ct.replace(/<Default Extension="rels" ContentType="[^"]*"\/>/, '')
    )
  );

  for (const mutated of cases) {
    const res = validatePptx(makeZip(mutated));
    assert.equal(res.ok, false, res.reason);
    assert.equal(typeof res.reason, 'string');
  }
});

test('validatePptx: rejects bad xml and missing required elements', () => {
  const parts = validParts(minimalPlan());
  const pres = xmlText(parts, 'ppt/presentation.xml');
  const master = xmlText(parts, 'ppt/slideMasters/slideMaster1.xml');
  const theme = xmlText(parts, 'ppt/theme/theme1.xml');
  const s1 = slideXml(parts, 1);
  const cases = [];

  cases.push(withPart(parts, 'ppt/presentation.xml', pres.replace(/<p:sldSz[^>]*\/>/, '')));
  cases.push(
    withPart(parts, 'ppt/presentation.xml', pres.replace('cx="12192000"', 'cx="1000"'))
  );
  cases.push(
    withPart(
      parts,
      'ppt/presentation.xml',
      pres.replace(/<p:defaultTextStyle>[\s\S]*?<\/p:defaultTextStyle>/, '')
    )
  );
  cases.push(withPart(parts, 'ppt/presentation.xml', pres.replace(/<p:notesSz[^>]*\/>/, '')));
  {
    const mStub = /(<p:sldMasterIdLst>[\s\S]*?<\/p:sldMasterIdLst>)/.exec(pres);
    const sStub = /(<p:sldIdLst>[\s\S]*?<\/p:sldIdLst>)/.exec(pres);
    assert.ok(mStub && sStub);
    const swapped = pres.replace(mStub[1], '@@M@@').replace(sStub[1], mStub[1]).replace('@@M@@', sStub[1]);
    cases.push(withPart(parts, 'ppt/presentation.xml', swapped));
  }
  cases.push(
    withPart(parts, 'ppt/slideMasters/slideMaster1.xml', master.replace(/<p:clrMap [^>]*\/>/, ''))
  );
  cases.push(
    withPart(
      parts,
      'ppt/slideMasters/slideMaster1.xml',
      master.replace(/<p:sldLayoutIdLst>[\s\S]*?<\/p:sldLayoutIdLst>/, '')
    )
  );
  cases.push(
    withPart(
      parts,
      'ppt/slideMasters/slideMaster1.xml',
      master.replace(/<p:txStyles>[\s\S]*?<\/p:txStyles>/, '')
    )
  );
  cases.push(
    withPart(
      parts,
      'ppt/theme/theme1.xml',
      theme.replace(/(<a:theme\b[^>]*?)\s+name="[^"]*"/, '$1')
    )
  );
  cases.push(
    withPart(parts, 'ppt/theme/theme1.xml', theme.replace(/<a:accent3>[\s\S]*?<\/a:accent3>/, ''))
  );
  {
    const minorStart = theme.indexOf('<a:minorFont>');
    assert.ok(minorStart !== -1);
    const before = theme.slice(0, minorStart);
    const after = theme.slice(minorStart).replace(/<a:ea\b[^>]*\/>/, '');
    cases.push(withPart(parts, 'ppt/theme/theme1.xml', before + after));
  }
  {
    const lnStart = theme.indexOf('<a:lnStyleLst>');
    const lnEnd = theme.indexOf('</a:lnStyleLst>');
    assert.ok(lnStart !== -1 && lnEnd !== -1);
    const inner = theme.slice(lnStart + '<a:lnStyleLst>'.length, lnEnd);
    const lastLn = inner.lastIndexOf('<a:ln ');
    assert.ok(lastLn !== -1);
    const trimmedInner = inner.slice(0, lastLn);
    const mutated =
      theme.slice(0, lnStart + '<a:lnStyleLst>'.length) +
      trimmedInner +
      theme.slice(lnEnd);
    cases.push(withPart(parts, 'ppt/theme/theme1.xml', mutated));
  }
  cases.push(withPart(parts, 'ppt/slides/slide1.xml', s1.replace('</p:sld>', '</p:sld')));
  cases.push(
    withPart(parts, 'ppt/slides/slide1.xml', s1.replace('Абзац текста', 'А & Б'))
  );
  cases.push(
    withPart(parts, 'ppt/slides/slide1.xml', s1.replace('Абзац текста', 'А < Б'))
  );

  for (const mutated of cases) {
    const res = validatePptx(makeZip(mutated));
    assert.equal(res.ok, false, `expected failure: ${res.ok}`);
    assert.equal(typeof res.reason, 'string');
  }
});

test('validatePptx: rejects broken rels, external targets, notes links and forbidden elements', () => {
  const plan = planOf([
    {
      kind: 'content',
      title: 'С заметками',
      notes: 'Заметки',
      blocks: [{ type: 'paragraph', text: 'Абзац' }],
    },
    { kind: 'content', title: 'Без заметок', blocks: [] },
  ]);
  const parts = validParts(plan);
  assert.deepEqual(validatePptx(buildPptx(plan)), { ok: true });
  const cases = [];

  const s1Rels = xmlText(parts, 'ppt/slides/_rels/slide1.xml.rels');
  cases.push(
    withPart(
      parts,
      'ppt/slides/_rels/slide1.xml.rels',
      s1Rels.replace('../slideLayouts/slideLayout1.xml', '../slideLayouts/slideLayout9.xml')
    )
  );
  cases.push(
    withPart(
      parts,
      'ppt/slides/_rels/slide1.xml.rels',
      s1Rels.replace('/relationships/slideLayout', '/relationships/theme')
    )
  );
  const presRels = xmlText(parts, 'ppt/_rels/presentation.xml.rels');
  cases.push(
    withPart(
      parts,
      'ppt/_rels/presentation.xml.rels',
      presRels.replace(
        '</Relationships>',
        '<Relationship Id="rId99" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="https://example.com" TargetMode="External"/></Relationships>'
      )
    )
  );
  const pres = xmlText(parts, 'ppt/presentation.xml');
  cases.push(
    withPart(
      parts,
      'ppt/presentation.xml',
      pres.replace(
        '</p:sldIdLst>',
        '<p:sldId id="299" r:id="rId97"/></p:sldIdLst>'
      )
    )
  );
  const nsRels = xmlText(parts, 'ppt/notesSlides/_rels/notesSlide1.xml.rels');
  cases.push(
    withPart(
      parts,
      'ppt/notesSlides/_rels/notesSlide1.xml.rels',
      nsRels.replace(/<Relationship [^>]*notesMaster[^>]*\/>/, '')
    )
  );
  cases.push(
    withPart(
      parts,
      'ppt/notesSlides/_rels/notesSlide1.xml.rels',
      nsRels.replace(/<Relationship [^>]*relationships\/slide"[^>]*\/>/, '')
    )
  );
  {
    let noMaster = withoutPart(parts, 'ppt/notesMasters/notesMaster1.xml');
    noMaster = withoutPart(noMaster, 'ppt/notesMasters/_rels/notesMaster1.xml.rels');
    noMaster = withPart(
      noMaster,
      'ppt/presentation.xml',
      pres.replace(/<p:notesMasterIdLst>[\s\S]*?<\/p:notesMasterIdLst>/, '')
    );
    noMaster = withPart(
      noMaster,
      'ppt/_rels/presentation.xml.rels',
      presRels.replace(/<Relationship [^>]*notesMaster[^>]*\/>/, '')
    );
    cases.push(noMaster);
  }
  {
    const s1 = slideXml(parts, 1);
    cases.push(
      withPart(
        parts,
        'ppt/slides/slide1.xml',
        s1.replace('</p:sp>', '<a:hlinkClick r:id="rId1"/></p:sp>')
      )
    );
    cases.push(
      withPart(parts, 'ppt/slides/slide1.xml', s1.replace('</p:sp>', '<p:oleObj/></p:sp>'))
    );
  }

  for (const mutated of cases) {
    const res = validatePptx(makeZip(mutated));
    assert.equal(res.ok, false, 'expected failure');
    assert.equal(typeof res.reason, 'string');
  }
});

test('writePptxAtomic: writes file and leaves no temp files', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pptx-atomic-'));
  try {
    const out = path.join(dir, 'deck.pptx');
    const buf = buildPptx(minimalPlan());
    writePptxAtomic(out, buf);
    assert.deepEqual(fs.readFileSync(out), buf);
    assert.deepEqual(fs.readdirSync(dir), ['deck.pptx']);

    const buf2 = buildPptx(allBlocksPlan());
    writePptxAtomic(out, buf2);
    assert.deepEqual(fs.readFileSync(out), buf2);
    assert.deepEqual(fs.readdirSync(dir), ['deck.pptx']);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('writePptxAtomic: directory target fails, preserves target and removes temp', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pptx-atomic-dir-'));
  try {
    const buf = buildPptx(minimalPlan());
    const dirTarget = path.join(root, 'target.pptx');
    fs.mkdirSync(dirTarget);
    assert.throws(() => writePptxAtomic(dirTarget, buf));
    assert.equal(fs.statSync(dirTarget).isDirectory(), true);
    assert.deepEqual(
      fs.readdirSync(root).filter((n) => n.startsWith('target.pptx.tmp-')),
      []
    );

    const ro = path.join(root, 'ro');
    fs.mkdirSync(ro);
    const target = path.join(ro, 'deck.pptx');
    const original = Buffer.from('original-bytes');
    fs.writeFileSync(target, original);
    fs.chmodSync(ro, 0o555);
    try {
      assert.throws(() => writePptxAtomic(target, buf));
      assert.deepEqual(fs.readFileSync(target), original);
      assert.deepEqual(fs.readdirSync(ro), ['deck.pptx']);
    } finally {
      fs.chmodSync(ro, 0o755);
    }
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('buildPptx: long note (6000 chars) stays in bottom zone within bounds', () => {
  const noteText = `Длинная сноска ${'а'.repeat(6000)}`.slice(0, 6000);
  const plan = {
    version: 1,
    slides: [
      {
        kind: 'content',
        title: 'Заголовок',
        lead: 'Лид',
        note: noteText,
        blocks: [{ type: 'paragraph', text: 'Абзац' }],
      },
    ],
  };
  assert.equal(validatePlan(plan).ok, true);
  const buf = buildPptx(plan);
  assert.deepEqual(validatePptx(buf), { ok: true });
  const shapes = slideShapesFromXml(slideXml(validParts(plan), 1));
  assertShapesInBounds(shapes);
  const noteIdx = shapes.findIndex((s) => s.texts.some((t) => t.startsWith('Длинная сноска')));
  assert.notEqual(noteIdx, -1, 'note shape must be present');
  const note = shapes[noteIdx];
  assert.ok(note.y >= 457200, `note y must respect top margin (${note.y})`);
  assert.ok(note.y + note.cy <= SLIDE_H, 'note must end within slide');
  for (let i = 0; i < shapes.length; i += 1) {
    if (i === noteIdx) continue;
    assert.ok(shapes[i].y < note.y, `shape ${i} y ${shapes[i].y} must be above note y ${note.y}`);
  }
});

test('buildPptx: maximum length note (16000 chars) stays within bounds', () => {
  const noteText = 'Сноска ' + 'б'.repeat(16000 - 'Сноска '.length);
  assert.equal(noteText.length, 16000);
  const plan = {
    version: 1,
    slides: [
      {
        kind: 'group-intro',
        title: 'Разделитель',
        note: noteText,
        blocks: [{ type: 'bullets', ordered: false, items: ['Пункт'] }],
      },
    ],
  };
  assert.equal(validatePlan(plan).ok, true);
  const buf = buildPptx(plan);
  assert.deepEqual(validatePptx(buf), { ok: true });
  const shapes = slideShapesFromXml(slideXml(validParts(plan), 1));
  assertShapesInBounds(shapes);
  const noteIdx = shapes.findIndex((s) => s.texts.some((t) => t.startsWith('Сноска')));
  assert.notEqual(noteIdx, -1, 'note shape must be present');
  const note = shapes[noteIdx];
  assert.ok(note.y >= 457200, `note y must respect top margin (${note.y})`);
  assert.ok(note.y + note.cy <= SLIDE_H, 'note must end within slide');
  for (let i = 0; i < shapes.length; i += 1) {
    if (i === noteIdx) continue;
    assert.ok(shapes[i].y < note.y, `shape ${i} y ${shapes[i].y} must be above note y ${note.y}`);
  }
});

test('buildPptx: long paragraph and bullets stay within bounds without zero-height shapes', () => {
  const plan = {
    version: 1,
    slides: [
      {
        kind: 'content',
        title: 'Длинный текст',
        note: 'Короткая сноска',
        blocks: [
          { type: 'paragraph', text: 'в'.repeat(6000) },
          {
            type: 'bullets',
            ordered: false,
            items: Array.from({ length: 20 }, (_, i) => `Пункт ${i} ${'г'.repeat(500)}`),
          },
        ],
      },
    ],
  };
  assert.equal(validatePlan(plan).ok, true);
  const buf = buildPptx(plan);
  assert.deepEqual(validatePptx(buf), { ok: true });
  const shapes = slideShapesFromXml(slideXml(validParts(plan), 1));
  assertShapesInBounds(shapes);
  for (const shape of shapes) {
    if (shape.texts.length > 0) {
      assert.ok(shape.cy > 0, `text shape must not have cy <= 0 (${shape.cy})`);
      assert.ok(shape.texts.some((t) => t.trim() !== ''), 'text shape must not be empty');
    }
  }
});

function partsFromZipBuffer(buf) {
  const entries = readZip(buf);
  const parts = new Map();
  for (const [name, entry] of entries) parts.set(name, entry.data);
  return parts;
}

function svgFixture(id) {
  return `<svg viewBox="0 0 960 420" aria-label="Иллюстрация"><rect x="0" y="0" width="${id}" height="10"/></svg>`;
}

function fakeRender(w, h, calls = null) {
  return (svg, opts) => {
    if (Array.isArray(calls)) calls.push({ svg, opts });
    return { ok: true, png: makeFakePng(w, h), renderer: 'sips' };
  };
}

function picBoxesFromXml(xml) {
  const boxes = [];
  const re = /<p:pic>([\s\S]*?)<\/p:pic>/g;
  let match = re.exec(xml);
  while (match) {
    const body = match[1];
    const box = /<a:off x="(-?\d+)" y="(-?\d+)"\/><a:ext cx="(-?\d+)" cy="(-?\d+)"\/>/.exec(body);
    if (box) {
      boxes.push({
        x: Number(box[1]),
        y: Number(box[2]),
        cx: Number(box[3]),
        cy: Number(box[4]),
        body,
      });
    }
    match = re.exec(xml);
  }
  return boxes;
}

test('buildPptx: embeds rendered svg as native picture', () => {
  const label = 'График & "схема"';
  const svg = svgFixture(1);
  const plan = planOf([
    {
      kind: 'content',
      title: 'Слайд с картинкой',
      blocks: [{ type: 'visual', label, svg }],
    },
  ]);
  const calls = [];
  const png = makeFakePng(1920, 840);
  const buf = buildPptx(plan, {
    renderSvg: (inputSvg, opts) => {
      calls.push({ svg: inputSvg, opts });
      return { ok: true, png, renderer: 'sips' };
    },
  });
  assert.deepEqual(validatePptx(buf), { ok: true });
  const parts = partsFromZipBuffer(buf);
  assert.ok(parts.has('ppt/media/image1.png'));
  assert.deepEqual(parts.get('ppt/media/image1.png'), png);

  const xml = xmlText(parts, 'ppt/slides/slide1.xml');
  assert.ok(xml.includes('<p:pic>'));
  assert.ok(xml.includes('r:embed="rId2"'));
  const escapedLabel = 'График &amp; &quot;схема&quot;';
  assert.ok(xml.includes(`<p:cNvPr id="3" name="Picture 3" descr="${escapedLabel}"/>`));
  assert.equal(xml.includes(`<a:t>${escapedLabel}</a:t>`), false);
  assert.equal(xml.includes(`<a:t>${label}</a:t>`), false);
  assert.equal(xml.includes('<a:hlinkClick'), false);
  assert.equal(xml.includes('r:link'), false);
  assert.equal(xml.includes('srcRect'), false);

  const rels = xmlText(parts, 'ppt/slides/_rels/slide1.xml.rels');
  assert.ok(rels.includes(`Type="${IMAGE_REL_TYPE}"`));
  assert.ok(rels.includes('Target="../media/image1.png"'));
  const ct = xmlText(parts, '[Content_Types].xml');
  assert.ok(ct.includes('<Default Extension="png" ContentType="image/png"/>'));

  assert.equal(calls.length, 1);
  assert.equal(calls[0].svg, svg);
});

test('buildPptx: dedupes identical svg to one media file', () => {
  const svg = svgFixture(1);
  const plan = planOf([
    { kind: 'content', title: 'Первый', blocks: [{ type: 'visual', label: 'Подпись A', svg }] },
    { kind: 'content', title: 'Второй', blocks: [{ type: 'visual', label: 'Подпись B', svg }] },
  ]);
  const calls = [];
  const buf = buildPptx(plan, { renderSvg: fakeRender(1920, 840, calls) });
  assert.deepEqual(validatePptx(buf), { ok: true });
  assert.equal(calls.length, 1);

  const parts = partsFromZipBuffer(buf);
  const mediaNames = [...parts.keys()].filter((n) => n.startsWith('ppt/media/'));
  assert.deepEqual(mediaNames, ['ppt/media/image1.png']);
  for (const idx of [1, 2]) {
    const xml = xmlText(parts, `ppt/slides/slide${idx}.xml`);
    assert.equal((xml.match(/<p:pic>/g) || []).length, 1);
    const rels = xmlText(parts, `ppt/slides/_rels/slide${idx}.xml.rels`);
    assert.ok(rels.includes('Target="../media/image1.png"'));
  }
  assert.ok(xmlText(parts, 'ppt/slides/slide1.xml').includes('descr="Подпись A"'));
  assert.ok(xmlText(parts, 'ppt/slides/slide2.xml').includes('descr="Подпись B"'));
});

test('buildPptx: render failure or exception keeps label card', () => {
  const plan = planOf([
    { kind: 'content', title: 'Первый', blocks: [{ type: 'visual', label: 'Подпись А', svg: svgFixture(1) }] },
    { kind: 'content', title: 'Второй', blocks: [{ type: 'visual', label: 'Подпись Б', svg: svgFixture(2) }] },
  ]);
  let calls = 0;
  const buf = buildPptx(plan, {
    renderSvg: (svg) => {
      calls += 1;
      if (svg === svgFixture(1)) return { ok: false, reason: 'failed' };
      throw new Error('boom');
    },
  });
  assert.deepEqual(validatePptx(buf), { ok: true });
  assert.equal(calls, 2);
  const parts = partsFromZipBuffer(buf);
  assert.equal([...parts.keys()].some((n) => n.startsWith('ppt/media/')), false);
  assert.equal(xmlText(parts, 'ppt/slides/slide1.xml').includes('<p:pic'), false);
  assert.equal(xmlText(parts, 'ppt/slides/slide2.xml').includes('<p:pic'), false);
  assert.ok(xmlText(parts, 'ppt/slides/slide1.xml').includes('<a:t>Подпись А</a:t>'));
  assert.ok(xmlText(parts, 'ppt/slides/slide2.xml').includes('<a:t>Подпись Б</a:t>'));
});

test('buildPptx: partial rendering mixes pictures and cards', () => {
  const plan = planOf([
    { kind: 'content', title: 'Первый', blocks: [{ type: 'visual', label: 'Подпись А', svg: svgFixture(1) }] },
    { kind: 'content', title: 'Второй', blocks: [{ type: 'visual', label: 'Подпись Б', svg: svgFixture(2) }] },
  ]);
  const buf = buildPptx(plan, {
    renderSvg: (svg) => {
      if (svg === svgFixture(1)) return { ok: true, png: makeFakePng(1920, 840), renderer: 'sips' };
      return { ok: false, reason: 'failed' };
    },
  });
  assert.deepEqual(validatePptx(buf), { ok: true });
  const parts = partsFromZipBuffer(buf);
  assert.deepEqual(
    [...parts.keys()].filter((n) => n.startsWith('ppt/media/')),
    ['ppt/media/image1.png']
  );
  assert.ok(xmlText(parts, 'ppt/slides/slide1.xml').includes('<p:pic>'));
  assert.equal(xmlText(parts, 'ppt/slides/slide2.xml').includes('<p:pic'), false);
  assert.ok(xmlText(parts, 'ppt/slides/slide2.xml').includes('<a:t>Подпись Б</a:t>'));
});

test('buildPptx: oversized or invalid png from renderer → label card', () => {
  const oversized = Buffer.concat([makeFakePng(800, 600), Buffer.alloc(5 * 1024 * 1024)]);
  const broken = Buffer.from('broken-png-data-broken-png-data', 'utf8');
  const plan = planOf([
    { kind: 'content', title: 'Первый', blocks: [{ type: 'visual', label: 'Подпись А', svg: svgFixture(1) }] },
    { kind: 'content', title: 'Второй', blocks: [{ type: 'visual', label: 'Подпись Б', svg: svgFixture(2) }] },
  ]);
  let calls = 0;
  const buf = buildPptx(plan, {
    renderSvg: (svg) => {
      calls += 1;
      if (svg === svgFixture(1)) return { ok: true, png: oversized, renderer: 'sips' };
      return { ok: true, png: broken, renderer: 'sips' };
    },
  });
  assert.equal(calls, 2);
  assert.deepEqual(validatePptx(buf), { ok: true });
  const parts = partsFromZipBuffer(buf);
  assert.equal([...parts.keys()].some((n) => n.startsWith('ppt/media/')), false);
  assert.equal(xmlText(parts, 'ppt/slides/slide1.xml').includes('<p:pic'), false);
  assert.equal(xmlText(parts, 'ppt/slides/slide2.xml').includes('<p:pic'), false);
  assert.ok(xmlText(parts, 'ppt/slides/slide1.xml').includes('<a:t>Подпись А</a:t>'));
  assert.ok(xmlText(parts, 'ppt/slides/slide2.xml').includes('<a:t>Подпись Б</a:t>'));
});

test('buildPptx: media budget and render cap degrade to labels', () => {
  // Budget: each PNG is <= MAX_IMAGE_BYTES (5MB), so exceeding the 12MB
  // cumulative budget requires a third valid PNG; the first two are kept.
  const chunkBytes = 4.5 * 1024 * 1024;
  const chunkPng = Buffer.concat([makeFakePng(800, 600), Buffer.alloc(chunkBytes - 24)]);
  const budgetPlan = planOf([
    { kind: 'content', title: 'Первый', blocks: [{ type: 'visual', label: 'Бюджет 1', svg: svgFixture(1) }] },
    { kind: 'content', title: 'Второй', blocks: [{ type: 'visual', label: 'Бюджет 2', svg: svgFixture(2) }] },
    { kind: 'content', title: 'Третий', blocks: [{ type: 'visual', label: 'Бюджет 3', svg: svgFixture(3) }] },
  ]);
  let budgetCalls = 0;
  const budgetBuf = buildPptx(budgetPlan, {
    renderSvg: () => {
      budgetCalls += 1;
      return { ok: true, png: chunkPng, renderer: 'sips' };
    },
  });
  assert.equal(budgetCalls, 3);
  assert.deepEqual(validatePptx(budgetBuf), { ok: true });
  const budgetParts = partsFromZipBuffer(budgetBuf);
  assert.deepEqual(
    [...budgetParts.keys()].filter((n) => n.startsWith('ppt/media/')).sort(),
    ['ppt/media/image1.png', 'ppt/media/image2.png']
  );
  assert.ok(xmlText(budgetParts, 'ppt/slides/slide1.xml').includes('<p:pic>'));
  assert.ok(xmlText(budgetParts, 'ppt/slides/slide2.xml').includes('<p:pic>'));
  assert.equal(xmlText(budgetParts, 'ppt/slides/slide3.xml').includes('<p:pic'), false);
  assert.ok(xmlText(budgetParts, 'ppt/slides/slide3.xml').includes('<a:t>Бюджет 3</a:t>'));

  // Render cap: 101 unique SVGs, only the first 100 are rendered.
  const slides = [];
  let counter = 0;
  for (let s = 0; s < 4; s += 1) {
    const blocks = [];
    const count = s === 3 ? 11 : 30;
    for (let b = 0; b < count; b += 1) {
      counter += 1;
      blocks.push({ type: 'visual', label: `Кадр ${counter}`, svg: svgFixture(counter) });
    }
    slides.push({ kind: 'content', title: `Слайд ${s + 1}`, blocks });
  }
  assert.equal(counter, 101);
  const capPlan = planOf(slides);
  const capCalls = [];
  const capBuf = buildPptx(capPlan, { renderSvg: fakeRender(1920, 840, capCalls) });
  assert.equal(capCalls.length, 100);
  assert.deepEqual(validatePptx(capBuf), { ok: true });
  const capParts = partsFromZipBuffer(capBuf);
  const capMedia = [...capParts.keys()].filter((n) => n.startsWith('ppt/media/'));
  assert.equal(capMedia.length, 100);
  assert.ok(capParts.has('ppt/media/image100.png'));
  assert.equal(capParts.has('ppt/media/image101.png'), false);
  let picCount = 0;
  for (let i = 1; i <= 4; i += 1) {
    const xml = xmlText(capParts, `ppt/slides/slide${i}.xml`);
    picCount += (xml.match(/<p:pic>/g) || []).length;
  }
  assert.equal(picCount, 100);
  const lastXml = xmlText(capParts, 'ppt/slides/slide4.xml');
  assert.equal((lastXml.match(/<p:pic>/g) || []).length, 10);
  assert.ok(lastXml.includes('<a:t>Кадр 101</a:t>'));
});

test('buildPptx passes shared deadline and disabled set to renderer', () => {
  const plan = planOf([
    { kind: 'content', title: 'Первый', blocks: [{ type: 'visual', label: 'А', svg: svgFixture(1) }] },
    { kind: 'content', title: 'Второй', blocks: [{ type: 'visual', label: 'Б', svg: svgFixture(2) }] },
  ]);
  const seen = [];
  const before = Date.now();
  const buf = buildPptx(plan, {
    renderSvg: (svg, opts) => {
      seen.push({ deadline: opts.deadline, disabled: opts.disabled, sizeBefore: opts.disabled.size });
      opts.disabled.add('sips');
      return { ok: false, reason: 'failed' };
    },
  });
  const after = Date.now();
  assert.deepEqual(validatePptx(buf), { ok: true });
  assert.equal(seen.length, 2);
  assert.equal(typeof seen[0].deadline, 'number');
  assert.ok(seen[0].deadline >= before + 60000, 'deadline >= build start + 60000');
  assert.ok(seen[0].deadline <= after + 60000, 'deadline <= build end + 60000');
  assert.equal(seen[1].deadline, seen[0].deadline);
  assert.ok(seen[0].disabled instanceof Set);
  assert.equal(seen[0].disabled, seen[1].disabled);
  assert.equal(seen[0].sizeBefore, 0);
  assert.equal(seen[1].sizeBefore, 1);
  assert.ok(seen[1].disabled.has('sips'));
});

test('buildPptx: picture layout stays in bounds with preserved aspect', () => {
  const plan = planOf([
    {
      kind: 'content',
      title: 'Картинка',
      blocks: [{ type: 'visual', label: 'Схема', svg: svgFixture(1) }],
    },
  ]);
  const buf = buildPptx(plan, { renderSvg: fakeRender(1920, 840) });
  assert.deepEqual(validatePptx(buf), { ok: true });
  const parts = partsFromZipBuffer(buf);
  const boxes = picBoxesFromXml(xmlText(parts, 'ppt/slides/slide1.xml'));
  assert.equal(boxes.length, 1);
  const { x, y, cx, cy } = boxes[0];
  for (const value of [x, y, cx, cy]) assert.ok(Number.isInteger(value));
  assert.ok(x >= 0, `x >= 0 (${x})`);
  assert.ok(y >= 0, `y >= 0 (${y})`);
  assert.ok(cx > 0 && cy > 0, `cx/cy > 0 (${cx}/${cy})`);
  assert.ok(x + cx <= SLIDE_W, `x+cx <= ${SLIDE_W} (${x + cx})`);
  assert.ok(y + cy <= SLIDE_H, `y+cy <= ${SLIDE_H} (${y + cy})`);
  assert.ok(
    Math.abs(cx - (1920 * cy) / 840) <= 1,
    `aspect preserved: cx=${cx}, cy=${cy}`
  );
});

test('buildPptx: plan without svg produces package without media', () => {
  const plan = allBlocksPlan();
  const buf = buildPptx(plan);
  assert.deepEqual(validatePptx(buf), { ok: true });
  const parts = partsFromZipBuffer(buf);
  assert.equal([...parts.keys()].some((n) => n.startsWith('ppt/media/')), false);
  for (const name of parts.keys()) {
    if (/^ppt\/slides\/slide\d+\.xml$/.test(name)) {
      assert.equal(xmlText(parts, name).includes('<p:pic'), false);
    }
  }
  assert.equal(xmlText(parts, '[Content_Types].xml').includes('Extension="png"'), false);

  const invalidPlan = {
    version: 1,
    slides: [
      {
        title: 'Т',
        blocks: [{ type: 'visual', label: 'График', svg: '<svg><script>alert(1)</script></svg>' }],
      },
    ],
  };
  let calls = 0;
  assert.throws(
    () =>
      buildPptx(invalidPlan, {
        renderSvg: () => {
          calls += 1;
          return { ok: true, png: makeFakePng(1920, 840), renderer: 'sips' };
        },
      }),
    (e) => e instanceof PptxError && e.code === 'INVALID_PLAN'
  );
  assert.equal(calls, 0);
});
