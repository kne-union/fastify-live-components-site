const { Unauthorized } = require('http-errors');

const SIGNATURE_HEADERS = ['x-openapi-appid', 'x-openapi-timestamp', 'x-openapi-expire', 'x-openapi-signature'];

/** 请求是否携带 open-api 签名头 */
const hasSignatureHeaders = request => SIGNATURE_HEADERS.some(name => request.headers?.[name] != null);

/**
 * 站点入口访问鉴权：插件配置的登录拦截 或 open-api 签名认证，任一通过即可。
 * 站点短码（shorten）解析与站点开启状态校验仍由 getAuthenticate('entry') 独立完成。
 *
 * @param {object} params
 * @param {Function[]} params.candidates 登录拦截等可选鉴权钩子（全部通过视为该方式通过）
 * @param {Function|null} params.signatureAuthenticate open-api 签名鉴权钩子，通常为 fastify.signature.authenticate.openApi
 * @param {boolean} params.requireSignature 是否只允许签名认证（live-studio 场景）
 */
const createEntryAccessAuthenticate = ({ candidates = [], signatureAuthenticate = null, requireSignature = false } = {}) => {
  const hooks = (Array.isArray(candidates) ? candidates : [candidates]).filter(fn => typeof fn === 'function');
  const signatureFn = typeof signatureAuthenticate === 'function' ? signatureAuthenticate : null;

  return async request => {
    if (hasSignatureHeaders(request)) {
      if (!signatureFn) {
        throw new Unauthorized('Signature authenticate is not configured');
      }
      await signatureFn(request);
      return;
    }

    if (requireSignature) {
      throw new Unauthorized('Signature is required');
    }

    if (!hooks.length) {
      return;
    }

    const errors = [];
    for (const hook of hooks) {
      try {
        await hook(request);
        return;
      } catch (error) {
        errors.push(error);
      }
    }
    throw errors[0] || new Unauthorized('Authentication failed');
  };
};

module.exports = {
  SIGNATURE_HEADERS,
  hasSignatureHeaders,
  createEntryAccessAuthenticate
};
