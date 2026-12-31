const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');
const loadNpmInfo = require('@kne/load-npm-info');
const { parse: parseMdDoc } = require('@kne/md-doc');
const { stripHtml } = require('./prompts');

const DOC_MD_RE = /<!--START_SECTION:DOC_MD-->([\s\S]*?)<!--END_SECTION:DOC_MD-->/;

const extractDocMd = readme => {
  if (!readme || typeof readme !== 'string') {
    return '';
  }
  const m = readme.match(DOC_MD_RE);
  return (m ? m[1] : readme).trim();
};

const splitComponentSections = docMd => {
  if (!docMd) {
    return [];
  }
  return docMd.split(/\n(?=# )/g).filter(s => s.startsWith('# '));
};

const resolvePackageName = (remote, options) => {
  if (remote.packageName) {
    return remote.packageName;
  }
  const map = options.ai?.remotePackageNames || {};
  if (map[remote.name]) {
    return map[remote.name];
  }
  return `@kne-components/${remote.name}`;
};

const SAFE_CACHE_SEGMENT_REG = /^[A-Za-z0-9][A-Za-z0-9._~^-]{0,127}$/;

const isSafeCacheSegment = value => typeof value === 'string' && SAFE_CACHE_SEGMENT_REG.test(value) && !value.includes('..');

const getCacheDir = (options, remoteName, version) => {
  const base = path.resolve(options.ai?.catalogCacheDir || path.resolve(__dirname, '../../data/ai-catalog'));
  const safeVersion = version || 'latest';
  if (!isSafeCacheSegment(remoteName) || !isSafeCacheSegment(safeVersion)) {
    throw new Error(`非法的 remote 名称或版本: ${remoteName}@${safeVersion}`);
  }
  const dir = path.resolve(base, remoteName, safeVersion);
  if (dir !== base && !dir.startsWith(`${base}${path.sep}`)) {
    throw new Error(`缓存目录超出允许范围: ${remoteName}@${safeVersion}`);
  }
  return dir;
};

const isCacheComplete = dir => {
  try {
    return fs.existsSync(path.join(dir, 'index.json')) && fs.existsSync(path.join(dir, 'components.json'));
  } catch {
    return false;
  }
};

const readCachedCatalog = async (dir, remoteName, version) => {
  const [index, components, meta] = await Promise.all([
    fsp.readFile(path.join(dir, 'index.json'), 'utf8').then(JSON.parse),
    fsp.readFile(path.join(dir, 'components.json'), 'utf8').then(JSON.parse),
    fsp
      .readFile(path.join(dir, 'meta.json'), 'utf8')
      .then(JSON.parse)
      .catch(() => ({}))
  ]);
  return {
    remote: remoteName,
    version,
    packageName: meta.packageName,
    meta,
    index,
    components
  };
};

const buildCatalogFromReadme = (readme, remoteName) => {
  const docMd = extractDocMd(readme);
  const sections = splitComponentSections(docMd);
  const index = [];
  const components = {};

  sections.forEach(section => {
    let parsed;
    try {
      parsed = parseMdDoc(section);
    } catch {
      return;
    }
    const name = parsed.name || '';
    if (!name) {
      return;
    }
    const token = `${remoteName}:${name}`;
    const summary = stripHtml(parsed.summary).slice(0, 400);
    index.push({ name, token, summary });
    components[name] = {
      name,
      token,
      summary: parsed.summary || '',
      api: parsed.api || '',
      examples: (parsed.example?.list || []).map((ex, i) => ({
        id: String(i),
        title: ex.title || `示例${i + 1}`,
        description: ex.description || '',
        code: ex.code || ''
      }))
    };
  });

  return { index, components };
};

const ensureRemoteCatalog = async (remote, options) => {
  const name = remote?.name;
  const version = remote?.version || 'latest';
  if (!name) {
    return null;
  }

  let dir;
  try {
    dir = getCacheDir(options, name, version);
  } catch (e) {
    console.warn(`[ai-catalog] ${e.message}`);
    return null;
  }
  if (isCacheComplete(dir)) {
    const cached = await readCachedCatalog(dir, name, version);
    if ((cached.index || []).length || Object.keys(cached.components || {}).length) {
      return cached;
    }
  }

  const packageName = resolvePackageName(remote, options);
  const writeEmpty = async error => {
    await fsp.mkdir(dir, { recursive: true });
    const empty = { index: [], components: {} };
    await Promise.all([
      fsp.writeFile(path.join(dir, 'meta.json'), JSON.stringify({ packageName, version, error, builtAt: Date.now() }, null, 2)),
      fsp.writeFile(path.join(dir, 'index.json'), JSON.stringify(empty.index, null, 2)),
      fsp.writeFile(path.join(dir, 'components.json'), JSON.stringify(empty.components, null, 2))
    ]);
    return { remote: name, version, packageName, error, ...empty };
  };

  const loadOpts = {};
  if (options.ai?.npmRegistry) {
    loadOpts.registry = options.ai.npmRegistry;
  }

  let info;
  try {
    const pkgSpec = version && version !== 'latest' ? `${packageName}@${version}` : packageName;
    info = await loadNpmInfo(pkgSpec, loadOpts);
  } catch (e) {
    console.warn(`[ai-catalog] load-npm-info failed for ${packageName}@${version}: ${e.message}`);
    return writeEmpty(e.message);
  }

  try {
    const { index, components } = buildCatalogFromReadme(info.readme, name);
    await fsp.mkdir(dir, { recursive: true });
    await Promise.all([
      fsp.writeFile(path.join(dir, 'meta.json'), JSON.stringify({ packageName, version: info.version || version, builtAt: Date.now() }, null, 2)),
      fsp.writeFile(path.join(dir, 'index.json'), JSON.stringify(index, null, 2)),
      fsp.writeFile(path.join(dir, 'components.json'), JSON.stringify(components, null, 2))
    ]);

    return {
      remote: name,
      version: info.version || version,
      packageName,
      index,
      components
    };
  } catch (e) {
    console.warn(`[ai-catalog] build failed for ${packageName}@${version}: ${e.message}`);
    return writeEmpty(e.message);
  }
};

const withTimeout = (promise, ms, label) => {
  let timer;
  return Promise.race([
    Promise.resolve(promise).finally(() => clearTimeout(timer)),
    new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error(`${label} timeout after ${ms}ms`)), ms);
    })
  ]);
};

