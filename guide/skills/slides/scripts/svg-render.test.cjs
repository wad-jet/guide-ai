'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const url = require('node:url');
const {
  computeTargetSize,
  resolveRenderers,
  renderSvgToPng,
  parsePngSize,
} = require('./svg-render.cjs');

function makeFakePng(w, h) {
  const buf = Buffer.alloc(24);
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(buf, 0);
  buf.writeUInt32BE(13, 8);
  buf.write('IHDR', 12, 'ascii');
  buf.writeUInt32BE(w, 16);
  buf.writeUInt32BE(h, 20);
  return buf;
}

test('computeTargetSize: spec examples', () => {
  assert.deepEqual(computeTargetSize('<svg viewBox="0 0 960 420"></svg>'), {
    ok: true,
    width: 1920,
    height: 840,
  });
  assert.deepEqual(computeTargetSize('<svg viewBox="0 0 480 240"></svg>'), {
    ok: true,
    width: 960,
    height: 480,
  });
  assert.deepEqual(computeTargetSize('<svg viewBox="0 0 10 10"></svg>'), {
    ok: true,
    width: 640,
    height: 640,
  });
  assert.deepEqual(computeTargetSize('<svg viewBox="0 0 4000 1000"></svg>'), {
    ok: true,
    width: 2560,
    height: 640,
  });
});

test('computeTargetSize: width/height fallback and invalid', () => {
  assert.deepEqual(computeTargetSize('<svg width="480" height="240"></svg>'), {
    ok: true,
    width: 960,
    height: 480,
  });
  assert.deepEqual(computeTargetSize('<svg width="480px" height="240px"></svg>'), {
    ok: true,
    width: 960,
    height: 480,
  });
  assert.deepEqual(
    computeTargetSize('<svg viewBox="0 0 0 0" width="480" height="240"></svg>'),
    { ok: true, width: 960, height: 480 }
  );
  for (const svg of [
    '<svg></svg>',
    '<svg width="0" height="240"></svg>',
    '<svg width="-480" height="240"></svg>',
    '<svg width="abc" height="240"></svg>',
    '<svg width="480"></svg>',
    null,
  ]) {
    assert.deepEqual(computeTargetSize(svg), { ok: false, reason: 'invalid_dimensions' });
  }
});

test('resolveRenderers: darwin order with injected existsSync', () => {
  const all = resolveRenderers('darwin', {}, () => true);
  assert.deepEqual(
    all.map((c) => c.id),
    ['sips', 'chrome', 'chromium', 'edge']
  );
  assert.deepEqual(
    all.map((c) => c.kind),
    ['sips', 'browser', 'browser', 'browser']
  );
  assert.equal(all[0].command, '/usr/bin/sips');
  assert.equal(all[1].command, '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome');
  assert.equal(all[2].command, '/Applications/Chromium.app/Contents/MacOS/Chromium');
  assert.equal(all[3].command, '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge');

  const noSips = resolveRenderers('darwin', {}, (p) => p !== '/usr/bin/sips');
  assert.equal(noSips[0].id, 'chrome');

  assert.deepEqual(resolveRenderers('darwin', {}, () => false), []);
});

test('resolveRenderers: linux PATH candidates', () => {
  const dir = '/usr/bin';
  const rsvg = path.join(dir, 'rsvg-convert');
  const chromium = path.join(dir, 'chromium');
  const res = resolveRenderers(
    'linux',
    { PATH: ['/usr/local/bin', dir].join(path.delimiter) },
    (p) => p === rsvg || p === chromium
  );
  assert.deepEqual(res, [
    { id: 'rsvg-convert', kind: 'rsvg', command: rsvg },
    { id: 'chromium', kind: 'browser', command: chromium },
  ]);

  const chrome = path.join('/opt/bin', 'google-chrome');
  const chromeStable = path.join('/opt/bin', 'google-chrome-stable');
  const onlyChrome = resolveRenderers(
    'linux',
    { PATH: '/opt/bin' },
    (p) => p === chrome || p === chromeStable
  );
  const chromeCandidates = onlyChrome.filter((c) => c.id === 'chrome');
  assert.equal(chromeCandidates.length, 1);
  assert.equal(chromeCandidates[0].command, chrome);

  const onlyStable = resolveRenderers('linux', { PATH: '/opt/bin' }, (p) => p === chromeStable);
  assert.deepEqual(onlyStable, [{ id: 'chrome', kind: 'browser', command: chromeStable }]);
});

