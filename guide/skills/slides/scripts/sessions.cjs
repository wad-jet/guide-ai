'use strict';
const path = require('node:path');

const VALID_DECK_ID = /^[A-Za-z0-9_-]+$/;

function isValidDeckId(id) {
  return typeof id === 'string' && VALID_DECK_ID.test(id);
}

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function parseProjects(raw) {
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  let list;
  if (Array.isArray(parsed)) {
    list = parsed;
  } else if (isPlainObject(parsed) && Array.isArray(parsed.data)) {
    list = parsed.data;
  } else {
    return null;
  }

  const projects = [];
  for (const item of list) {
    if (!isPlainObject(item)) continue;
    if (typeof item.id !== 'string' || !item.id) continue;
    const canonical = typeof item.canonical === 'string' ? item.canonical : '';
    const base = canonical ? path.basename(canonical) : '';
    const name = base && base !== '.' && base !== '..' ? base : item.id;
    projects.push({ id: item.id, canonical, name });
  }
  return projects;
}

function parseSessionsPage(raw) {
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return { ok: false };
  }

  let list;
  let cursor;
  if (Array.isArray(parsed)) {
    list = parsed;
  } else if (isPlainObject(parsed) && Array.isArray(parsed.data)) {
    list = parsed.data;
    cursor = parsed.cursor;
  } else {
    return { ok: false };
  }

  const sessions = [];
  for (const item of list) {
    if (!isPlainObject(item)) continue;
    if (!isValidDeckId(item.id)) continue;
    if (item.parentID) continue;

    const title = typeof item.title === 'string' ? item.title.trim() : '';
    const projectId = typeof item.projectID === 'string' ? item.projectID : '';
    let updated = 0;
    if (isPlainObject(item.time) && typeof item.time.updated === 'number') {
      updated = item.time.updated;
    } else if (typeof item.updated === 'number') {
      updated = item.updated;
    }
    updated = updated || 0;
    const directory =
      isPlainObject(item.location) && typeof item.location.directory === 'string'
        ? item.location.directory
        : typeof item.directory === 'string'
          ? item.directory
          : '';

    sessions.push({ id: item.id, title, projectId, updated, directory });
  }

  const next =
    isPlainObject(cursor) && typeof cursor.next === 'string' && cursor.next ? cursor.next : null;

  return { ok: true, sessions, next };
}

function projectRootFor(session, projectsById) {
  if (!session) return null;
  const project = projectsById && projectsById.get(session.projectId);
  if (project && typeof project.canonical === 'string' && project.canonical) {
    return project.canonical;
  }
  if (typeof session.directory === 'string' && session.directory && path.isAbsolute(session.directory)) {
    return session.directory;
  }
  return null;
}

function compareGroups(a, b) {
  const aUnbound = a.key === 'unbound';
  const bUnbound = b.key === 'unbound';
  if (aUnbound !== bUnbound) return aUnbound ? 1 : -1;
  if (aUnbound && bUnbound) return 0;
  const byName = a.name.localeCompare(b.name, 'ru');
  if (byName !== 0) return byName;
  return a.key.localeCompare(b.key);
}

function buildHomeTree(projects, sessions) {
  const projectsById = new Map();
  const groups = new Map();
  for (const project of projects || []) {
    if (!project || !project.id) continue;
    projectsById.set(project.id, project);
    const key = `project:${project.id}`;
    if (!groups.has(key)) {
      groups.set(key, { key, name: project.name, sessions: [] });
    }
  }

  for (const session of sessions || []) {
    if (!session || !session.id) continue;
    const project = projectsById.get(session.projectId);
    const root = projectRootFor(session, projectsById);

    let key;
    let name;
    if (project) {
      key = `project:${project.id}`;
      name = project.name;
    } else if (root) {
      key = `dir:${root}`;
      name = path.basename(root);
    } else {
      key = 'unbound';
      name = 'Без проекта';
    }

    let group = groups.get(key);
    if (!group) {
      group = { key, name, sessions: [] };
      groups.set(key, group);
    }
    group.sessions.push({
      id: session.id,
      title: session.title || 'Без названия',
      updated: session.updated || 0,
      root,
    });
  }

  const tree = Array.from(groups.values());
  for (const group of tree) {
    group.sessions.sort((a, b) => {
      if (b.updated !== a.updated) return b.updated - a.updated;
      return String(a.id).localeCompare(String(b.id));
    });
  }
  tree.sort(compareGroups);
  return tree;
}

function deckPath(root, deckId) {
  return root ? path.join(root, '.slides', `${deckId}.html`) : null;
}

module.exports = {
  VALID_DECK_ID,
  isValidDeckId,
  parseProjects,
  parseSessionsPage,
  projectRootFor,
  buildHomeTree,
  deckPath,
};
