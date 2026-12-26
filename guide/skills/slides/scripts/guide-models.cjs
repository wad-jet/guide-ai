#!/usr/bin/env node
'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const AGENT_IDS = ['slide-designer', 'slide-charts', 'slide-images'];
const MODEL_RE = /^[A-Za-z0-9][A-Za-z0-9._/:+#@-]*$/;
const LINE_RE = /^[^\s/]+\/\S+$/;
const DEFAULT_CONFIG = path.resolve(__dirname, '../../..', 'opencode.json');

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
  let flagConfig;
  let flagBin;
  let force = false;
  const positional = [];

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--force') {
      force = true;
      continue;
    }
    if (arg === '--config' || arg === '--opencode-bin') {
      const value = argv[i + 1];
      if (value === undefined || value === '' || value.startsWith('-')) fail('USAGE');
      if (arg === '--config') flagConfig = value;
      else flagBin = value;
      i += 1;
      continue;
    }
    if (arg.startsWith('-')) fail('USAGE');
    positional.push(arg);
  }

  const configPath = env.GUIDE_MODELS_CONFIG || flagConfig || DEFAULT_CONFIG;
  const opencodeBin = env.GUIDE_OPENCODE_BIN || flagBin || 'opencode';
  return { configPath, opencodeBin, force, positional };
}

function parseModels(stdout) {
  if (typeof stdout !== 'string') return [];
  const seen = new Set();
  const models = [];
  for (const raw of stdout.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) continue;
    if (!LINE_RE.test(line)) continue;
    if (seen.has(line)) continue;
    seen.add(line);
    models.push(line);
  }
  return models;
}

function loadModels(opencodeBin) {
  let res;
  try {
    res = spawnSync(opencodeBin, ['models'], {
      encoding: 'utf8',
      timeout: 15000,
      maxBuffer: 2 * 1024 * 1024,
    });
  } catch {
    fail('MODELS_UNAVAILABLE');
  }
  if (!res || res.error || res.status !== 0 || typeof res.stdout !== 'string') {
    fail('MODELS_UNAVAILABLE');
  }
  const models = parseModels(res.stdout);
  if (models.length === 0) fail('MODELS_UNAVAILABLE');
  return models;
}

function readConfig(configPath) {
  let raw;
  try {
    raw = fs.readFileSync(configPath, 'utf8');
  } catch (err) {
    if (err && err.code === 'ENOENT') fail('CONFIG_NOT_FOUND');
    fail('CONFIG_INVALID');
  }
  let data;
  try {
    data = JSON.parse(raw);
  } catch {
    fail('CONFIG_INVALID');
  }
  if (!isPlainObject(data)) fail('CONFIG_INVALID');
  return data;
}

function writeConfigAtomic(configPath, data) {
  let mode;
  try {
    mode = fs.statSync(configPath).mode & 0o777;
  } catch {
    mode = 0o600;
  }
  const tmpPath = `${configPath}.tmp-${process.pid}-${crypto.randomBytes(4).toString('hex')}`;
  const content = JSON.stringify(data, null, 2) + '\n';
  try {
    fs.writeFileSync(tmpPath, content, { encoding: 'utf8', mode });
    try {
      fs.chmodSync(tmpPath, mode);
    } catch {
      // best-effort mode preservation
    }
    fs.renameSync(tmpPath, configPath);
  } catch (err) {
    try {
      fs.unlinkSync(tmpPath);
    } catch {
      // ignore cleanup errors
    }
    throw err;
  }
}

function assertAgent(agentId) {
  if (!AGENT_IDS.includes(agentId)) fail('UNKNOWN_AGENT');
}

function setModel(configPath, agentId, model, opts) {
  assertAgent(agentId);
  if (typeof model !== 'string' || !MODEL_RE.test(model)) fail('INVALID_MODEL');
  if (!opts.force) {
    const models = loadModels(opts.opencodeBin);
    if (!models.includes(model)) fail('MODEL_NOT_FOUND');
  }
  const data = readConfig(configPath);
  if (data.agents === undefined) {
    data.agents = {};
  } else if (!isPlainObject(data.agents)) {
    fail('CONFIG_INVALID');
  }
  const current = data.agents[agentId];
  if (current === undefined) {
    data.agents[agentId] = {};
  } else if (!isPlainObject(current)) {
    fail('CONFIG_INVALID');
  }
  data.agents[agentId].model = model;
  writeConfigAtomic(configPath, data);
  return { ok: true, agent: agentId, model };
}

function unsetModel(configPath, agentId) {
  assertAgent(agentId);
  const data = readConfig(configPath);
  if (isPlainObject(data.agents) && isPlainObject(data.agents[agentId]) && Object.prototype.hasOwnProperty.call(data.agents[agentId], 'model')) {
    delete data.agents[agentId].model;
    writeConfigAtomic(configPath, data);
  }
  return { ok: true, agent: agentId, model: null };
}

function currentModels(configPath) {
  const data = readConfig(configPath);
  const agents = isPlainObject(data.agents) ? data.agents : {};
  const result = {};
  for (const id of AGENT_IDS) {
    const entry = agents[id];
    const model = isPlainObject(entry) ? entry.model : undefined;
    result[id] = typeof model === 'string' && model !== '' ? model : null;
  }
  return { config: path.resolve(configPath), agents: result };
}

function run(argv) {
  const { configPath, opencodeBin, force, positional } = parseCli(argv);
  const [command, ...rest] = positional;

  if (command === 'list') {
    if (rest.length !== 0) fail('USAGE');
    return loadModels(opencodeBin).join('\n') + '\n';
  }
  if (command === 'current') {
    if (rest.length !== 0) fail('USAGE');
    return JSON.stringify(currentModels(configPath)) + '\n';
  }
  if (command === 'set') {
    if (rest.length !== 2) fail('USAGE');
    return JSON.stringify(setModel(configPath, rest[0], rest[1], { force, opencodeBin })) + '\n';
  }
  if (command === 'unset') {
    if (rest.length !== 1) fail('USAGE');
    return JSON.stringify(unsetModel(configPath, rest[0])) + '\n';
  }
  fail('USAGE');
}

function main() {
  try {
    process.stdout.write(run(process.argv.slice(2)));
  } catch (err) {
    const code = err instanceof CliError ? err.code : 'CONFIG_INVALID';
    process.stderr.write(JSON.stringify({ error: code }) + '\n');
    process.exitCode = 1;
  }
}

main();
