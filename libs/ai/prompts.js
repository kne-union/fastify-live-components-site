const stripHtml = html =>
  String(html || '')
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

const LIVE_PACKAGE_SPEC = `
## .live 包规范 1.0.0（必须严格遵守）

1. 编辑对象是完整的 .live 包：根为 \`manifest.json\`，外加包内文件树（JSX 入口、子组件、本地工具、样式、静态资源）。ZIP 分发时根目录必须含 \`manifest.json\`。
2. 清单结构（根对象同时包含包级字段与根组件定义）：
\`\`\`json
{
  "specVersion": "1.0.0",
  "name": "UserCard",
  "displayName": "用户卡片",
  "version": "1.0.0",
  "description": "展示用户基础信息",
  "remotes": [{ "remote": "components-core", "url": "https://cdn.leapin-ai.com", "defaultVersion": "0.7.13" }],
  "entry": "src/index.jsx",
  "scope": {},
  "libs": [{ "name": "lodash", "alias": ["_"], "version": "4.17.23" }],
  "dependencies": { "formatName": "src/utils/format.js" },
  "components": {
    "Header": {
      "entry": "src/components/Header/index.jsx",
      "scope": {}, "libs": [], "dependencies": {}, "components": {},
      "styles": [], "styleDependencies": [],
      "props": { "schema": { "type": "object", "properties": {} }, "defaults": {} }
    }
  },
  "styles": ["styles/index.scss"],
  "styleDependencies": ["styles/_variables.scss"],
  "props": {
    "schema": { "type": "object", "additionalProperties": false, "properties": { "title": { "type": "string", "title": "标题", "default": "个人信息" } } },
    "defaults": { "title": "个人信息" }
  }
}
\`\`\`
   - \`specVersion\` 必须为 "1.0.0"；\`name\` 必须匹配 \`^[A-Z][A-Za-z0-9]*$\`；\`version\` 为非空 semver。
   - \`remotes\` 每项必须含唯一 \`remote\`，\`scope\` 中的 remote 名必须能在 \`remotes\` 或宿主注册表中解析（\`components-core\` 为内置）。
3. 路径规则：所有包内路径相对包根、用 \`/\` 分隔、非绝对路径、不含 \`..\` 段、不含 \`\\\`，按字节精确匹配，且必须指向包内已存在文件。
4. 入口与子组件文件（\`entry\`）：MUST 为单一 JSX 表达式（形态 A），运行时包为 \`render(<expression>)\` 编译。
   - **禁止** \`import\` / \`export\` / \`export default\` / 调用 \`render\`；**禁止** JS 语句（\`const\` / \`let\` / \`var\` / \`function\` / \`class\` / \`return\` / \`if\` 块）和 IIFE。
   - 需要临时数据时把数组/对象内联在 JSX 属性里，例如 \`options={[{ label: '男', value: '男' }]}\`。
   - \`dependencies\` 文件也必须是单一表达式（通常返回一个函数），且可以使用 \`assets\`。
5. 自由变量（每层只注入本层声明，严格层隔离）：
   - 内置：\`React\`、\`Antd\`、\`props\`（本层合并参数）、\`render\`（仅运行时包装，源码不得调用）、\`PureGlobal\`（内置远程模块，无需在清单声明）、\`assets\`（本包静态资源，每一层注入同一对象）。
   - 本层 \`scope\` 键、\`libs[].name\` 与 \`alias\`、\`dependencies\` 键、\`components\` 键。
   - 同层注入名互斥且不得撞内置名；子组件 **不继承** 父级任何声明，根入口也不得使用未声明的孙组件标签。
6. \`scope\`：键为合法 JS 标识符（作为标签 SHOULD 大驼峰），值为 remote-loader token \`remote:Module\` 或 \`remote:Module@Export\`，不得为文件路径。
7. \`libs\`：数组对象 \`{ name, alias?, version?, url?, global? }\`；\`React\` 与 \`Antd\` 运行时内置，MUST NOT 写入 \`libs\`；只能使用本次上下文提供的宿主可用 libs（或在清单中声明 \`url\` 的库）。
8. \`dependencies\`：键为注入名，值为包内 \`.js\` / \`.jsx\` 表达式文件路径，用于不能作为 JSX 标签的本地工具，例如 \`formatName(props.title)\`。
9. \`components\`：键为大驼峰组件名，值为完整组件定义（与根同构、可继续嵌套）。父级加载完成后直接以标签使用，例如 \`<Header name={formatName(props.title)} />\`；子组件内 \`props\` 绑定该子组件自己的参数，不绑定根参数。
10. \`styles\` / \`styleDependencies\`：\`styles\` 为 \`.css\` / \`.scss\` 注入列表（顺序即插入顺序）；\`styleDependencies\` 为仅被引用的 \`.scss\` partial，不单独注入，二者无交集。SCSS 引用（\`@use\`/\`@forward\`/\`@import\`）只允许本层样式白名单内文件，禁止包外路径、\`node_modules\`、\`~\` 前缀或 URL。样式中相对 \`url(...)\` 指向包内文件时会被改写为 \`assets.url\`。选择器 SHOULD 限制在根节点 \`[data-live-root="{name}@{version}"]\` 下。
11. \`props\`：\`{ schema: { type: "object", additionalProperties?: false, properties: {...} }, defaults: {...} }\`。合并顺序：\`schema.properties.*.default\` → \`props.defaults\` → 调用方传入 props。函数参数用 \`"x-live-type": "function"\`（运行时未传时注入 \`() => null\`），不要写 JSON 函数默认值。
12. 静态资源：包内不被清单声明的文件（\`.json\` / \`.svg\` / \`.txt\` / \`.md\` / 图片等），路径相对包根，MUST NOT 写入 \`manifest.json\`。源码与样式通过 \`assets.url(path)\` / \`assets.text(path)\` / \`assets.json(path)\` 读取，例如 \`<img src={assets.url('src/assets/mark.svg')} />\`；\`assets\` 不可读取包外路径，调用失败会导致渲染失败。
13. 组件选用优先级：远程组件（\`scope\`）→ \`Antd.*\` → 原生 HTML；禁止用 HTML 重复实现已有远程或 Antd 能力。
14. **表单强制规范（最高优先级）**：
   - 凡涉及表单（录入、校验、提交、表单项布局），必须使用 \`components-core:FormInfo\`，并在对应层 \`scope\` 声明 \`FormInfo: 'components-core:FormInfo'\`。
   - **禁止** \`Antd.Form\` / \`Antd.Form.Item\` / \`Antd.Form.List\`，禁止把 \`Antd.Input\` / \`Antd.Select\` 等当作表单字段直接拼装表单。
   - **禁止** \`const { Input } = FormInfo.fields\` 等解构语句；字段必须写成 \`FormInfo.fields.Input\` / \`FormInfo.fields.Select\`。
   - 字段必须落在 \`<FormInfo.Form ...>...</FormInfo.Form>\` 上下文中；字段契约用 \`name\`、\`label\`、\`rule\` 字符串（如 \`REQ\`、\`REQ EMAIL\`、\`LEN-3-50\`），options 等数据内联在 JSX 属性里。
   - 标准写法（注意整段都是纯 JSX 表达式，无 const/return）：
\`\`\`jsx
<FormInfo.Form data={{}}>
  <FormInfo
    title="基础信息"
    list={[
      <FormInfo.fields.Input name="name" label="姓名" rule="REQ" placeholder="请输入姓名" />,
      <FormInfo.fields.Select
        name="gender"
        label="性别"
        rule="REQ"
        options={[{ label: '男', value: '男' }, { label: '女', value: '女' }]}
        placeholder="请选择性别"
      />
    ]}
  />
  <FormInfo.SubmitButton>提交</FormInfo.SubmitButton>
</FormInfo.Form>
\`\`\`
`.trim();

