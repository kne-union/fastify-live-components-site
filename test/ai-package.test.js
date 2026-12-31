const { expect } = require('chai');
const { MockLanguageModelV3, MockLanguageModelV4, convertArrayToReadableStream } = require('ai/test');

// ai 7.1 起使用 LanguageModelV4：text-delta 需要 text-start/end 包裹，finishReason 为 { unified, raw }
const MockModel = MockLanguageModelV4 || MockLanguageModelV3;
const isV4Model = Boolean(MockLanguageModelV4);
const normalizeParts = parts =>
  parts.flatMap(part => {
    if (isV4Model && part.type === 'text-delta') {
      return [
        { type: 'text-start', id: 'txt' },
        { type: 'text-delta', id: 'txt', delta: part.delta },
        { type: 'text-end', id: 'txt' }
      ];
    }
    if (isV4Model && part.type === 'finish') {
      return [{ ...part, finishReason: { unified: part.finishReason, raw: part.finishReason } }];
    }
    return [part];
  });
const { createFastify } = require('./helpers/app');
const { parsePackageInput, validateLivePackage, isValidPackagePath } = require('../libs/ai/validate-package');
const { buildGenerateSystemPrompt, buildRefineSystemPrompt } = require('../libs/ai/prompts');
const { ensureRemoteCatalog, getCacheDir } = require('../libs/ai/catalog');
const { createSseWriter } = require('../libs/ai/run');

const manifest = {
  specVersion: '1.0.0',
  name: 'UserCard',
  displayName: '用户卡片',
  version: '1.0.0',
  description: '',
  remotes: [],
  entry: 'src/index.jsx',
  scope: {},
  libs: [],
  dependencies: {},
  components: {},
  styles: [],
  styleDependencies: [],
  props: {
    schema: { type: 'object', properties: { title: { type: 'string', default: '个人信息' } } },
    defaults: { title: '个人信息' }
  }
};

const validFiles = {
  'manifest.json': `${JSON.stringify(manifest, null, 2)}\n`,
  'src/index.jsx': '<Antd.Card title={props.title}>{assets.text("src/data/label.txt")}</Antd.Card>\n',
  'src/data/label.txt': 'hello'
};

const parseSse = payload =>
  String(payload || '')
    .split('\n\n')
    .map(block => block.trim())
    .filter(block => block.startsWith('data:'))
    .map(block => JSON.parse(block.slice(5).trim()));

const createMockModel = steps => {
  let calls = 0;
  return new MockModel({
    doStream: async () => {
      const parts = steps[calls] || [{ type: 'text-delta', delta: '' }];
      calls += 1;
      return { stream: convertArrayToReadableStream(normalizeParts(parts)) };
    }
  });
};

const toolCallPart = (toolName, input) => ({
  type: 'tool-call',
  toolCallId: `call-${toolName}-${Math.random().toString(36).slice(2)}`,
  toolName,
  input: JSON.stringify(input)
});

const finishPart = {
  type: 'finish',
  finishReason: 'stop',
  usage: { inputTokens: 0, outputTokens: 0, totalTokens: 0 }
};