const ensureRemotesCatalogs = async (remotes, options) => {
  const list = Array.isArray(remotes) ? remotes : [];
  const timeoutMs = Number(options.ai?.catalogTimeoutMs) > 0 ? Number(options.ai.catalogTimeoutMs) : 20000;
  const results = await Promise.all(
    list.map(remote =>
      withTimeout(ensureRemoteCatalog(remote, options), timeoutMs, remote?.name || 'remote').catch(e => {
        console.warn(`[ai-catalog] ${remote?.name || '?'}: ${e.message}`);
        return null;
      })
    )
  );
  return results.filter(Boolean);
};

const getExampleCode = (catalogs, { remote, version, component, exampleId }) => {
  const cat = (catalogs || []).find(c => c.remote === remote && (!version || c.version === version || String(c.version) === String(version))) || (catalogs || []).find(c => c.remote === remote);
  if (!cat) {
    return { error: `catalog not found: ${remote}` };
  }
  const comp = cat.components?.[component];
  if (!comp) {
    return { error: `component not found: ${component}` };
  }
  const ex = (comp.examples || []).find(e => String(e.id) === String(exampleId));
  if (!ex) {
    return { error: `example not found: ${exampleId}` };
  }
  return { title: ex.title, description: ex.description, code: ex.code || '' };
};

module.exports = {
  ensureRemotesCatalogs,
  ensureRemoteCatalog,
  getExampleCode,
  getCacheDir,
  isSafeCacheSegment,
  buildCatalogFromReadme,
  extractDocMd,
  resolvePackageName
};
