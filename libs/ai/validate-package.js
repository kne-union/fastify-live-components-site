/**
 * Live 包规范 1.0.0 校验器（服务端 AI 生成链路）。
 * 与 @kne/live-package/src/validate.js 保持同一套规则；
 * 修改任一处须同步另一处，并以 live-package-rfc/SPEC.zh-CN.md 为准。
 */
const LIVE_SPEC_VERSION = '1.0.0';
const LIVE_MAX_DEPTH = 8;
const LIVE_BUILTINS = ['React', 'Antd', 'props', 'render', 'PureGlobal', 'assets'];
const NAME_REG = /^[A-Z][A-Za-z0-9]*$/;
const IDENT_REG = /^[A-Za-z_$][\w$]*$/;
const REMOTE_TOKEN_REG = /^[^\s:]+:[^\s:@]+(@[A-Za-z_$][\w$]*)?$/;
const ASSET_EXT_REG = /\.(json|svg|txt|md|png|jpe?g|gif|webp|avif|bmp|ico)$/i;
const MANIFEST_PATH = 'manifest.json';

/** RFC 1.0.0 §3.3：相对包根、/ 分隔、无绝对路径、无 .. 段、无反斜杠 */
const isValidPackagePath = value => {
  if (typeof value !== 'string' || !value || value.startsWith('/') || value.includes('\\')) {
    return false;
  }
  return !value.split('/').some(segment => segment === '' || segment === '.' || segment === '..');
};

const isObject = value => Boolean(value) && typeof value === 'object' && !Array.isArray(value);

const normalizeComponentDefinition = value => {
  const source = isObject(value) ? value : {};
  return {
    entry: typeof source.entry === 'string' ? source.entry : '',
    scope: isObject(source.scope) ? source.scope : {},
    libs: Array.isArray(source.libs) ? source.libs : [],
    dependencies: isObject(source.dependencies) ? source.dependencies : {},
    components: isObject(source.components) ? source.components : {},
    styles: Array.isArray(source.styles) ? source.styles : [],
    styleDependencies: Array.isArray(source.styleDependencies) ? source.styleDependencies : [],
    props: isObject(source.props) ? source.props : {}
  };
};

const parsePackageInput = (body = {}) => {
  const pkg = isObject(body.pkg) ? body.pkg : null;
  const files = isObject(body.files) ? body.files : pkg && isObject(pkg.files) ? pkg.files : null;
  if (!files) {
    return { error: '缺少 .live 包文件树：请提供 files 或 pkg.files' };
  }

  const cleanFiles = {};
  for (const path of Object.keys(files)) {
    if (!isValidPackagePath(path)) {
      return { error: `非法包内文件路径: ${path}` };
    }
    const content = files[path];
    if (typeof content !== 'string') {
      return { error: `文件内容必须为 UTF-8 字符串: ${path}` };
    }
    cleanFiles[path] = content;
  }

  let manifest;
  if (isObject(body.manifest)) {
    manifest = body.manifest;
    cleanFiles[MANIFEST_PATH] = `${JSON.stringify(manifest, null, 2)}\n`;
  } else if (isObject(pkg?.manifest)) {
    manifest = pkg.manifest;
    if (!Object.prototype.hasOwnProperty.call(cleanFiles, MANIFEST_PATH)) {
      cleanFiles[MANIFEST_PATH] = `${JSON.stringify(manifest, null, 2)}\n`;
    }
  } else if (typeof cleanFiles[MANIFEST_PATH] === 'string') {
    try {
      manifest = JSON.parse(cleanFiles[MANIFEST_PATH]);
    } catch (e) {
      return { error: `manifest.json 无法解析: ${e.message}` };
    }
  } else {
    return { error: '缺少 manifest.json' };
  }

  if (!isObject(manifest)) {
    return { error: 'manifest.json 必须为 JSON 对象' };
  }

  return { manifest, files: cleanFiles };
};