describe('AI .live 包规范 1.0.0', () => {
  describe('路径与清单校验', () => {
    it('should validate package paths per RFC 3.3', () => {
      expect(isValidPackagePath('src/index.jsx')).to.equal(true);
      expect(isValidPackagePath('src/assets/mark.svg')).to.equal(true);
      expect(isValidPackagePath('/src/index.jsx')).to.equal(false);
      expect(isValidPackagePath('src/../index.jsx')).to.equal(false);
      expect(isValidPackagePath('src\\index.jsx')).to.equal(false);
      expect(isValidPackagePath('src//index.jsx')).to.equal(false);
      expect(isValidPackagePath('')).to.equal(false);
    });

    it('should parse files and pkg inputs and reject invalid paths', () => {
      const fromFiles = parsePackageInput({ files: validFiles });
      expect(fromFiles.error).to.equal(undefined);
      expect(fromFiles.manifest.name).to.equal('UserCard');

      const fromPkg = parsePackageInput({ pkg: { manifest, files: validFiles } });
      expect(fromPkg.error).to.equal(undefined);
      expect(fromPkg.manifest.name).to.equal('UserCard');

      expect(parsePackageInput({ files: { 'src/../x.jsx': 'x' } }).error).to.be.a('string');
      expect(parsePackageInput({ files: { 'src/index.jsx': 123 } }).error).to.be.a('string');
      expect(parsePackageInput({ mode: 'generate' }).error).to.be.a('string');
    });

    it('should accept valid package with layered components, styles and assets', () => {
      const pkg = {
        manifest: Object.assign({}, manifest, {
          libs: [{ name: 'lodash', alias: ['_'] }],
          dependencies: { formatName: 'src/utils/format.js' },
          components: {
            Header: {
              entry: 'src/components/Header/index.jsx',
              scope: {},
              libs: [],
              dependencies: {},
              components: {},
              styles: ['src/components/Header/index.scss'],
              styleDependencies: ['src/components/Header/_variables.scss'],
              props: { schema: { type: 'object', properties: {} }, defaults: {} }
            }
          },
          styles: ['styles/index.scss']
        }),
        files: {
          'manifest.json': '',
          'src/index.jsx': '<Header name={formatName(props.title)} />',
          'src/utils/format.js': 'name => String(name || "")',
          'src/components/Header/index.jsx': '<div className="hdr">{props.name}</div>',
          'src/components/Header/index.scss': '@use "./variables";',
          'src/components/Header/_variables.scss': '$c: red;',
          'styles/index.scss': '.hdr { color: red; }',
          'src/data/items.json': '[]'
        }
      };
      pkg.files['manifest.json'] = JSON.stringify(pkg.manifest, null, 2);
      expect(validateLivePackage(pkg).ok).to.equal(true);
    });

    it('should reject specVersion, injection collisions, unknown remotes and cycles', () => {
      const base = () => ({ manifest: JSON.parse(JSON.stringify(manifest)), files: Object.assign({}, validFiles) });

      const badVersion = base();
      badVersion.manifest.specVersion = '0.9.0';
      expect(validateLivePackage(badVersion).errors.join('\n')).to.include('specVersion');

      const builtinCollision = base();
      builtinCollision.manifest.scope = { assets: 'components-core:FormInfo' };
      expect(validateLivePackage(builtinCollision).errors.join('\n')).to.include('内置名冲突');

      const unknownRemote = base();
      unknownRemote.manifest.scope = { Widget: 'unknown-remote:Widget' };
      expect(validateLivePackage(unknownRemote).errors.join('\n')).to.include('未声明的 remote');
      expect(validateLivePackage(unknownRemote, { hostRemotes: ['unknown-remote'] }).ok).to.equal(true);

      const cycle = base();
      cycle.manifest.components = {
        Loop: { entry: 'src/index.jsx', scope: {}, libs: [], dependencies: {}, components: {}, styles: [], styleDependencies: [] }
      };
      expect(validateLivePackage(cycle).errors.join('\n')).to.include('环');

      const badStyle = base();
      badStyle.manifest.styleDependencies = ['styles/_vars.css'];
      expect(validateLivePackage(badStyle).errors.join('\n')).to.include('styleDependencies');
    });
  });

  describe('提示词', () => {
    it('should describe .live package spec and writeFile contract', () => {
      const generate = buildGenerateSystemPrompt({ files: validFiles, manifest, libKeys: ['lodash'], messages: [] });
      expect(generate).to.include('1.0.0');
      expect(generate).to.include('manifest.json');
      expect(generate).to.include('writeFile');
      expect(generate).to.include('validatePackage');
      expect(generate).to.include('assets.url');
      expect(generate).to.not.include('suggestScope');

      const refine = buildRefineSystemPrompt({ files: validFiles, manifest, libKeys: [], messages: [] });
      expect(refine).to.include('.live 包');
      expect(refine).to.include('HTML 线框示意');
    });
  });

  describe('ai/start 与 ai/stream', () => {
    let fastify;
    let site;

    const setup = async getAIModel => {
      if (fastify) {
        await fastify.close();
      }
      fastify = await createFastify({
        ai: {
          getAIModel,
          catalogCacheDir: require('node:path').join(require('node:os').tmpdir(), `lcs-ai-pkg-${Date.now()}`)
        }
      });
      site = (
        await fastify.inject({
          method: 'POST',
          url: '/api/v1/live-components-site/site/create',
          payload: { name: 'AI Package Site' }
        })
      ).json();
    };

    beforeEach(() => setup(() => createMockModel([])));

    afterEach(async () => {
      await fastify.close();
    });

    it('should reject legacy fields and missing files', async () => {
      const legacy = await fastify.inject({
        method: 'POST',
        url: `${site.host}/ai/start`,
        payload: { mode: 'generate', messages: [], content: '<div />', scope: {}, props: {} }
      });
      expect(legacy.statusCode).to.equal(400);
      expect(legacy.json().message).to.include('不再支持旧版字段');

      const missing = await fastify.inject({
        method: 'POST',
        url: `${site.host}/ai/start`,
        payload: { mode: 'generate', messages: [], libs: [], remotes: [] }
      });
      expect(missing.statusCode).to.equal(400);
      expect(missing.json().message).to.include('缺少 .live 包文件树');
    });

    it('should stream structured files and validated package via mock model', async () => {
      const nextManifest = Object.assign({}, manifest, {
        description: '由 AI 生成',
        props: {
          schema: { type: 'object', properties: { title: { type: 'string', default: '欢迎' } } },
          defaults: { title: '欢迎' }
        }
      });
      const nextEntry = '<Antd.Card title={props.title}>{assets.text("src/data/label.txt")}</Antd.Card>\n';
      const model = createMockModel([
        [toolCallPart('writeFile', { path: 'manifest.json', content: JSON.stringify(nextManifest, null, 2) }), finishPart],
        [toolCallPart('writeFile', { path: 'src/index.jsx', content: nextEntry }), finishPart],
        [toolCallPart('validatePackage', {}), finishPart],
        [{ type: 'text-delta', delta: '已生成 .live 包' }, finishPart]
      ]);
      await setup(() => model);

      const start = await fastify.inject({
        method: 'POST',
        url: `${site.host}/ai/start`,
        payload: {
          mode: 'generate',
          messages: [{ role: 'user', content: '生成用户卡片' }],
          files: validFiles,
          libs: ['lodash'],
          remotes: []
        }
      });
      expect(start.statusCode).to.equal(200);
      const token = start.json().streamToken;

      const stream = await fastify.inject({
        method: 'GET',
        url: `${site.host}/ai/stream?token=${token}`
      });
      expect(stream.statusCode).to.equal(200);
      const events = parseSse(stream.payload);
      const fileEvents = events.filter(e => e.file);
      expect(fileEvents.map(e => e.file)).to.deep.equal(['manifest.json', 'src/index.jsx']);
      expect(fileEvents[1].content).to.equal(nextEntry);

      const done = events[events.length - 1];
      expect(done.done).to.equal(true);
      expect(done.errors).to.equal(undefined);
      expect(done.changedFiles).to.deep.equal(['manifest.json', 'src/index.jsx']);
      expect(done.manifest.description).to.equal('由 AI 生成');
      expect(done.files['src/index.jsx']).to.equal(nextEntry);
      expect(done.files['src/data/label.txt']).to.equal('hello');
    });

    it('should report validation errors in done event when generated package violates spec', async () => {
      const badManifest = Object.assign({}, manifest, { scope: { assets: 'components-core:FormInfo' } });
      const model = createMockModel([
        [toolCallPart('writeFile', { path: 'manifest.json', content: JSON.stringify(badManifest, null, 2) }), finishPart],
        [{ type: 'text-delta', delta: 'done' }, finishPart]
      ]);
      await setup(() => model);

      const start = await fastify.inject({
        method: 'POST',
        url: `${site.host}/ai/start`,
        payload: {
          mode: 'generate',
          messages: [{ role: 'user', content: '改清单' }],
          files: validFiles
        }
      });
      const stream = await fastify.inject({
        method: 'GET',
        url: `${site.host}/ai/stream?token=${start.json().streamToken}`
      });
      const events = parseSse(stream.payload);
      const done = events[events.length - 1];
      expect(done.done).to.equal(true);
      expect(done.errors.join('\n')).to.include('内置名冲突');
    });

    it('should reject remote names/versions that escape the catalog cache dir', async () => {
      const start = await fastify.inject({
        method: 'POST',
        url: `${site.host}/ai/start`,
        payload: {
          mode: 'generate',
          messages: [{ role: 'user', content: 'hi' }],
          files: validFiles,
          remotes: [{ name: '../../../tmp/evil', version: 'v1' }]
        }
      });
      expect(start.statusCode).to.equal(400);
      expect(() => getCacheDir({}, '../../../tmp/evil', 'v1')).to.throw();
      const result = await ensureRemoteCatalog({ name: '../../../tmp/evil', version: 'v1' }, {});
      expect(result).to.equal(null);
    });

    it('should stop writing SSE after client disconnect', () => {
      const chunks = [];
      const raw = {
        destroyed: true,
        writableEnded: false,
        on() {},
        write(chunk) {
          chunks.push(chunk);
        }
      };
      const writer = createSseWriter({ raw });
      expect(writer.write({ done: true })).to.equal(false);
      expect(writer.write({ done: true })).to.equal(false);
      expect(chunks).to.deep.equal([]);
    });
  });
});
