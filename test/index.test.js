const { expect } = require('chai');
const { createFastify } = require('./helpers/app');

describe('@kne/fastify-live-components-site', function () {
  this.timeout(10000);

  let fastify;
  const prefix = '/api/v1/live-components-site';

  beforeEach(async () => {
    fastify = await createFastify();
  });

  afterEach(async () => {
    if (fastify) {
      await fastify.close();
    }
  });

  describe('插件注册测试', () => {
    it('should add namespace decorator with default options', async () => {
      expect(fastify.liveComponentsSite).to.exist;
      expect(fastify.liveComponentsSite.services.site).to.exist;
      expect(fastify.liveComponentsSite.services.node).to.exist;
      expect(fastify.liveComponentsSite.models.site).to.exist;
      expect(fastify.liveComponentsSite.models.node).to.exist;
    });
  });

  describe('站点管理', () => {
    it('should create site with shorten host', async () => {
      const res = await fastify.inject({
        method: 'POST',
        url: `${prefix}/site/create`,
        payload: { name: 'Demo Site' }
      });

      expect(res.statusCode).to.equal(200);
      const body = res.json();
      expect(body.name).to.equal('Demo Site');
      expect(body.status).to.equal('open');
      expect(body.shorten).to.be.a('string').and.have.length.greaterThan(0);
      expect(body.host).to.equal(`${prefix}/${body.shorten}`);
    });

    it('should list filter by status and toggle site', async () => {
      const created = (
        await fastify.inject({
          method: 'POST',
          url: `${prefix}/site/create`,
          payload: { name: 'Toggle Site' }
        })
      ).json();

      let list = (
        await fastify.inject({
          method: 'GET',
          url: `${prefix}/site/list?filter[status]=open`
        })
      ).json();
      expect(list.totalCount).to.equal(1);

      const saveRes = await fastify.inject({
        method: 'POST',
        url: `${prefix}/site/save`,
        payload: { id: created.id, status: 'closed' }
      });
      expect(saveRes.statusCode).to.equal(200);
      expect(saveRes.json()).to.deep.equal({});

      list = (
        await fastify.inject({
          method: 'GET',
          url: `${prefix}/site/list?filter[status]=closed`
        })
      ).json();
      expect(list.totalCount).to.equal(1);
      expect(list.pageData[0].shorten).to.equal(created.shorten);
      expect(list.pageData[0].host).to.equal(created.host);
    });

    it('should remove site', async () => {
      const created = (
        await fastify.inject({
          method: 'POST',
          url: `${prefix}/site/create`,
          payload: { name: 'Remove Site' }
        })
      ).json();

      const removeRes = await fastify.inject({
        method: 'POST',
        url: `${prefix}/site/remove`,
        payload: { id: created.id }
      });
      expect(removeRes.statusCode).to.equal(200);

      const detailRes = await fastify.inject({
        method: 'GET',
        url: `${prefix}/site/detail?id=${created.id}`
      });
      expect(detailRes.statusCode).to.equal(404);
    });
  });

  describe('公开文件 API', () => {
    let site;

    beforeEach(async () => {
      site = (
        await fastify.inject({
          method: 'POST',
          url: `${prefix}/site/create`,
          payload: { name: 'File Site' }
        })
      ).json();
    });

    it('should reject invalid shorten', async () => {
      const res = await fastify.inject({
        method: 'GET',
        url: `${prefix}/INVALID/getFolderTree`
      });
      expect(res.statusCode).to.equal(401);
    });

    it('should reject closed site with 403', async () => {
      await fastify.inject({
        method: 'POST',
        url: `${prefix}/site/save`,
        payload: { id: site.id, status: 'closed' }
      });

      const res = await fastify.inject({
        method: 'GET',
        url: `${site.host}/getFolderTree`
      });
      expect(res.statusCode).to.equal(403);
    });

    it('should support folder tree file operations', async () => {
      let res = await fastify.inject({
        method: 'GET',
        url: `${site.host}/getFolderTree`
      });
      expect(res.statusCode).to.equal(200);
      expect(res.json()).to.deep.equal([]);

      const folder = (
        await fastify.inject({
          method: 'POST',
          url: `${site.host}/createFolder`,
          payload: { name: 'docs' }
        })
      ).json();
      expect(folder.type).to.equal('directory');
      expect(folder.children).to.deep.equal([]);

      const file = (
        await fastify.inject({
          method: 'POST',
          url: `${site.host}/create`,
          payload: { parentId: folder.id, name: 'a.js', content: 'hello' }
        })
      ).json();
      expect(file.type).to.equal('file');

      const dup = await fastify.inject({
        method: 'POST',
        url: `${site.host}/create`,
        payload: { parentId: folder.id, name: 'a.js', content: 'x' }
      });
      expect(dup.statusCode).to.equal(400);

      const got = (
        await fastify.inject({
          method: 'GET',
          url: `${site.host}/get?id=${file.id}`
        })
      ).json();
      expect(got.content).to.equal('hello');

      const share = (
        await fastify.inject({
          method: 'POST',
          url: `${site.host}/content-share/create`,
          payload: { id: file.id, expiresIn: 3600 }
        })
      ).json();
      expect(share.shorten).to.be.a('string');
      expect(share.url).to.equal(`${prefix}/content/${share.shorten}`);
      expect(share.expires).to.be.ok;

      const rawContent = await fastify.inject({
        method: 'GET',
        url: share.url
      });
      expect(rawContent.statusCode).to.equal(200);
      expect(rawContent.headers['content-type']).to.include('text/plain');
      expect(rawContent.body).to.equal('hello');
      expect(share.url).to.not.include(site.shorten);

      const listed = (
        await fastify.inject({
          method: 'GET',
          url: `${site.host}/content-share/list?id=${file.id}`
        })
      ).json();
      expect(listed).to.have.length(1);
      expect(listed[0].shorten).to.equal(share.shorten);

      await fastify.inject({
        method: 'POST',
        url: `${site.host}/save`,
        payload: { id: file.id, content: 'world' }
      });

      const rawAfterSave = await fastify.inject({
        method: 'GET',
        url: share.url
      });
      expect(rawAfterSave.body).to.equal('world');

      await fastify.inject({
        method: 'POST',
        url: `${site.host}/content-share/remove`,
        payload: { shorten: share.shorten }
      });
      const afterRemove = await fastify.inject({
        method: 'GET',
        url: share.url
      });
      expect(afterRemove.statusCode).to.equal(401);

      const renamed = (
        await fastify.inject({
          method: 'POST',
          url: `${site.host}/rename`,
          payload: { id: file.id, name: 'b.js' }
        })
      ).json();
      expect(renamed.name).to.equal('b.js');

      const otherFolder = (
        await fastify.inject({
          method: 'POST',
          url: `${site.host}/createFolder`,
          payload: { name: 'assets' }
        })
      ).json();

      const moved = (
        await fastify.inject({
          method: 'POST',
          url: `${site.host}/move`,
          payload: { id: file.id, parentId: otherFolder.id }
        })
      ).json();
      expect(moved.parentId).to.equal(String(otherFolder.id));

      const invalidMove = await fastify.inject({
        method: 'POST',
        url: `${site.host}/move`,
        payload: { id: otherFolder.id, parentId: otherFolder.id }
      });
      expect(invalidMove.statusCode).to.equal(400);

      const tree = (
        await fastify.inject({
          method: 'GET',
          url: `${site.host}/getFolderTree`
        })
      ).json();
      expect(tree).to.have.length(2);
      const docs = tree.find(item => item.name === 'docs');
      const assets = tree.find(item => item.name === 'assets');
      expect(docs.children).to.deep.equal([]);
      expect(assets.children).to.have.length(1);
      expect(assets.children[0].name).to.equal('b.js');

      const removeFolder = await fastify.inject({
        method: 'POST',
        url: `${site.host}/remove`,
        payload: { ids: [otherFolder.id] }
      });
      expect(removeFolder.statusCode).to.equal(400);

      await fastify.inject({
        method: 'POST',
        url: `${site.host}/remove`,
        payload: { ids: [file.id] }
      });

      await fastify.inject({
        method: 'POST',
        url: `${site.host}/remove`,
        payload: { ids: [folder.id] }
      });

      await fastify.inject({
        method: 'POST',
        url: `${site.host}/remove`,
        payload: { ids: [otherFolder.id] }
      });

      res = await fastify.inject({
        method: 'GET',
        url: `${site.host}/getFolderTree`
      });
      expect(res.json()).to.deep.equal([]);
    });

    it('should reopen closed site and keep same host', async () => {
      await fastify.inject({
        method: 'POST',
        url: `${prefix}/site/save`,
        payload: { id: site.id, status: 'closed' }
      });

      await fastify.inject({
        method: 'POST',
        url: `${prefix}/site/save`,
        payload: { id: site.id, status: 'open' }
      });

      const res = await fastify.inject({
        method: 'GET',
        url: `${site.host}/getFolderTree`
      });
      expect(res.statusCode).to.equal(200);
    });

    it('should allow any-origin CORS on public entry and content, not on site admin', async () => {
      const origin = 'https://evil.example.com';
      const tree = await fastify.inject({
        method: 'GET',
        url: `${site.host}/getFolderTree`,
        headers: { origin }
      });
      expect(tree.statusCode).to.equal(200);
      expect(tree.headers['access-control-allow-origin']).to.equal('*');

      const preflightEntry = await fastify.inject({
        method: 'OPTIONS',
        url: `${site.host}/save`,
        headers: {
          origin,
          'access-control-request-method': 'POST',
          'access-control-request-headers': 'content-type'
        }
      });
      expect(preflightEntry.statusCode).to.equal(204);
      expect(preflightEntry.headers['access-control-allow-origin']).to.equal('*');
      expect(preflightEntry.headers['access-control-allow-methods']).to.include('POST');

      const created = (
        await fastify.inject({
          method: 'POST',
          url: `${site.host}/create`,
          payload: { parentId: null, name: 'cors.js', content: 'cors' }
        })
      ).json();
      const share = (
        await fastify.inject({
          method: 'POST',
          url: `${site.host}/content-share/create`,
          payload: { id: created.id }
        })
      ).json();

      const content = await fastify.inject({
        method: 'GET',
        url: share.url,
        headers: { origin }
      });
      expect(content.statusCode).to.equal(200);
      expect(content.headers['access-control-allow-origin']).to.equal('*');

      const preflightContent = await fastify.inject({
        method: 'OPTIONS',
        url: share.url,
        headers: {
          origin,
          'access-control-request-method': 'GET'
        }
      });
      expect(preflightContent.statusCode).to.equal(204);
      expect(preflightContent.headers['access-control-allow-origin']).to.equal('*');

      const adminList = await fastify.inject({
        method: 'GET',
        url: `${prefix}/site/list`,
        headers: { origin }
      });
      expect(adminList.headers['access-control-allow-origin']).to.not.equal('*');
    });
  });

  describe('AI API', () => {
    let site;

    beforeEach(async () => {
      site = (
        await fastify.inject({
          method: 'POST',
          url: `${prefix}/site/create`,
          payload: { name: 'AI Site' }
        })
      ).json();
    });

    it('should report aiEnabled false without getAIModel', async () => {
      const res = await fastify.inject({
        method: 'GET',
        url: `${site.host}/info`
      });
      expect(res.statusCode).to.equal(200);
      expect(res.json().aiEnabled).to.equal(false);

      const start = await fastify.inject({
        method: 'POST',
        url: `${site.host}/ai/start`,
        payload: { mode: 'refine', messages: [{ role: 'user', content: 'hi' }], libs: [], remotes: [] }
      });
      expect(start.statusCode).to.equal(403);
    });

    it('should report aiEnabled true with getAIModel and create streamToken', async () => {
      await fastify.close();
      fastify = await createFastify({
        ai: {
          getAIModel: () => ({
            specificationVersion: 'v2',
            provider: 'mock',
            modelId: 'mock'
          }),
          catalogCacheDir: require('node:path').join(require('node:os').tmpdir(), `lcs-ai-catalog-${Date.now()}`)
        }
      });

      site = (
        await fastify.inject({
          method: 'POST',
          url: `${prefix}/site/create`,
          payload: { name: 'AI Enabled Site' }
        })
      ).json();

      const info = await fastify.inject({
        method: 'GET',
        url: `${site.host}/info`
      });
      expect(info.statusCode).to.equal(200);
      expect(info.json().aiEnabled).to.equal(true);

      const start = await fastify.inject({
        method: 'POST',
        url: `${site.host}/ai/start`,
        payload: {
          mode: 'refine',
          messages: [{ role: 'user', content: '加一个按钮' }],
          libs: ['lodash'],
          remotes: [],
          files: {
            'manifest.json': JSON.stringify({
              specVersion: '1.0.0',
              name: 'Demo',
              version: '1.0.0',
              entry: 'src/index.jsx',
              scope: {},
              libs: [],
              dependencies: {},
              components: {},
              styles: [],
              styleDependencies: [],
              props: { schema: { type: 'object', properties: {} }, defaults: {} }
            }),
            'src/index.jsx': '<Antd.Button>按钮</Antd.Button>\n'
          }
        }
      });
      expect(start.statusCode).to.equal(200);
      expect(start.json().streamToken).to.be.a('string').and.have.length.greaterThan(0);

      const badStream = await fastify.inject({
        method: 'GET',
        url: `${site.host}/ai/stream?token=invalid`
      });
      expect(badStream.statusCode).to.equal(404);
    });

    it('should allow site options.aiEnabled false to disable AI', async () => {
      await fastify.close();
      fastify = await createFastify({
        ai: {
          getAIModel: () => ({ specificationVersion: 'v2', provider: 'mock', modelId: 'mock' })
        }
      });

      site = (
        await fastify.inject({
          method: 'POST',
          url: `${prefix}/site/create`,
          payload: { name: 'AI Off Site', options: { aiEnabled: false } }
        })
      ).json();

      const info = await fastify.inject({
        method: 'GET',
        url: `${site.host}/info`
      });
      expect(info.json().aiEnabled).to.equal(false);
    });
  });

  describe('编辑历史', () => {
    let site;
    let file;

    beforeEach(async () => {
      site = (
        await fastify.inject({
          method: 'POST',
          url: `${prefix}/site/create`,
          payload: { name: 'History Site' }
        })
      ).json();
      file = (
        await fastify.inject({
          method: 'POST',
          url: `${site.host}/create`,
          payload: { name: 'card.jsx', content: 'v1' }
        })
      ).json();
    });

    it('should append, list, get, remove and clear file history', async () => {
      const first = (
        await fastify.inject({
          method: 'POST',
          url: `${site.host}/history/append`,
          payload: { id: file.id, action: 'edit', label: '初始', content: 'v1' }
        })
      ).json();
      expect(first.id).to.be.a('string');
      expect(first.content).to.equal(undefined);
      expect(first.createdAt).to.be.a('number');

      const second = (
        await fastify.inject({
          method: 'POST',
          url: `${site.host}/history/append`,
          payload: { id: file.id, afterId: first.id, label: '修改', path: 'src/index.jsx', content: 'v2' }
        })
      ).json();

      const listed = (
        await fastify.inject({
          method: 'GET',
          url: `${site.host}/history/list?id=${file.id}`
        })
      ).json();
      expect(listed.entries.map(item => item.id)).to.deep.equal([first.id, second.id]);
      expect(listed.entries[1].path).to.equal('src/index.jsx');
      expect(listed.entries[1].content).to.equal(undefined);

      const detail = (
        await fastify.inject({
          method: 'GET',
          url: `${site.host}/history/get?id=${file.id}&historyId=${second.id}`
        })
      ).json();
      expect(detail.content).to.equal('v2');

      const missing = await fastify.inject({
        method: 'GET',
        url: `${site.host}/history/get?id=${file.id}&historyId=missing`
      });
      expect(missing.statusCode).to.equal(200);
      expect(missing.json()).to.equal(null);

      const branched = (
        await fastify.inject({
          method: 'POST',
          url: `${site.host}/history/append`,
          payload: { id: file.id, afterId: first.id, label: '分支', content: 'v3' }
        })
      ).json();
      const afterBranch = (
        await fastify.inject({
          method: 'GET',
          url: `${site.host}/history/list?id=${file.id}`
        })
      ).json();
      expect(afterBranch.entries.map(item => item.id)).to.deep.equal([first.id, branched.id]);

      await fastify.inject({
        method: 'POST',
        url: `${site.host}/history/remove`,
        payload: { id: file.id, historyId: branched.id }
      });
      const afterRemove = (
        await fastify.inject({
          method: 'GET',
          url: `${site.host}/history/list?id=${file.id}`
        })
      ).json();
      expect(afterRemove.entries.map(item => item.id)).to.deep.equal([first.id]);

      await fastify.inject({
        method: 'POST',
        url: `${site.host}/history/clear`,
        payload: { id: file.id }
      });
      const afterClear = (
        await fastify.inject({
          method: 'GET',
          url: `${site.host}/history/list?id=${file.id}`
        })
      ).json();
      expect(afterClear.entries).to.deep.equal([]);
    });

    it('should reject unknown afterId without clearing history', async () => {
      const first = (
        await fastify.inject({
          method: 'POST',
          url: `${site.host}/history/append`,
          payload: { id: file.id, content: 'v1' }
        })
      ).json();
      const res = await fastify.inject({
        method: 'POST',
        url: `${site.host}/history/append`,
        payload: { id: file.id, afterId: 'nonexistent', content: 'v2' }
      });
      expect(res.statusCode).to.equal(400);
      const listed = (
        await fastify.inject({ method: 'GET', url: `${site.host}/history/list?id=${file.id}` })
      ).json();
      expect(listed.entries.map(item => item.id)).to.deep.equal([first.id]);
    });

    it('should enforce maxBytes using UTF-8 byte length', async () => {
      const longText = '中文内容'.repeat(60);
      for (let i = 0; i < 2; i += 1) {
        await fastify.inject({
          method: 'POST',
          url: `${site.host}/history/append`,
          payload: { id: file.id, content: longText, maxBytes: 1000 }
        });
      }
      const rows = await fastify.liveComponentsSite.models.history.findAll({ where: { nodeId: String(file.id) } });
      const bytes = Buffer.byteLength(
        JSON.stringify(
          rows.map(row => ({
            id: String(row.id),
            createdAt: row.createdAt ? new Date(row.createdAt).getTime() : Date.now(),
            action: row.action || 'edit',
            label: row.label || '',
            path: row.path || '',
            content: row.content || ''
          }))
        ),
        'utf8'
      );
      expect(rows.length).to.equal(1);
      expect(bytes).to.be.at.most(1000);
    });

    it('should drop history when the file is removed', async () => {
      await fastify.inject({
        method: 'POST',
        url: `${site.host}/history/append`,
        payload: { id: file.id, content: 'v1' }
      });
      await fastify.inject({
        method: 'POST',
        url: `${site.host}/remove`,
        payload: { ids: [file.id] }
      });
      const count = await fastify.liveComponentsSite.models.history.count();
      expect(count).to.equal(0);
    });
  });

  describe('接口文档', () => {
    it('所有路由都有 tags、summary，参数都有用途说明，并声明 200 响应', async () => {
      await fastify.close();
      const routes = [];
      fastify = await createFastify({}, instance => {
        instance.addHook('onRoute', route => {
          if (route.method !== 'HEAD' && !(route.schema && route.schema.hide)) {
            routes.push(route);
          }
        });
      });

      const missing = [];
      const checkProps = (where, schema) => {
        if (!schema) return;
        [].concat(schema.oneOf || [], schema.anyOf || [], schema).forEach(item => {
          Object.entries(item.properties || {}).forEach(([key, prop]) => {
            if (!prop.description) missing.push(`${where}.${key}`);
            if (prop.type === 'object') checkProps(`${where}.${key}`, prop);
          });
        });
      };
      routes.forEach(route => {
        const { schema = {} } = route;
        const name = `${route.method} ${route.url}`;
        if (!(schema.tags && schema.tags.length)) missing.push(`${name} tags`);
        if (!schema.summary) missing.push(`${name} summary`);
        if (!(schema.response && schema.response[200] && schema.response[200].description)) missing.push(`${name} response`);
        checkProps(`${name} body`, schema.body);
        checkProps(`${name} query`, schema.querystring || schema.query);
        checkProps(`${name} params`, schema.params);
      });
      expect(routes.length).to.equal(25);
      expect(missing).to.deep.equal([]);
    });
  });
});
