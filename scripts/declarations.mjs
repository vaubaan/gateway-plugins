// The declarations of the catalog (`catalog/<id>.yaml`): read and checked, no dependency.
//
//   node scripts/declarations.mjs check            every declaration, exit 1 on a problem
//   node scripts/declarations.mjs json <id>        one declaration as JSON (for the workflows)
//   node scripts/declarations.mjs changed <base>   the ids whose build changed since <base>
//   node scripts/declarations.mjs index <digests> [<manifests>] [<packages>]
//                                                  the catalog's index.json, from every declaration
//                                                  and <digests>, one "<id> <version> <sha256>" per
//                                                  published version; <packages>/<id>-v<version>.json
//                                                  the archives' package.json (their SDK range)
//
// A declaration is flat YAML, one `key: value` per line, `owners` a flow list:
//
//   id: crm
//   name: Acme CRM                (the service's name, shown before the plugin is installed)
//   repo: https://github.com/acme/vaubaan-plugin-crm
//   path: .                       (optional: the plugin's folder in the repository)
//   version: 0.2.0
//   commit: <40 hex>              the exact commit the catalog builds
//   owners: [acme-dev, acme/plugin-team]
import { execFileSync } from 'node:child_process';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const CATALOG = 'catalog';
const KEYS = ['id', 'name', 'repo', 'path', 'version', 'commit', 'owners'];
const REQUIRED = ['id', 'name', 'repo', 'version', 'commit', 'owners'];

