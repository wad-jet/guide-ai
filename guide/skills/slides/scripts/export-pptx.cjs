'use strict';

const fs = require('node:fs');
const crypto = require('node:crypto');

const {
  PptxError,
  deckHtmlToPlan,
  validatePlan,
  buildPptx,
  validatePptx,
  writePptxAtomic,
} = require('./pptx.cjs');

const COMMAND_OPTIONS = {
  plan: new Set(['--deck', '--out']),
  build: new Set(['--plan', '--out']),
  check: new Set(['--file']),
};

const USAGE = {
  plan: ['--deck', '--out'],
  build: ['--plan', '--out'],
  check: ['--file'],
};

function writeStdout(obj) {
  process.stdout.write(`${JSON.stringify(obj)}\n`);
}

function fail(code) {
  process.stderr.write(`${JSON.stringify({ error: code })}\n`);
  process.exitCode = 1;
  return 1;
}

function parseArgs(args) {
  if (!Array.isArray(args) || args.length === 0) return null;
  const command = args[0];
  if (typeof command !== 'string' || !Object.prototype.hasOwnProperty.call(COMMAND_OPTIONS, command)) {
    return null;
  }
  const allowed = COMMAND_OPTIONS[command];
  const rest = args.slice(1);
  if (rest.length % 2 !== 0) return null;
  const options = {};
  for (let i = 0; i < rest.length; i += 2) {
    const key = rest[i];
    const value = rest[i + 1];
    if (typeof key !== 'string' || !key.startsWith('--') || !allowed.has(key)) return null;
    if (Object.prototype.hasOwnProperty.call(options, key)) return null;
    if (typeof value !== 'string' || value === '' || value.startsWith('--')) return null;
    options[key] = value;
  }
  for (const key of USAGE[command]) {
    if (!Object.prototype.hasOwnProperty.call(options, key)) return null;
  }
  return { command, options };
}

function readFileSafe(filePath, encoding) {
  try {
    const data = encoding ? fs.readFileSync(filePath, encoding) : fs.readFileSync(filePath);
    return { ok: true, data };
  } catch {
    return { ok: false };
  }
}

function writeJsonAtomic(outPath, data) {
  const temp = `${outPath}.tmp-${process.pid}-${crypto.randomBytes(6).toString('hex')}`;
  try {
    fs.writeFileSync(temp, `${JSON.stringify(data, null, 2)}\n`);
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

function runPlan(options) {
  const deckPath = options['--deck'];
  const outPath = options['--out'];

  const read = readFileSafe(deckPath, 'utf8');
  if (!read.ok) return fail('READ_ERROR');

  let plan;
  try {
    plan = deckHtmlToPlan(read.data);
  } catch (err) {
    if (err && err.code === 'INVALID_DECK') return fail('INVALID_DECK');
    return fail('READ_ERROR');
  }

  try {
    writeJsonAtomic(outPath, plan);
  } catch {
    return fail('WRITE_ERROR');
  }

  writeStdout({ ok: true, out: outPath, slides: plan.slides.length });
  return 0;
}

function runBuild(options) {
  const planPath = options['--plan'];
  const outPath = options['--out'];

  const read = readFileSafe(planPath, 'utf8');
  if (!read.ok) return fail('READ_ERROR');

  let plan;
  try {
    plan = JSON.parse(read.data);
  } catch {
    return fail('INVALID_PLAN');
  }
  if (!validatePlan(plan).ok) return fail('INVALID_PLAN');

  let buffer;
  try {
    buffer = buildPptx(plan);
  } catch (err) {
    if (err instanceof PptxError && (err.code === 'INVALID_PLAN' || err.code === 'BUILD_FAILED')) {
      return fail(err.code);
    }
    throw err;
  }

  try {
    writePptxAtomic(outPath, buffer);
  } catch {
    return fail('WRITE_ERROR');
  }

  writeStdout({ ok: true, out: outPath, slides: plan.slides.length });
  return 0;
}

function runCheck(options) {
  const filePath = options['--file'];
  const read = readFileSafe(filePath);
  if (!read.ok) return fail('READ_ERROR');
  if (!validatePptx(read.data).ok) return fail('INVALID_PPTX');
  writeStdout({ ok: true });
  return 0;
}

function main(argv) {
  try {
    const parsed = parseArgs(argv);
    if (!parsed) return fail('USAGE');
    if (parsed.command === 'plan') return runPlan(parsed.options);
    if (parsed.command === 'build') return runBuild(parsed.options);
    return runCheck(parsed.options);
  } catch {
    return fail('USAGE');
  }
}

if (require.main === module) {
  const code = main(process.argv.slice(2));
  if (code !== 0) process.exitCode = code;
}

module.exports = { main };
