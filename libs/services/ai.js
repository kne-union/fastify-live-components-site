const fp = require('fastify-plugin');
const { Forbidden, BadRequest, NotFound } = require('http-errors');
const { ensureRemotesCatalogs, isSafeCacheSegment } = require('../ai/catalog');
const { createStreamJob, takeStreamJob } = require('../ai/stream-store');
const { runAiStream, createSseWriter } = require('../ai/run');
const { parsePackageInput } = require('../ai/validate-package');
const { normalizeHooks } = require('../utils/cors');

module.exports = fp(async (fastify, options) => {
  const isAiEnabledForSite = site => {
    if (typeof options.ai?.getAIModel !== 'function') {
      return false;
    }
    const siteOptions = site?.options && typeof site.options === 'object' ? site.options : {};
    return siteOptions.aiEnabled !== false;
  };

  const getInfo = async authenticatePayload => {
    const site = authenticatePayload.site;
    const aiEnabled = isAiEnabledForSite(site);
    const signatureEnabled = typeof options.getSignatureAuthenticate === 'function' && !!options.getSignatureAuthenticate();
    const loginEnabled = !options.entryRequireSignature && normalizeHooks(options.getAuthenticate('entryAccess')).length > 0;
    return {
      name: site.name,
      status: site.status,
      defaultPermission: site.defaultPermission,
      aiEnabled,
      capabilities: {
        ai: aiEnabled,
        fileTree: true,
        fileWrite: site.defaultPermission === 'rw',
        contentShare: true,
        history: true,
        auth: {
          signature: signatureEnabled,
          login: loginEnabled,
          requireSignature: !!options.entryRequireSignature
        }
      }
    };
  };

  const start = async (authenticatePayload, body = {}) => {
    if (!isAiEnabledForSite(authenticatePayload.site)) {
      throw new Forbidden('站点未开启 AI 生成');
    }
    if (typeof options.ai?.getAIModel !== 'function') {
      throw new Forbidden('AI 未配置');
    }

    ['content', 'scope', 'props'].forEach(field => {
      if (Object.prototype.hasOwnProperty.call(body, field)) {
        throw new BadRequest(`不再支持旧版字段 ${field}；请传入 .live 包 files 或 pkg`);
      }
    });

    const parsed = parsePackageInput(body);
    if (parsed.error) {
      throw new BadRequest(parsed.error);
    }

    const mode = body.mode === 'generate' ? 'generate' : 'refine';
    const messages = Array.isArray(body.messages) ? body.messages : [];
    const remotes = Array.isArray(body.remotes) ? body.remotes : [];
    remotes.forEach((item, index) => {
      const name = item && typeof item === 'object' ? item.name : item;
      const version = item && typeof item === 'object' ? item.version : undefined;
      if (!isSafeCacheSegment(name) || (version != null && version !== '' && !isSafeCacheSegment(version))) {
        throw new BadRequest(`remotes[${index}] 的 name/version 非法`);
      }
    });
    const libs = Array.isArray(body.libs)
      ? body.libs
          .map(item => (item && typeof item === 'object' ? item.name : item))
          .filter(Boolean)
          .map(String)
      : [];
    const hostRemotes = remotes.map(item => (item && typeof item === 'object' ? item.remote || item.name : item)).filter(Boolean);
    const selection = body.selection && typeof body.selection === 'object' ? body.selection : null;

    if (mode === 'refine' && !messages.length) {
      throw new BadRequest('messages 不能为空');
    }

    // 不在 start 阻塞拉文档索引（易触发网关/代理 504）；在 stream 阶段再确保
    const streamToken = createStreamJob({
      mode,
      messages,
      remotes,
      libs,
      hostRemotes,
      selection,
      files: parsed.files,
      manifest: parsed.manifest,
      catalogs: null,
      catalogOptions: options,
      getAIModel: options.ai.getAIModel
    });

    return { streamToken };
  };

  const stream = async (authenticatePayload, { token }, reply) => {
    if (!isAiEnabledForSite(authenticatePayload.site)) {
      throw new Forbidden('站点未开启 AI 生成');
    }
    if (!token) {
      throw new BadRequest('token 不能为空');
    }
    const job = takeStreamJob(token);
    if (!job) {
      throw new NotFound('stream token 无效或已过期');
    }

    reply.hijack();
    reply.raw.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'Access-Control-Allow-Origin': '*'
    });

    const writer = createSseWriter(reply);
    try {
      if (!job.catalogs) {
        job.catalogs = await ensureRemotesCatalogs(job.remotes, job.catalogOptions || options);
      }
      await runAiStream(job, reply, writer);
    } catch (e) {
      writer.write({ text: e.message || 'AI 流式失败', done: true });
    }
    if (!reply.raw.destroyed && !reply.raw.writableEnded) {
      reply.raw.end();
    }
  };

  Object.assign(fastify[options.name].services, {
    ai: {
      getInfo,
      start,
      stream,
      isAiEnabledForSite
    }
  });
});