/** The problems of a declaration's text, and the declaration. Pure. */
export function readDeclaration(text, file) {
  const problems = [];
  const decl = {};
  for (const [index, raw] of text.split('\n').entries()) {
    const line = raw.replace(/\s+#.*$/, '').trimEnd();
    if (line.trim() === '' || line.trimStart().startsWith('#')) continue;
    const match = /^([a-z_]+):\s*(.*)$/.exec(line);
    if (!match) {
      problems.push(`${file}:${index + 1}: not a "key: value" line`);
      continue;
    }
    const [, key, value] = match;
    if (!KEYS.includes(key)) problems.push(`${file}:${index + 1}: unknown key ${key}`);
    else if (key in decl) problems.push(`${file}:${index + 1}: ${key} twice`);
    else if (key === 'owners') {
      const list = /^\[(.*)\]$/.exec(value.trim());
      decl.owners = list
        ? list[1]
            .split(',')
            .map((owner) => owner.trim())
            .filter((owner) => owner !== '')
        : null;
    } else decl[key] = value.trim().replace(/^'(.*)'$|^"(.*)"$/, '$1$2');
  }
  for (const key of REQUIRED) if (!(key in decl)) problems.push(`${file}: no ${key}`);
  if (decl.id !== undefined && !/^[a-z][a-z0-9-]*$/.test(decl.id)) {
    problems.push(`${file}: id must be a lowercase slug`);
  }
  if (decl.name !== undefined && (decl.name.trim() === '' || decl.name.length > 80)) {
    problems.push(`${file}: name must be 1 to 80 characters`);
  }
  if (decl.id !== undefined && file !== `${decl.id}.yaml`) {
    problems.push(`${file}: the file is named after its id (${decl.id}.yaml)`);
  }
  if (decl.repo !== undefined && !/^https:\/\/github\.com\/[\w.-]+\/[\w.-]+$/.test(decl.repo)) {
    problems.push(`${file}: repo must be https://github.com/<owner>/<repo>`);
  }
  if (decl.path !== undefined && (decl.path.startsWith('/') || decl.path.split('/').includes('..'))) {
    problems.push(`${file}: path must stay inside the repository`);
  }
  if (decl.version !== undefined && !/^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$/.test(decl.version)) {
    problems.push(`${file}: version must be semver`);
  }
  if (decl.commit !== undefined && !/^[0-9a-f]{40}$/.test(decl.commit)) {
    problems.push(`${file}: commit must be a full 40-character sha`);
  }
  if (decl.owners === null || (Array.isArray(decl.owners) && decl.owners.length === 0)) {
    problems.push(`${file}: owners must list at least one GitHub user or team`);
  } else if (Array.isArray(decl.owners)) {
    for (const owner of decl.owners) {
      if (!/^[A-Za-z0-9-]+(\/[A-Za-z0-9_.-]+)?$/.test(owner)) {
        problems.push(`${file}: owner '${owner}' is not a GitHub user or org/team`);
      }
    }
  }
  return { problems, declaration: { path: '.', ...decl } };
}

/**
 * The service's mark an archive's manifest declares (`icon`, `iconColor`, written by
 * vaubaan-plugin build from the plugin; ADR service-icons-declared-by-the-plugin of the
 * gateway, amendment 2026-11-26), read as data: kept only as definePlugin accepts it, and
 * nothing for a manifest that is missing, unreadable or declares none (an archive built
 * before). Never throws.
 */
export function markOf(manifestFile) {
  let manifest;
  try {
    manifest = JSON.parse(readFileSync(manifestFile, 'utf8'));
  } catch {
    return {};
  }
  const icon = manifest?.icon;
  if (typeof icon !== 'string' || icon.length > 8192 || !/^[Mm][0-9A-Za-z.,\s+-]*$/.test(icon)) {
    return {};
  }
  const color = manifest.iconColor;
  return typeof color === 'string' && /^#[0-9A-Fa-f]{6}$/.test(color)
    ? { icon, iconColor: color }
    : { icon };
}

const SDK_PACKAGE = '@vaubaan/plugin-sdk';

/**
 * The SDK range an archive's package.json declares (`peerDependencies["@vaubaan/plugin-sdk"]`,
 * written by vaubaan-plugin build), read as data; `undefined` when missing or unreadable.
 * Never throws.
 */
export function sdkRangeOf(packageFile) {
  let pkg;
  try {
    pkg = JSON.parse(readFileSync(packageFile, 'utf8'));
  } catch {
    return undefined;
  }
  const range = pkg?.peerDependencies?.[SDK_PACKAGE];
  return typeof range === 'string' && range.length <= 200 && /^[0-9A-Za-z.^~<>=|\s*-]+$/.test(range)
    ? range
    : undefined;
}

/** Semver precedence of two `x.y.z[-pre]` versions, newest first. Pure. */
export function newestFirst(a, b) {
  const parse = (v) => {
    const [core, pre] = v.split(/-(.*)/s);
    return { nums: core.split('.').map(Number), pre: pre === undefined ? [] : pre.split('.') };
  };
  const x = parse(a);
  const y = parse(b);
  for (let i = 0; i < 3; i += 1) if (x.nums[i] !== y.nums[i]) return y.nums[i] - x.nums[i];
  if (x.pre.length === 0 || y.pre.length === 0) return x.pre.length - y.pre.length;
  for (let i = 0; i < Math.max(x.pre.length, y.pre.length); i += 1) {
    const p = x.pre[i];
    const q = y.pre[i];
    if (p === undefined) return 1;
    if (q === undefined) return -1;
    if (p === q) continue;
    const pn = /^\d+$/.test(p);
    const qn = /^\d+$/.test(q);
    if (pn && qn) return Number(q) - Number(p);
    if (pn !== qn) return pn ? 1 : -1;
    return q < p ? -1 : 1;
  }
  return 0;
}

/** The most versions of one plugin the index lists (the newest ones). */
export const INDEX_VERSIONS_PER_PLUGIN = 30;

export function allDeclarations(dir = CATALOG) {
  return readdirSync(dir)
    .filter((name) => name.endsWith('.yaml'))
    .sort()
    .map((name) => ({ file: name, ...readDeclaration(readFileSync(join(dir, name), 'utf8'), name) }));
}

function main(argv) {
  const [command, arg] = argv;
  if (command === 'check') {
    const all = allDeclarations();
    const problems = all.flatMap((d) => d.problems);
    for (const problem of problems) console.error(problem);
    console.log(`${all.length} declarations, ${problems.length} problems`);
    return problems.length === 0 ? 0 : 1;
  }
  if (command === 'json') {
    const found = allDeclarations().find((d) => d.declaration.id === arg);
    if (!found || found.problems.length > 0) {
      console.error(found ? found.problems.join('\n') : `no declaration ${arg}`);
      return 1;
    }
    console.log(JSON.stringify(found.declaration));
    return 0;
  }
  if (command === 'changed') {
    // A declaration whose build changed: added, removed, or another repo, path, version or
    // commit. Its name or owners alone change no archive, so nothing is rebuilt for them.
    const out = execFileSync('git', ['diff', '--name-only', `${arg}...HEAD`, '--', CATALOG], {
      encoding: 'utf8',
    });
    const base = execFileSync('git', ['merge-base', arg, 'HEAD'], { encoding: 'utf8' }).trim();
    const built = (text, file) => {
      if (text === null) return null;
      const { declaration } = readDeclaration(text, file);
      return JSON.stringify([declaration.repo, declaration.path, declaration.version, declaration.commit]);
    };
    const ids = out
      .split('\n')
      .filter((path) => path.endsWith('.yaml'))
      .filter((path) => {
        const file = path.slice(CATALOG.length + 1);
        let before = null;
        try {
          before = execFileSync('git', ['show', `${base}:${path}`], {
            encoding: 'utf8',
            stdio: ['ignore', 'pipe', 'ignore'],
          });
        } catch {
          before = null;
        }
        let now = null;
        try {
          now = readFileSync(path, 'utf8');
        } catch {
          now = null;
        }
        return built(before, file) !== built(now, file);
      })
      .map((path) => path.slice(CATALOG.length + 1, -'.yaml'.length));
    console.log(ids.join('\n'));
    return 0;
  }
  if (command === 'index') {
    const manifests = argv[2];
    const packages = argv[3];
    // The index an instance reads (ADR plugin-catalog-rebuilt-from-source, amendments
    // 2026-11-19 and 2026-12-08): every declaration, at its declared version, with its
    // archive's sha256, and the versions published of it, each with its SDK range.
    const published = new Map();
    for (const line of readFileSync(arg, 'utf8').split('\n')) {
      if (line.trim() === '') continue;
      const [id, version, sha256] = line.trim().split(/\s+/);
      if (!published.has(id)) published.set(id, new Map());
      published.get(id).set(version, sha256);
    }
    const all = allDeclarations();
    const problems = all.flatMap((d) => d.problems);
    const plugins = {};
    for (const { declaration } of all) {
      const digests = published.get(declaration.id) ?? new Map();
      const sha256 = digests.get(declaration.version);
      if (!/^[0-9a-f]{64}$/.test(sha256 ?? '')) {
        problems.push(`${declaration.id}: no sha256 for ${declaration.version}`);
        continue;
      }
      const rangeOf = (version) =>
        packages === undefined
          ? undefined
          : sdkRangeOf(join(packages, `${declaration.id}-v${version}.json`));
      const sdk = rangeOf(declaration.version);
      if (packages !== undefined && sdk === undefined) {
        problems.push(`${declaration.id}: no SDK range in the archive of ${declaration.version}`);
        continue;
      }
      // Never a version above the declared one (a release the declaration moved back from),
      // nor one without a digest or an SDK range: an instance could not check it.
      const versions = [...digests]
        .filter(([version, digest]) => newestFirst(version, declaration.version) >= 0 && /^[0-9a-f]{64}$/.test(digest))
        .map(([version, digest]) => ({ version, sha256: digest, sdk: rangeOf(version) }))
        .filter((v) => v.sdk !== undefined)
        .sort((a, b) => newestFirst(a.version, b.version))
        .slice(0, INDEX_VERSIONS_PER_PLUGIN);
      plugins[declaration.id] = {
        name: declaration.name,
        version: declaration.version,
        sha256,
        ...(manifests === undefined ? {} : markOf(join(manifests, `${declaration.id}.json`))),
        ...(sdk === undefined ? {} : { sdk, versions }),
      };
    }
    if (problems.length > 0) {
      for (const problem of problems) console.error(problem);
      return 1;
    }
    console.log(
      JSON.stringify({ schema: 1, generated_at: new Date().toISOString(), plugins }, null, 2),
    );
    return 0;
  }
  console.error(
    'usage: node scripts/declarations.mjs check | json <id> | changed <base> | index <digests> [<manifests>] [<packages>]',
  );
  return 2;
}

if (import.meta.url === `file://${process.argv[1]}`) process.exitCode = main(process.argv.slice(2));
