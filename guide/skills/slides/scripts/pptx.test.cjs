'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');

const {
  PptxError,
  deckHtmlToPlan,
  validatePlan,
  planPreservesDraft,
} = require('./pptx.cjs');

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
      { type: 'visual', label: 'График' },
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
      { type: 'visual', label: 'Диаграмма' },
      { type: 'visual', label: 'Иллюстрация' },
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