const collectLayerNames = definition => {
  const names = [];
  Object.keys(definition.scope || {}).forEach(name => names.push(name));
  (definition.libs || []).forEach(lib => {
    if (isObject(lib)) {
      if (lib.name) {
        names.push(lib.name);
      }
      if (Array.isArray(lib.alias)) {
        lib.alias.forEach(alias => alias && names.push(alias));
      }
    }
  });
  Object.keys(definition.dependencies || {}).forEach(name => names.push(name));
  Object.keys(definition.components || {}).forEach(name => names.push(name));
  return names;
};

const validateDefinition = (definition, files, errors, { prefix, depth, entryStack, remotes }) => {
  if (depth > LIVE_MAX_DEPTH) {
    errors.push(`${prefix}嵌套深度超过 ${LIVE_MAX_DEPTH}`);
    return;
  }

  const entry = definition.entry;
  if (!isValidPackagePath(entry)) {
    errors.push(`${prefix}entry 路径无效: ${entry}`);
  } else if (!/\.(jsx|js)$/.test(entry)) {
    errors.push(`${prefix}entry 必须为 .jsx 或 .js: ${entry}`);
  } else if (!Object.prototype.hasOwnProperty.call(files, entry)) {
    errors.push(`${prefix}缺少入口文件: ${entry}`);
  } else if (entryStack.includes(entry)) {
    errors.push(`${prefix}组件定义存在环: ${entry}`);
  }

  Object.keys(definition.scope || {}).forEach(name => {
    const token = definition.scope[name];
    if (!IDENT_REG.test(name)) {
      errors.push(`${prefix}scope 注入名无效: ${name}`);
    }
    if (!REMOTE_TOKEN_REG.test(String(token || ''))) {
      errors.push(`${prefix}scope token 无效: ${name} = ${token}`);
      return;
    }
    const remoteName = String(token).split(':')[0];
    if (!remotes.has(remoteName) && remoteName !== 'components-core') {
      errors.push(`${prefix}scope 引用了未声明的 remote: ${remoteName}`);
    }
  });

  (definition.libs || []).forEach((lib, index) => {
    if (!isObject(lib) || !IDENT_REG.test(lib.name || '')) {
      errors.push(`${prefix}libs[${index}].name 无效`);
    } else if (lib.name === 'React' || lib.name === 'Antd') {
      errors.push(`${prefix}libs[${index}] 不得声明内置库 ${lib.name}`);
    }
    if (isObject(lib) && Array.isArray(lib.alias)) {
      lib.alias.forEach(alias => {
        if (!IDENT_REG.test(alias)) {
          errors.push(`${prefix}libs alias 无效: ${alias}`);
        }
      });
    }
  });

  Object.keys(definition.dependencies || {}).forEach(name => {
    const filePath = definition.dependencies[name];
    if (!IDENT_REG.test(name)) {
      errors.push(`${prefix}dependencies 注入名无效: ${name}`);
    }
    if (!isValidPackagePath(filePath) || !Object.prototype.hasOwnProperty.call(files, filePath)) {
      errors.push(`${prefix}缺少依赖文件: ${filePath}`);
    } else if (!/\.(js|jsx)$/.test(filePath)) {
      errors.push(`${prefix}dependencies 必须为 .js 或 .jsx: ${filePath}`);
    }
  });

  const names = collectLayerNames(definition);
  const seen = new Set();
  names.forEach(name => {
    if (LIVE_BUILTINS.includes(name)) {
      errors.push(`${prefix}注入名与内置名冲突: ${name}`);
    }
    if (seen.has(name)) {
      errors.push(`${prefix}注入名重复: ${name}`);
    }
    seen.add(name);
  });

  const styles = definition.styles || [];
  const partials = definition.styleDependencies || [];
  const styleSeen = new Set();
  styles.forEach(item => {
    if (!isValidPackagePath(item) || !/\.(css|scss)$/.test(item)) {
      errors.push(`${prefix}styles 路径无效: ${item}`);
    } else if (!Object.prototype.hasOwnProperty.call(files, item)) {
      errors.push(`${prefix}缺少样式文件: ${item}`);
    }
    styleSeen.add(item);
  });
  partials.forEach(item => {
    if (!isValidPackagePath(item) || !item.endsWith('.scss')) {
      errors.push(`${prefix}styleDependencies 必须为 .scss: ${item}`);
    } else if (styleSeen.has(item)) {
      errors.push(`${prefix}styles 与 styleDependencies 重复: ${item}`);
    } else if (!Object.prototype.hasOwnProperty.call(files, item)) {
      errors.push(`${prefix}缺少样式 partial: ${item}`);
    }
  });

  const propsDecl = definition.props || {};
  if (isObject(propsDecl.schema) && propsDecl.schema.type && propsDecl.schema.type !== 'object') {
    errors.push(`${prefix}props.schema.type 必须为 object`);
  }

  const nextStack = isValidPackagePath(entry) ? entryStack.concat(entry) : entryStack;
  Object.keys(definition.components || {}).forEach(name => {
    if (!NAME_REG.test(name)) {
      errors.push(`${prefix}子组件名无效: ${name}`);
      return;
    }
    if (!isObject(definition.components[name])) {
      errors.push(`${prefix}子组件定义必须为对象: ${name}`);
      return;
    }
    validateDefinition(normalizeComponentDefinition(definition.components[name]), files, errors, {
      prefix: `${prefix}${name}.`,
      depth: depth + 1,
      entryStack: nextStack,
      remotes
    });
  });
};