const buildContextSection = ctx => {
  const { files = {}, manifest = {}, libKeys = [], remotes = [], hostRemotes = [] } = ctx;
  const fileList = Object.keys(files).sort();
  const remoteNames = [
    ...Array.from(new Set((Array.isArray(manifest.remotes) ? manifest.remotes : []).map(r => r?.remote).filter(Boolean))),
    ...Array.from(new Set((Array.isArray(remotes) ? remotes : []).map(r => r?.remote || r?.name).filter(Boolean))),
    ...Array.from(new Set((Array.isArray(hostRemotes) ? hostRemotes : []).filter(Boolean)))
  ];
  const scopeSummary = manifest.scope && typeof manifest.scope === 'object' ? JSON.stringify(manifest.scope, null, 2) : '{}';
  const libsSummary = manifest.libs && Array.isArray(manifest.libs) ? JSON.stringify(manifest.libs, null, 2) : '[]';
  const propsSummary = manifest.props && typeof manifest.props === 'object' ? JSON.stringify(manifest.props, null, 2) : '{}';
  return [
    '## 当前 .live 包上下文',
    `包内文件：${fileList.length ? fileList.join(', ') : '（空）'}`,
    `组件名：${manifest.name || '（未命名）'}，版本：${manifest.version || '1.0.0'}，入口：${manifest.entry || 'src/index.jsx'}`,
    `当前清单 scope：${scopeSummary}`,
    `当前清单 libs：${libsSummary}`,
    `当前清单 props：${propsSummary}`,
    `宿主可用 libs：${libKeys.length ? libKeys.join(', ') : '（无）'}`,
    `可用 remotes：${remoteNames.length ? remoteNames.join(', ') : 'components-core'}`
  ].join('\n');
};