test('resolveRenderers: win32 env paths and PATH', () => {
  const programFiles = 'C:\\Program Files';
  const chromePath = path.win32.join(
    programFiles,
    'Google',
    'Chrome',
    'Application',
    'chrome.exe'
  );
  const edgeDir = path.join('/opt/edge');
  const edgePath = path.join(edgeDir, 'msedge.exe');
  const env = {
    PROGRAMFILES: programFiles,
    LOCALAPPDATA: 'C:\\Users\\me\\AppData\\Local',
    PATH: [path.join('/opt/tools'), edgeDir].join(path.delimiter),
  };
  const res = resolveRenderers('win32', env, (p) => p === chromePath || p === edgePath);
  assert.deepEqual(
    res.map((c) => c.id),
    ['chrome', 'edge']
  );
  assert.equal(res[0].kind, 'browser');
  assert.equal(res[0].command, chromePath);
  assert.equal(res[1].kind, 'browser');
  assert.equal(res[1].command, edgePath);
});

test('resolveRenderers: unsupported platform → []', () => {
  assert.deepEqual(resolveRenderers('freebsd', {}, () => true), []);
});

test('renderSvgToPng: sips success writes png and cleans temp', () => {
  const svg =
    '<svg viewBox="0 0 480 240"><rect x="0" y="0" width="10" height="10"></rect></svg>';
  const calls = [];
  let svgFileContent = '';
  let inputSvgPath = '';
  let tempDir = '';
  const result = renderSvgToPng(svg, {
    platform: 'darwin',
    existsSync: (p) => p === '/usr/bin/sips',
    run: (command, args) => {
      calls.push({ command, args });
      const outIdx = args.indexOf('--out');
      const outPath = args[outIdx + 1];
      tempDir = path.dirname(outPath);
      inputSvgPath = args[3];
      svgFileContent = fs.readFileSync(inputSvgPath, 'utf8');
      fs.writeFileSync(outPath, makeFakePng(960, 480));
      return { status: 0 };
    },
  });
  assert.equal(result.ok, true);
  assert.equal(result.renderer, 'sips');
  assert.ok(Buffer.isBuffer(result.png));
  assert.deepEqual(parsePngSize(result.png), { ok: true, width: 960, height: 480 });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].command, '/usr/bin/sips');
  assert.deepEqual(calls[0].args, [
    '-s',
    'format',
    'png',
    inputSvgPath,
    '--out',
    path.join(tempDir, 'output.png'),
  ]);
  assert.equal(path.basename(inputSvgPath), 'input.svg');
  const openTag = svgFileContent.slice(0, svgFileContent.indexOf('>') + 1);
  assert.match(openTag, /^<svg xmlns="http:\/\/www\.w3\.org\/2000\/svg" [A-Za-z]/);
  assert.ok(!/="[^"]*"[A-Za-z]/.test(openTag), openTag);
  assert.match(svgFileContent, /width="960"/);
  assert.match(svgFileContent, /height="480"/);
  assert.match(
    svgFileContent,
    /^<svg[^>]*><style>text,tspan\{font-family:Helvetica,Arial,sans-serif\}<\/style>/
  );
  assert.equal(fs.existsSync(tempDir), false);
});

