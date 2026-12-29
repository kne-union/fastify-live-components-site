const { expect } = require('chai');
const { createFastify } = require('./helpers/app');

const SIGNATURE_HEADERS = {
  'x-openapi-appid': '1',
  'x-openapi-timestamp': '1700000000',
  'x-openapi-expire': '1700000180',
  'x-openapi-signature': 'valid-signature'
};

describe('入口访问鉴权（登录拦截 / open-api 签名）', function () {
  this.timeout(10000);

  let fastify;
  let site;

  const loginAuthenticate = async request => {
    if (request.headers['x-login'] !== 'ok') {
      throw fastify.httpErrors.unauthorized('login required');
    }
  };

  const signatureAuthenticate = async request => {
    if (request.headers['x-openapi-signature'] !== 'valid-signature') {
      throw fastify.httpErrors.unauthorized('invalid signature');
    }
    request.openApiPayload = { id: '1' };
  };

  const createWithAuth = async (pluginOptions = {}) => {
    if (fastify) {
      await fastify.close();
    }
    fastify = await createFastify({
      getAuthenticate: type => {
        if (type === 'entry') {
          return [async request => fastify.liveComponentsSite.services.site.authenticateEntry(request)];
        }
        if (type === 'entryAccess') {
          return [loginAuthenticate];
        }
        return [];
      },
      getSignatureAuthenticate: () => signatureAuthenticate,
      ...pluginOptions
    });
    site = (
      await fastify.inject({
        method: 'POST',
        url: '/api/v1/live-components-site/site/create',
        payload: { name: 'Auth Site' }
      })
    ).json();
  };

  afterEach(async () => {
    if (fastify) {
      await fastify.close();
      fastify = null;
    }
  });

  it('未携带签名头时走登录拦截，登录通过即放行、失败返回 401', async () => {
    await createWithAuth();
    const ok = await fastify.inject({ method: 'GET', url: `${site.host}/info`, headers: { 'x-login': 'ok' } });
    expect(ok.statusCode).to.equal(200);
    expect(ok.json().capabilities.auth).to.deep.equal({ signature: true, login: true, requireSignature: false });

    const fail = await fastify.inject({ method: 'GET', url: `${site.host}/info` });
    expect(fail.statusCode).to.equal(401);
  });

  it('携带签名头时走签名认证，登录失败也能通过', async () => {
    await createWithAuth();
    const res = await fastify.inject({ method: 'GET', url: `${site.host}/info`, headers: SIGNATURE_HEADERS });
    expect(res.statusCode).to.equal(200);
  });

  it('签名头存在但签名无效时直接 401，不回退登录拦截', async () => {
    await createWithAuth();
    const res = await fastify.inject({
      method: 'GET',
      url: `${site.host}/info`,
      headers: Object.assign({}, SIGNATURE_HEADERS, { 'x-openapi-signature': 'bad', 'x-login': 'ok' })
    });
    expect(res.statusCode).to.equal(401);
  });

  it('entryRequireSignature 为 true 时只允许签名认证', async () => {
    await createWithAuth({ entryRequireSignature: true });
    const loginOnly = await fastify.inject({ method: 'GET', url: `${site.host}/info`, headers: { 'x-login': 'ok' } });
    expect(loginOnly.statusCode).to.equal(401);

    const signature = await fastify.inject({ method: 'GET', url: `${site.host}/info`, headers: SIGNATURE_HEADERS });
    expect(signature.statusCode).to.equal(200);
    expect(signature.json().capabilities.auth).to.deep.equal({ signature: true, login: false, requireSignature: true });
  });

  it('默认不配置登录拦截与签名时保持 shorten 免登录，/info 返回 capabilities', async () => {
    await createWithAuth({
      getAuthenticate: type =>
        type === 'entry'
          ? [async request => fastify.liveComponentsSite.services.site.authenticateEntry(request)]
          : [],
      getSignatureAuthenticate: () => null
    });
    const res = await fastify.inject({ method: 'GET', url: `${site.host}/info` });
    expect(res.statusCode).to.equal(200);
    expect(res.json().capabilities).to.include({ ai: false, fileTree: true, fileWrite: true, contentShare: true, history: true });
    expect(res.json().capabilities.auth).to.deep.equal({ signature: false, login: false, requireSignature: false });
  });
});
