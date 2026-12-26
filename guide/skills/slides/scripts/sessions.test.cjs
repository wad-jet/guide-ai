'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const {
  VALID_DECK_ID, isValidDeckId, parseProjects, parseSessionsPage,
  projectRootFor, buildHomeTree, deckPath,
} = require('./sessions.cjs');

test('parseProjects accepts array/data wrapper, derives name, drops invalid', () => {
  const arr = parseProjects(JSON.stringify([{ id: 'p1', canonical: '/tmp/proj-a' }]));
  assert.deepEqual(arr, [{ id: 'p1', canonical: '/tmp/proj-a', name: 'proj-a' }]);
  const wrapped = parseProjects(JSON.stringify({ data: [{ id: 'p2', canonical: '/tmp/proj-b' }] }));
  assert.equal(wrapped[0].name, 'proj-b');
  assert.equal(parseProjects('{bad'), null);
  assert.equal(parseProjects(JSON.stringify([{ canonical: '/x' }]))[0], undefined);
  assert.equal(parseProjects('[]').length, 0);
});

test('parseSessionsPage returns roots only, extracts fields and cursor', () => {
  const raw = JSON.stringify({
    data: [
      { id: 'ses_a', title: '  Тема A  ', projectID: 'p1', time: { updated: 20 }, location: { directory: '/tmp/a' } },
      { id: 'ses_child', title: 'child', projectID: 'p1', parentID: 'ses_a', time: { updated: 30 } },
      { id: 'bad id', title: 'x' },
      { id: 42 },
    ],
    cursor: { next: 'CUR1' },
  });
  const page = parseSessionsPage(raw);
  assert.equal(page.ok, true);
  assert.deepEqual(page.sessions, [{ id: 'ses_a', title: 'Тема A', projectId: 'p1', updated: 20, directory: '/tmp/a' }]);
  assert.equal(page.next, 'CUR1');
  assert.equal(parseSessionsPage(JSON.stringify([{ id: 'ses_b' }])).next, null);
  assert.equal(parseSessionsPage('{bad').ok, false);
});

test('projectRootFor prefers project canonical, falls back to absolute directory, else null', () => {
  const projects = new Map([['p1', { canonical: '/tmp/proj-a' }]]);
  assert.equal(projectRootFor({ projectId: 'p1', directory: '/tmp/other' }, projects), '/tmp/proj-a');
  assert.equal(projectRootFor({ projectId: 'pX', directory: '/tmp/dir' }, projects), '/tmp/dir');
  assert.equal(projectRootFor({ projectId: 'pX', directory: 'relative/dir' }, projects), null);
  assert.equal(projectRootFor({ projectId: '', directory: '' }, projects), null);
});

test('buildHomeTree groups, sorts sessions newest first, projects by name with Без проекта last', () => {
  const projects = [
    { id: 'p1', canonical: '/tmp/beta', name: 'beta' },
    { id: 'p2', canonical: '/tmp/alpha', name: 'alpha' },
  ];
  const sessions = [
    { id: 'ses_1', title: 'old', projectId: 'p1', updated: 10, directory: '/tmp/beta' },
    { id: 'ses_2', title: 'new', projectId: 'p1', updated: 20, directory: '/tmp/beta' },
    { id: 'ses_3', title: 'unknown proj', projectId: 'pX', updated: 30, directory: '/tmp/gamma' },
    { id: 'ses_4', title: 'nowhere', projectId: 'pY', updated: 40, directory: '' },
  ];
  const tree = buildHomeTree(projects, sessions);
  assert.deepEqual(tree.map((g) => g.name), ['alpha', 'beta', 'gamma', 'Без проекта']);
  assert.deepEqual(tree[1].sessions.map((s) => s.id), ['ses_2', 'ses_1']);
  assert.equal(tree[1].sessions[0].root, '/tmp/beta');
  assert.equal(tree[2].sessions[0].root, '/tmp/gamma');
  assert.equal(tree[3].sessions[0].root, null);
});

test('deckPath and isValidDeckId', () => {
  assert.equal(deckPath('/tmp/proj', 'ses_1'), path.join('/tmp/proj', '.slides', 'ses_1.html'));
  assert.equal(deckPath(null, 'ses_1'), null);
  assert.equal(isValidDeckId('ses_AbC-1_2'), true);
  assert.equal(isValidDeckId('bad.name'), false);
  assert.equal(isValidDeckId(''), false);
  assert.ok(VALID_DECK_ID instanceof RegExp);
});
