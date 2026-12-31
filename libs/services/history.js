const fp = require('fastify-plugin');
const { NotFound, BadRequest, Forbidden } = require('http-errors');

const HISTORY_MAX_ENTRIES = 50;
const HISTORY_MAX_BYTES = 8 * 1024 * 1024;

module.exports = fp(async (fastify, options) => {
  const { models } = fastify[options.name];

  const toId = value => (value == null || value === '' ? null : String(value));

  const getSiteId = authenticatePayload => {
    const siteId = toId(authenticatePayload?.siteId);
    if (!siteId) {
      throw new BadRequest('siteId 不能为空');
    }
    return siteId;
  };

  const findFile = async (siteId, id) => {
    const node = await models.node.findOne({
      where: { id: toId(id), siteId }
    });
    if (!node) {
      throw new NotFound('节点不存在');
    }
    if (node.type !== 'file') {
      throw new BadRequest('Not a file');
    }
    return node;
  };

  const assertWritable = node => {
    if (node.permission !== 'rw') {
      throw new Forbidden('Read-only permission');
    }
  };

  const summaryOf = row => ({
    id: String(row.id),
    createdAt: row.createdAt ? new Date(row.createdAt).getTime() : Date.now(),
    action: row.action || 'edit',
    label: row.label || '',
    path: row.path || ''
  });

  const detailOf = row => Object.assign(summaryOf(row), { content: row.content || '' });

  const rowsBytes = rows => Buffer.byteLength(JSON.stringify(rows.map(detailOf)), 'utf8');

  const listRows = (siteId, nodeId) =>
    models.history.findAll({
      where: { siteId, nodeId },
      order: [
        ['createdAt', 'ASC'],
        ['id', 'ASC']
      ]
    });

  const clampLimit = (value, fallback, ceiling) => {
    const parsed = Number(value);
    if (!Number.isFinite(parsed) || parsed <= 0) {
      return fallback;
    }
    return Math.min(Math.floor(parsed), ceiling);
  };

  const trimRows = async rows => {
    let next = rows.slice();
    const drop = async count => {
      const removed = next.splice(0, count);
      for (const row of removed) {
        await row.destroy();
      }
    };
    if (next.length > HISTORY_MAX_ENTRIES) {
      await drop(next.length - HISTORY_MAX_ENTRIES);
    }
    while (next.length > 1 && rowsBytes(next) > HISTORY_MAX_BYTES) {
      await drop(1);
    }
    return next;
  };

  const list = async (authenticatePayload, { id }) => {
    const siteId = getSiteId(authenticatePayload);
    const node = await findFile(siteId, id);
    const rows = await listRows(siteId, String(node.id));
    return { entries: rows.map(summaryOf) };
  };

  const get = async (authenticatePayload, { id, historyId }) => {
    const siteId = getSiteId(authenticatePayload);
    const node = await findFile(siteId, id);
    if (!toId(historyId)) {
      throw new BadRequest('historyId 不能为空');
    }
    const row = await models.history.findOne({
      where: { id: toId(historyId), siteId, nodeId: String(node.id) }
    });
    return row ? detailOf(row) : null;
  };

  const append = async (authenticatePayload, body = {}) => {
    const siteId = getSiteId(authenticatePayload);
    const node = await findFile(siteId, body.id);
    assertWritable(node);
    const nodeId = String(node.id);
    let rows = await listRows(siteId, nodeId);
    const afterId = toId(body.afterId);
    if (afterId) {
      const afterIndex = rows.findIndex(row => String(row.id) === afterId);
      if (afterIndex < 0) {
        throw new BadRequest('afterId 对应的历史记录不存在');
      }
      const kept = rows.slice(0, afterIndex + 1);
      const dropped = rows.slice(kept.length);
      for (const row of dropped) {
        await row.destroy();
      }
      rows = kept;
    }

    const created = await models.history.create({
      siteId,
      nodeId,
      action: body.action || 'edit',
      label: body.label || '',
      path: body.path || '',
      content: body.content == null ? '' : String(body.content)
    });
    rows = rows.concat(created);

    const maxEntries = clampLimit(body.maxEntries, HISTORY_MAX_ENTRIES, HISTORY_MAX_ENTRIES);
    const maxBytes = clampLimit(body.maxBytes, HISTORY_MAX_BYTES, HISTORY_MAX_BYTES);
    if (rows.length > maxEntries) {
      const removed = rows.splice(0, rows.length - maxEntries);
      for (const row of removed) {
        await row.destroy();
      }
    }
    while (rows.length > 1 && rowsBytes(rows) > maxBytes) {
      const [oldest] = rows.splice(0, 1);
      await oldest.destroy();
    }
    await trimRows(rows);
    return summaryOf(created);
  };

  const remove = async (authenticatePayload, { id, historyId }) => {
    const siteId = getSiteId(authenticatePayload);
    const node = await findFile(siteId, id);
    assertWritable(node);
    if (!toId(historyId)) {
      throw new BadRequest('historyId 不能为空');
    }
    const row = await models.history.findOne({
      where: { id: toId(historyId), siteId, nodeId: String(node.id) }
    });
    if (row) {
      await row.destroy();
    }
    return {};
  };

  const clear = async (authenticatePayload, { id }) => {
    const siteId = getSiteId(authenticatePayload);
    const node = await findFile(siteId, id);
    assertWritable(node);
    await models.history.destroy({
      where: { siteId, nodeId: String(node.id) }
    });
    return {};
  };

  Object.assign(fastify[options.name].services, {
    history: {
      list,
      get,
      append,
      remove,
      clear
    }
  });
});