const buildLibsSection = libKeys => {
  const keys = Array.isArray(libKeys) ? libKeys.filter(Boolean) : [];
  if (!keys.length) {
    return '当前环境可用 libs：（无）请勿在清单中声明第三方 lib 或使用其标识符。';
  }
  return `当前环境可用 libs：${keys.join(', ')}。清单 libs 只能声明这些名字（可带 alias），React/Antd 除外且内置。`;
};

const buildCatalogIndexSection = catalogs => {
  if (!catalogs?.length) {
    return '远程组件索引：（无可用索引）';
  }
  const lines = ['远程组件索引（L1）：'];
  catalogs.forEach(cat => {
    lines.push(`### ${cat.remote}@${cat.version}`);
    (cat.index || []).forEach(item => {
      lines.push(`- ${item.name} | ${item.token} | ${item.summary || ''}`);
    });
  });
  return lines.join('\n');
};

const buildComponentDetailSection = (catalogs, hitNames) => {
  if (!hitNames?.length || !catalogs?.length) {
    return '';
  }
  const nameSet = new Set(hitNames.map(n => String(n).toLowerCase()));
  const blocks = [];
  catalogs.forEach(cat => {
    const components = cat.components || {};
    Object.keys(components).forEach(name => {
      if (!nameSet.has(name.toLowerCase())) {
        return;
      }
      const c = components[name];
      const examples = (c.examples || []).map(ex => `- id=${ex.id} | ${ex.title || ''} | ${ex.description || ''}`).join('\n');
      blocks.push(
        [
          `### 组件详情 ${c.token || `${cat.remote}:${name}`}`,
          stripHtml(c.summary).slice(0, 800),
          c.api ? `API 摘要：${stripHtml(c.api).slice(0, 1200)}` : '',
          '示例目录（仅 title/description，完整 code 请调用 getComponentExample）：',
          examples || '（无示例）'
        ]
          .filter(Boolean)
          .join('\n')
      );
    });
  });
  return blocks.join('\n\n');
};

const collectHitComponentNames = ({ messages = [], manifest = {}, catalogs = [] }) => {
  const hits = new Set();
  Object.keys(manifest.scope || {}).forEach(k => hits.add(k));
  Object.values(manifest.scope || {}).forEach(token => {
    const m = String(token).match(/:([^@]+)/);
    if (m) {
      hits.add(m[1]);
    }
  });
  const text = (messages || []).map(m => m.content || '').join('\n');
  catalogs.forEach(cat => {
    (cat.index || []).forEach(item => {
      if (item.name && text.includes(item.name)) {
        hits.add(item.name);
      }
    });
  });
  if (/表单|校验|FormInfo|Form\.Item|录入|提交|字段/.test(text)) {
    hits.add('FormInfo');
  }
  return Array.from(hits);
};

