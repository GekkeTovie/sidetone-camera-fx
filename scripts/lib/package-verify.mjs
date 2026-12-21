/**
 * Shared manifest, index and release-package validation for SideTone Camera FX.
 *
 * Used by scripts/verify-package.mjs (CLI) and tests/manifest.test.mjs. The
 * SideTone core can copy these checks; they only depend on Node + adm-zip.
 */
import * as crypto from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
import AdmZip from 'adm-zip';

export const MANIFEST_FILE = 'sidetone-extension.json';
export const INDEX_FILE = 'index.json';
export const ALLOWED_PERMISSIONS = ['obs', 'local-overlay', 'network'];
export const ALLOWED_TRIGGERS = ['sound.play'];
export const ALLOWED_MANIFEST_KEYS = [
  'id',
  'name',
  'version',
  'description',
  'icon',
  'entry',
  'permissions',
  'triggers',
  'sounds',
  'settings',
  'soundSettings',
  'secrets',
];

// The fork panel field is not part of upstream 1.2.0; only allow it for the
// optional fork panel package.
const PANEL_KEY = 'panel';
const SECRET_NAME_RE = /^[a-z0-9]+(?:[.-][a-z0-9]+)*$/;

const ID_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const SEMVER_RE = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/;
const SHA256_RE = /^[0-9a-f]{64}$/;