test('renderSvgToPng: width/height-first root gets single attrs and viewBox fallback', () => {
  const svg = '<svg width="480" height="240"><rect x="0" y="0" width="10" height="10"></rect></svg>';
  let input = '';
  const result = renderSvgToPng(svg, {
    platform: 'darwin',
    existsSync: (p) => p === '/usr/bin/sips',
    run: (command, args) => {
      input = fs.readFileSync(args[3], 'utf8');
      const outPath = args[args.indexOf('--out') + 1];
      fs.writeFileSync(outPath, makeFakePng(960, 480));
      return { status: 0 };
    },
  });
  assert.equal(result.ok, true);
  const openTag = input.slice(0, input.indexOf('>') + 1);
  assert.match(openTag, /^<svg xmlns="http:\/\/www\.w3\.org\/2000\/svg" /);
  assert.ok(!/="[^"]*"[A-Za-z]/.test(openTag), openTag);
  assert.equal((openTag.match(/(?:^|\s)width="/g) || []).length, 1);
  assert.equal((openTag.match(/(?:^|\s)height="/g) || []).length, 1);
  assert.match(openTag, /viewBox="0 0 480 240"/);
  assert.match(openTag, /width="960"/);
  assert.match(openTag, /height="480"/);
});

test('renderSvgToPng: falls back to browser when sips fails', () => {
  const svg =
    '<svg viewBox="0 0 480 240"><rect x="0" y="0" width="10" height="10"></rect></svg>';
  let sipsCalls = 0;
  let chromeArgs = null;
  let tempDir = '';
  let browserSvgContent = '';
  const result = renderSvgToPng(svg, {
    platform: 'darwin',
    existsSync: (p) =>
      p === '/usr/bin/sips' ||
      p === '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    run: (command, args) => {
      if (command === '/usr/bin/sips') {
        sipsCalls += 1;
        return { status: 1 };
      }
      chromeArgs = args;
      const shot = args.find((a) => a.startsWith('--screenshot='));
      const outPath = shot.slice('--screenshot='.length);
      tempDir = path.dirname(outPath);
      browserSvgContent = fs.readFileSync(path.join(tempDir, 'input.svg'), 'utf8');
      fs.writeFileSync(outPath, makeFakePng(960, 480));
      return { status: 0 };
    },
  });
  assert.equal(sipsCalls, 1);
  assert.equal(result.ok, true);
  assert.equal(result.renderer, 'chrome');
  assert.match(
    browserSvgContent,
    /<style>text,tspan\{font-family:system-ui,-apple-system,"Segoe UI",Roboto,Helvetica,Arial,sans-serif\}<\/style>/
  );
  assert.ok(chromeArgs.includes('--headless=new'));
  assert.ok(chromeArgs.includes('--window-size=960,480'));
  assert.ok(chromeArgs.some((a) => a.startsWith('--screenshot=')));
  assert.ok(chromeArgs.some((a) => a.startsWith('--user-data-dir=')));
  const profileArg = chromeArgs.find((a) => a.startsWith('--user-data-dir='));
  const profileDir = profileArg.slice('--user-data-dir='.length);
  assert.ok(profileDir.startsWith(tempDir + path.sep));
  const fileUrl = chromeArgs[chromeArgs.length - 1];
  assert.ok(fileUrl.startsWith('file://'));
  assert.ok(!/\s/.test(fileUrl));
  assert.equal(fileUrl, url.pathToFileURL(path.join(tempDir, 'input.html')).href);
  assert.equal(fs.existsSync(tempDir), false);
});

test('renderSvgToPng: timeout disables candidate for the rest of build', () => {
  const svg =
    '<svg viewBox="0 0 480 240"><rect x="0" y="0" width="10" height="10"></rect></svg>';
  const chrome = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
  const disabled = new Set();
  const seen = [];
  const opts = {
    platform: 'darwin',
    existsSync: (p) => p === '/usr/bin/sips' || p === chrome,
    disabled,
    run: (command) => {
      seen.push(command);
      if (command === '/usr/bin/sips') return { error: new Error('ETIMEDOUT') };
      return { status: 1 };
    },
  };
  const first = renderSvgToPng(svg, opts);
  assert.deepEqual(first, { ok: false, reason: 'failed' });
  assert.ok(disabled.has('sips'));
  assert.deepEqual(seen, ['/usr/bin/sips', chrome]);

  seen.length = 0;
  const second = renderSvgToPng(svg, opts);
  assert.deepEqual(second, { ok: false, reason: 'failed' });
  assert.ok(!seen.includes('/usr/bin/sips'));
  assert.ok(seen.includes(chrome));
});

test('renderSvgToPng: invalid png or wrong dimensions → next candidate', () => {
  const svg =
    '<svg viewBox="0 0 480 240"><rect x="0" y="0" width="10" height="10"></rect></svg>';
  const sips = '/usr/bin/sips';
  const chrome = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
  const chromium = '/Applications/Chromium.app/Contents/MacOS/Chromium';
  const result = renderSvgToPng(svg, {
    platform: 'darwin',
    existsSync: (p) => p === sips || p === chrome || p === chromium,
    run: (command, args) => {
      if (command === sips) {
        const outPath = args[args.indexOf('--out') + 1];
        fs.writeFileSync(outPath, Buffer.from('not a png file at all, definitely broken'));
        return { status: 0 };
      }
      const shot = args.find((a) => a.startsWith('--screenshot='));
      const outPath = shot.slice('--screenshot='.length);
      if (command === chrome) {
        fs.writeFileSync(outPath, makeFakePng(100, 100));
      } else {
        fs.writeFileSync(outPath, makeFakePng(960, 480));
      }
      return { status: 0 };
    },
  });
  assert.equal(result.ok, true);
  assert.equal(result.renderer, 'chromium');
  assert.deepEqual(parsePngSize(result.png), { ok: true, width: 960, height: 480 });
});

test('renderSvgToPng: reasons for unavailable/failed/invalid_svg/invalid_dimensions', () => {
  const validSvg =
    '<svg viewBox="0 0 480 240"><rect x="0" y="0" width="10" height="10"></rect></svg>';
  let calls = 0;
  const run = () => {
    calls += 1;
    return { status: 1 };
  };

  assert.deepEqual(
    renderSvgToPng(validSvg, { platform: 'darwin', existsSync: () => false, run }),
    { ok: false, reason: 'unavailable' }
  );
  assert.deepEqual(
    renderSvgToPng(validSvg, {
      platform: 'darwin',
      existsSync: (p) => p === '/usr/bin/sips',
      run,
    }),
    { ok: false, reason: 'failed' }
  );
  const callsBefore = calls;
  assert.deepEqual(renderSvgToPng('<script>alert(1)</script>', { run }), {
    ok: false,
    reason: 'invalid_svg',
  });
  assert.deepEqual(
    renderSvgToPng('<svg><rect x="0" y="0" width="10" height="10"></rect></svg>', { run }),
    { ok: false, reason: 'invalid_dimensions' }
  );
  assert.equal(calls, callsBefore);
});

test('renderSvgToPng: deadline exceeded skips spawn', () => {
  const validSvg =
    '<svg viewBox="0 0 480 240"><rect x="0" y="0" width="10" height="10"></rect></svg>';
  let calls = 0;
  const result = renderSvgToPng(validSvg, {
    platform: 'darwin',
    existsSync: (p) => p === '/usr/bin/sips',
    deadline: Date.now() - 1000,
    run: () => {
      calls += 1;
      return { status: 0 };
    },
  });
  assert.deepEqual(result, { ok: false, reason: 'failed' });
  assert.equal(calls, 0);
});

test('renderSvgToPng: never throws and never uses shell', () => {
  const validSvg =
    '<svg viewBox="0 0 480 240"><rect x="0" y="0" width="10" height="10"></rect></svg>';

  let tempDirOnThrow = '';
  const thrown = renderSvgToPng(validSvg, {
    platform: 'darwin',
    existsSync: (p) => p === '/usr/bin/sips',
    run: (command, args) => {
      const outPath = args[args.indexOf('--out') + 1];
      tempDirOnThrow = path.dirname(outPath);
      throw new Error('boom');
    },
  });
  assert.deepEqual(thrown, { ok: false, reason: 'failed' });
  assert.equal(fs.existsSync(tempDirOnThrow), false);

  let captured = null;
  let tempDir = '';
  const success = renderSvgToPng(validSvg, {
    platform: 'darwin',
    timeoutMs: 4321,
    existsSync: (p) => p === '/usr/bin/sips',
    run: (command, args, opts) => {
      captured = { command, args, opts };
      const outPath = args[args.indexOf('--out') + 1];
      tempDir = path.dirname(outPath);
      fs.writeFileSync(outPath, makeFakePng(960, 480));
      return { status: 0 };
    },
  });
  assert.equal(success.ok, true);
  assert.equal(captured.opts.shell, false);
  assert.equal(captured.opts.stdio, 'ignore');
  assert.equal(captured.opts.killSignal, 'SIGKILL');
  assert.equal(captured.opts.windowsHide, true);
  assert.equal(captured.opts.maxBuffer, 0);
  assert.equal(typeof captured.opts.timeout, 'number');
  assert.ok(captured.opts.timeout > 0);
  assert.ok(captured.opts.timeout <= 4321);
  assert.deepEqual(captured.args.slice(0, 3), ['-s', 'format', 'png']);
  for (const arg of captured.args) {
    if (['-s', 'format', 'png', '--out'].includes(arg)) continue;
    assert.ok(arg.startsWith(tempDir + path.sep));
  }
});

test('parsePngSize: validates signature, IHDR and bounds', () => {
  assert.deepEqual(parsePngSize(makeFakePng(960, 480)), { ok: true, width: 960, height: 480 });
  assert.deepEqual(parsePngSize(Buffer.alloc(0)), { ok: false });
  assert.deepEqual(parsePngSize(Buffer.from('not a png file at all, definitely broken')), {
    ok: false,
  });
  assert.deepEqual(parsePngSize(makeFakePng(0, 10)), { ok: false });
  assert.deepEqual(parsePngSize(makeFakePng(4097, 10)), { ok: false });

  const badChunk = makeFakePng(10, 10);
  badChunk.writeUInt32BE(12, 8);
  assert.deepEqual(parsePngSize(badChunk), { ok: false });

  const badType = makeFakePng(10, 10);
  badType.write('IDAT', 12, 'ascii');
  assert.deepEqual(parsePngSize(badType), { ok: false });
});