/** RFC 1.0.0 §9：加载前校验（包级 + 每个组件定义） */
const validateLivePackage = (pkg, { hostRemotes = [] } = {}) => {
  const errors = [];
  if (!isObject(pkg)) {
    return { ok: false, errors: ['包内容无效'] };
  }
  const files = isObject(pkg.files) ? pkg.files : {};
  const manifest = isObject(pkg.manifest) ? pkg.manifest : {};

  if (manifest.specVersion !== LIVE_SPEC_VERSION) {
    errors.push(`specVersion 必须为 ${LIVE_SPEC_VERSION}`);
  }
  if (!NAME_REG.test(manifest.name || '')) {
    errors.push('name 必须匹配 ^[A-Z][A-Za-z0-9]*$');
  }
  if (!String(manifest.version || '').trim()) {
    errors.push('version 不能为空');
  }

  const remotes = new Set(hostRemotes.filter(Boolean));
  const remoteNames = new Set();
  (Array.isArray(manifest.remotes) ? manifest.remotes : []).forEach((item, index) => {
    if (!isObject(item) || !String(item.remote || '').trim()) {
      errors.push(`remotes[${index}].remote 不能为空`);
      return;
    }
    if (remoteNames.has(item.remote)) {
      errors.push(`remote 重复: ${item.remote}`);
    }
    remoteNames.add(item.remote);
    remotes.add(item.remote);
  });

  Object.keys(files).forEach(path => {
    if (!isValidPackagePath(path)) {
      errors.push(`非法文件路径: ${path}`);
    }
  });

  if (isValidPackagePath(MANIFEST_PATH) && !Object.prototype.hasOwnProperty.call(files, MANIFEST_PATH)) {
    errors.push('包内缺少 manifest.json');
  }

  validateDefinition(normalizeComponentDefinition(manifest), files, errors, {
    prefix: '',
    depth: 0,
    entryStack: [],
    remotes
  });

  return { ok: errors.length === 0, errors, manifest };
};

const isAssetPath = path => ASSET_EXT_REG.test(path);

module.exports = {
  LIVE_SPEC_VERSION,
  LIVE_MAX_DEPTH,
  LIVE_BUILTINS,
  MANIFEST_PATH,
  isValidPackagePath,
  parsePackageInput,
  validateLivePackage,
  normalizeComponentDefinition,
  isAssetPath
};