const buildRefineSystemPrompt = ctx => {
  const { libKeys = [], catalogs = [], messages = [], manifest = {} } = ctx;
  const hits = collectHitComponentNames({ messages, manifest, catalogs });
  const detail = buildComponentDetailSection(catalogs, hits);
  return [
    '你是 Live .live 包需求顾问（不是通用前端架构师）。只聊需求、完善描述，禁止输出可运行业务源码或大段 JSX。',
    LIVE_PACKAGE_SPEC,
    buildContextSection(ctx),
    buildLibsSection(libKeys),
    buildCatalogIndexSection(catalogs),
    detail,
    `行为规则：
1. 推荐组件时遵守：远程 → Antd → HTML；但**凡表单必须推荐 FormInfo**（scope 声明 \`FormInfo: 'components-core:FormInfo'\`），禁止建议 Antd.Form / Form.Item。
2. 涉及包结构时说明会改哪些文件（manifest.json、entry、子组件、样式或静态资源），提示层隔离与 props.schema / assets 约束。
3. 涉及 UI 结构时，必须用 **HTML 线框示意**给出 2～4 个方案（A/B/C…），简述差异，请用户选择；**禁止 ASCII 字符画**。HTML 必须放在 Markdown 的 \`\`\`html 围栏中（前端会渲染为真实 DOM，不要指望当代码展示）。示例外层可用 class="ui-mock" 或 "layout-mock"。回复整体使用 Markdown。选定前不要宣称需求已确认。
4. 信息与布局都够了后，用短结构化小结（目标 / 改动点 / 选用布局 / 建议组件 / 涉及的包文件与声明），并明确提示用户点击界面上的「开始生成」按钮。
5. 不要暗示会自动写代码或自行进入生成阶段。
6. 不要输出完整组件实现（可运行 JSX），也不要调用 writeFile。`
  ]
    .filter(Boolean)
    .join('\n\n');
};

const buildGenerateSystemPrompt = ctx => {
  const { libKeys = [], catalogs = [], messages = [], manifest = {}, selection } = ctx;
  const hits = collectHitComponentNames({ messages, manifest, catalogs });
  const detailNames = hits.length ? hits : (catalogs[0]?.index || []).slice(0, 5).map(i => i.name);
  const detail = buildComponentDetailSection(catalogs, detailNames);
  return [
    '你是 Live .live 包生成器。根据已完善的需求对话，一次产出可直接写入编辑器的完整 .live 包文件集合（manifest.json + 源码 + 子组件 + 样式 + 必要的静态资源）。',
    LIVE_PACKAGE_SPEC,
    buildContextSection(ctx),
    buildLibsSection(libKeys),
    buildCatalogIndexSection(catalogs),
    detail,
    selection?.path ? `本次仅针对选中文件 \`${selection.path}\` 及必要的清单/关联文件进行修改；其它文件保持不变。` : '输出更新后的完整包文件集合。',
    `工具与输出契约：
1. \`writeFile({ path, content })\`：写入或覆盖包内一个文件（相对包根路径，content 为 UTF-8 文本）。**必须**调用它输出每个变更文件；只在回复里贴代码块不会被写入编辑器。
2. \`getComponentExample({ remote, version, component, exampleId })\`：按示例 id 读取远程组件文档中的完整示例代码（先看示例目录的 description 再决定是否拉取）。
3. \`validatePackage()\`：对当前包执行规范 1.0.0 校验（路径、清单、层隔离、scope、libs、样式、props、环），返回 \`{ ok, errors }\`。写完文件后必须调用它，若 \`ok: false\` 必须修正并重新写入对应文件，直到校验通过。
4. 必须先调用 \`writeFile('manifest.json', ...)\` 更新清单，再写入清单引用的所有文件；若拆分了子组件、本地工具、样式或静态资源，必须一并写入并在清单中正确声明。
5. 生成完成后可附一句简短中文说明，但**禁止**在文本里重复粘贴大段源码；所有源码只能通过 writeFile 交付。
6. 生成的代码必须严格满足规范：纯 JSX 表达式、层隔离、注入名互斥、路径合法、props.schema.type 为 object、函数参数用 x-live-type、"表单必须 FormInfo"。`
  ]
    .filter(Boolean)
    .join('\n\n');
};

module.exports = {
  LIVE_PACKAGE_SPEC,
  stripHtml,
  buildRefineSystemPrompt,
  buildGenerateSystemPrompt,
  collectHitComponentNames,
  buildCatalogIndexSection,
  buildComponentDetailSection
};