function isRecord(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

/** Relative path inside the package: no absolute path, no drive letter, no `..`, no backslash escapes. */
export function safePackagePath(value) {
  if (typeof value !== 'string') return false;
  if (!value || value.length > 160) return false;
  if (value.includes('\\') || value.includes('\0')) return false;
  if (value.startsWith('/') || /^[A-Za-z]:/.test(value)) return false;
  const parts = value.split('/');
  if (parts.some((part) => part === '' || part === '.' || part === '..')) return false;
  return true;
}

export function validateManifest(input, opts = {}) {
  const errors = [];
  if (!isRecord(input)) return { ok: false, errors: ['manifest must be a JSON object'] };
  const m = input;
  const allowedKeys = opts.allowPanel ? [...ALLOWED_MANIFEST_KEYS, PANEL_KEY] : ALLOWED_MANIFEST_KEYS;

  for (const key of Object.keys(m)) {
    if (!allowedKeys.includes(key)) errors.push(`${key} is not allowed in the manifest`);
  }

  if (typeof m.id !== 'string' || m.id.length > 64 || !ID_RE.test(m.id)) {
    errors.push('id must be lowercase letters and digits with single hyphens (at most 64 characters)');
  }
  if (typeof m.name !== 'string' || !m.name.trim() || m.name.length > 80) {
    errors.push('name must be a non-empty string of at most 80 characters');
  }
  if (typeof m.version !== 'string' || !SEMVER_RE.test(m.version)) errors.push('version must be semver (x.y.z)');
  if (typeof m.description !== 'string' || !m.description.trim() || m.description.length > 500) {
    errors.push('description must be a non-empty string of at most 500 characters');
  }
  if (!safePackagePath(m.icon) || !m.icon.toLowerCase().endsWith('.png')) {
    errors.push('icon must be a safe relative path to a .png file inside the package');
  }
  if (!safePackagePath(m.entry) || !/\.(mjs|js)$/i.test(m.entry)) {
    errors.push('entry must be a safe relative path to a .mjs or .js file inside the package');
  }
  if (opts.allowPanel && m.panel !== undefined && (!safePackagePath(m.panel) || !/\.html$/i.test(m.panel))) {
    errors.push('panel must be a safe relative path to an .html file inside the package');
  }

  if (!Array.isArray(m.permissions)) {
    errors.push('permissions must be a list');
  } else {
    const seen = new Set();
    m.permissions.forEach((perm, index) => {
      if (!isRecord(perm)) {
        errors.push(`permissions[${index}] must be an object with name and reason`);
        return;
      }
      for (const key of Object.keys(perm)) {
        if (key !== 'name' && key !== 'reason') errors.push(`permissions[${index}].${key} is not allowed`);
      }
      if (typeof perm.name !== 'string' || !ALLOWED_PERMISSIONS.includes(perm.name)) {
        errors.push(`permissions[${index}].name must be one of ${ALLOWED_PERMISSIONS.join(', ')}`);
      } else if (seen.has(perm.name)) {
        errors.push(`permissions[${index}] duplicates ${perm.name}`);
      } else {
        seen.add(perm.name);
      }
      if (typeof perm.reason !== 'string' || !perm.reason.trim() || perm.reason.length > 200) {
        errors.push(`permissions[${index}].reason must be a non-empty explanation of at most 200 characters`);
      } else if (perm.reason.includes('\n')) {
        errors.push(`permissions[${index}].reason must be one line`);
      }
    });
  }

  if (!Array.isArray(m.triggers)) {
    errors.push('triggers must be a list');
  } else {
    const seen = new Set();
    m.triggers.forEach((trigger, index) => {
      if (typeof trigger !== 'string' || !ALLOWED_TRIGGERS.includes(trigger)) {
        errors.push(`triggers[${index}] ${JSON.stringify(trigger)} is not supported (allowed: ${ALLOWED_TRIGGERS.join(', ')})`);
      } else if (seen.has(trigger)) {
        errors.push(`triggers[${index}] is used more than once`);
      } else {
        seen.add(trigger);
      }
    });
  }

  if (m.sounds !== 'any' && !(Array.isArray(m.sounds) && m.sounds.every((s) => typeof s === 'string' && s))) {
    errors.push('sounds must be "any" or a list of sound ids');
  }

  if (!isRecord(m.settings) || m.settings.type !== 'object' || !isRecord(m.settings.properties)) {
    errors.push('settings must be a JSON Schema object with type "object" and properties');
  } else {
    const props = m.settings.properties;
    for (const [key, prop] of Object.entries(props)) {
      if (!isRecord(prop) || typeof prop.type !== 'string') {
        errors.push(`settings.properties.${key} must be a schema object with a type`);
      }
    }
  }

  if (m.soundSettings !== undefined) {
    if (!isRecord(m.soundSettings) || m.soundSettings.type !== 'object' || !isRecord(m.soundSettings.properties)) {
      errors.push('soundSettings must be a JSON Schema object with type "object" and properties');
    } else {
      for (const [key, prop] of Object.entries(m.soundSettings.properties)) {
        if (!isRecord(prop) || typeof prop.type !== 'string') {
          errors.push(`soundSettings.properties.${key} must be a schema object with a type`);
        }
      }
    }
  }

  if (m.secrets !== undefined) {
    if (!Array.isArray(m.secrets)) {
      errors.push('secrets must be a list');
    } else {
      if (m.secrets.length > 10) errors.push('secrets may have at most 10 entries');
      const names = new Set();
      m.secrets.forEach((entry, index) => {
        const label = `secrets[${index}]`;
        if (!isRecord(entry)) {
          errors.push(`${label} must be an object with name and title`);
          return;
        }
        for (const key of Object.keys(entry)) {
          if (!['name', 'title', 'description', 'migrateFrom'].includes(key)) {
            errors.push(`${label}.${key} is not allowed`);
          }
        }
        if (typeof entry.name !== 'string' || entry.name.length > 64 || !SECRET_NAME_RE.test(entry.name)) {
          errors.push(`${label}.name must be lowercase letters and digits with single dots or hyphens (at most 64 characters)`);
        } else if (names.has(entry.name)) {
          errors.push(`${label}.name is used more than once`);
        } else {
          names.add(entry.name);
        }
        if (typeof entry.title !== 'string' || !entry.title.trim() || entry.title.length > 80) {
          errors.push(`${label}.title must be a non-empty string of at most 80 characters`);
        }
        if (entry.description !== undefined && (typeof entry.description !== 'string' || entry.description.length > 200)) {
          errors.push(`${label}.description must be a string of at most 200 characters`);
        }
      });
    }
  }

  return { ok: errors.length === 0, errors };
}

export function validateIndex(input) {
  const errors = [];
  if (!isRecord(input)) return { ok: false, errors: ['index must be a JSON object'] };
  if (input.schemaVersion !== 1) errors.push('schemaVersion must be 1');
  if (!Array.isArray(input.extensions)) {
    errors.push('extensions must be an array');
    return { ok: false, errors };
  }
  input.extensions.forEach((entry, i) => {
    const label = `extensions[${i}]`;
    if (!isRecord(entry)) {
      errors.push(`${label} must be an object`);
      return;
    }
    if (typeof entry.id !== 'string' || !ID_RE.test(entry.id)) errors.push(`${label}.id is invalid`);
    if (typeof entry.name !== 'string' || !entry.name.trim()) errors.push(`${label}.name is required`);
    if (typeof entry.description !== 'string') errors.push(`${label}.description is required`);
    if (typeof entry.repo !== 'string' || !/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(entry.repo)) {
      errors.push(`${label}.repo must be "owner/repo"`);
    }
    const tagMatch = typeof entry.releaseTag === 'string' ? /^v(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)$/.exec(entry.releaseTag) : null;
    if (!tagMatch) errors.push(`${label}.releaseTag must be v<semver>`);
    if (typeof entry.asset !== 'string' || !safePackagePath(entry.asset) || !entry.asset.endsWith('.zip')) {
      errors.push(`${label}.asset must be a safe .zip file name`);
    } else if (tagMatch && entry.asset !== `${entry.id}-${tagMatch[1]}.zip`) {
      errors.push(`${label}.asset must be "${entry.id}-${tagMatch[1]}.zip"`);
    }
    if (typeof entry.sha256 !== 'string' || !SHA256_RE.test(entry.sha256)) {
      errors.push(`${label}.sha256 must be 64 lowercase hex characters`);
    }
  });
  return { ok: errors.length === 0, errors };
}

export function sha256File(file) {
  return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
}

/**
 * Verify a release zip against its manifest, optional index and expected hash.
 * Returns { ok, errors, manifest, sha256 }.
 */
export function verifyPackage(zipPath, opts = {}) {
  const errors = [];
  let manifest = null;
  let sha256 = '';
  try {
    const stat = fs.statSync(zipPath);
    if (!stat.isFile() || stat.size === 0) errors.push('package is not a non-empty file');
    else sha256 = sha256File(zipPath);
  } catch (error) {
    return { ok: false, errors: [`package not readable: ${error.message}`], manifest: null, sha256: '' };
  }

  let zip;
  try {
    zip = new AdmZip(zipPath);
  } catch (error) {
    return { ok: false, errors: [`package is not a valid zip: ${error.message}`], manifest: null, sha256 };
  }
  const entries = zip.getEntries();
  const byName = new Map();
  for (const entry of entries) {
    const name = entry.entryName.replace(/\\/g, '/');
    if (name.startsWith('/') || /^[A-Za-z]:/.test(name) || name.split('/').includes('..')) {
      errors.push(`unsafe path in package: ${entry.entryName}`);
    }
    if (!entry.isDirectory) byName.set(name, entry);
  }

  const manifestEntry = byName.get(MANIFEST_FILE);
  if (!manifestEntry) {
    errors.push(`manifest ${MANIFEST_FILE} is missing at the package root`);
    return { ok: false, errors, manifest: null, sha256 };
  }
  try {
    manifest = JSON.parse(zip.readAsText(MANIFEST_FILE));
  } catch (error) {
    errors.push(`manifest is not valid JSON: ${error.message}`);
    return { ok: false, errors, manifest: null, sha256 };
  }
  const manifestCheck = validateManifest(manifest, { allowPanel: opts.allowPanel === true });
  if (!manifestCheck.ok) errors.push(...manifestCheck.errors.map((e) => `manifest: ${e}`));

  if (manifest && typeof manifest === 'object') {
    for (const key of opts.allowPanel ? ['entry', 'icon', 'panel'] : ['entry', 'icon']) {
      const rel = manifest[key];
      if (typeof rel === 'string' && safePackagePath(rel) && !byName.has(rel)) {
        errors.push(`manifest.${key} "${rel}" is missing from the package`);
      }
    }
    if (opts.allowPanel && typeof manifest.panel === 'string' && byName.has(manifest.panel)) {
      const panelEntry = byName.get(manifest.panel);
      const size = panelEntry.header?.size ?? 0;
      if (size > 512 * 1024) errors.push(`manifest.panel "${manifest.panel}" is larger than 512 KB`);
    }
  }

  if (opts.expectedVersion && manifest?.version !== opts.expectedVersion) {
    errors.push(`manifest version ${manifest?.version} does not match expected ${opts.expectedVersion}`);
  }
  if (opts.expectedSha256 && sha256 !== String(opts.expectedSha256).toLowerCase()) {
    errors.push(`sha256 mismatch: package ${sha256} != expected ${opts.expectedSha256}`);
  }

  if (opts.index) {
    let index = opts.index;
    if (typeof index === 'string') {
      try {
        index = JSON.parse(fs.readFileSync(index, 'utf8'));
      } catch (error) {
        errors.push(`index not readable: ${error.message}`);
        index = null;
      }
    }
    if (index) {
      const indexCheck = validateIndex(index);
      if (!indexCheck.ok) errors.push(...indexCheck.errors.map((e) => `index: ${e}`));
      else if (manifest) {
        const entry = index.extensions.find((candidate) => candidate.id === manifest.id);
        if (!entry) {
          errors.push(`index has no entry for ${manifest.id}`);
        } else {
          if (entry.releaseTag !== `v${manifest.version}`) {
            errors.push(`index releaseTag ${entry.releaseTag} does not match manifest version ${manifest.version}`);
          }
          if (entry.asset !== `${manifest.id}-${manifest.version}.zip`) {
            errors.push(`index asset ${entry.asset} does not match ${manifest.id}-${manifest.version}.zip`);
          }
          if (entry.sha256 !== sha256) {
            errors.push(`sha256 mismatch: index ${entry.sha256} != package ${sha256}`);
          }
        }
      }
    }
  }

  return { ok: errors.length === 0, errors, manifest, sha256 };
}

export function summarizeVerification(result) {
  if (result.ok) {
    return `OK ${result.manifest?.id}@${result.manifest?.version} sha256=${result.sha256}`;
  }
  return `FAILED\n- ${result.errors.join('\n- ')}`;
}

export function defaultIndex(manifest, sha256) {
  return {
    schemaVersion: 1,
    extensions: [
      {
        id: manifest.id,
        name: manifest.name,
        description: manifest.description,
        repo: 'GekkeTovie/sidetone-camera-fx',
        releaseTag: `v${manifest.version}`,
        asset: `${manifest.id}-${manifest.version}.zip`,
        sha256,
      },
    ],
  };
}

export function packagePathFor(root, manifest) {
  return path.join(root, 'release', `${manifest.id}-${manifest.version}.zip`);
}
