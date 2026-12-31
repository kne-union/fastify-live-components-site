const { streamText, tool, stepCountIs } = require('ai');
const { z } = require('zod');
const { buildRefineSystemPrompt, buildGenerateSystemPrompt } = require('./prompts');
const { getExampleCode } = require('./catalog');
const { isValidPackagePath, validateLivePackage, MANIFEST_PATH } = require('./validate-package');

const MAX_FILES = 200;
const MAX_FILE_BYTES = 2 * 1024 * 1024;
const MAX_TOTAL_BYTES = 10 * 1024 * 1024;
const MAX_SNAPSHOT_BYTES = 120 * 1024;

const createSseWriter = reply => {
  let closed = false;
  const raw = reply?.raw;
  const markClosed = () => {
    closed = true;
  };
  if (raw && typeof raw.on === 'function') {
    raw.on('close', markClosed);
    raw.on('error', markClosed);
  }
  const write = data => {
    if (closed || !raw || raw.destroyed || raw.writableEnded) {
      closed = true;
      return false;
    }
    try {
      raw.write(`data: ${JSON.stringify(data)}\n\n`);
      return true;
    } catch {
      closed = true;
      return false;
    }
  };
  return { write, isClosed: () => closed };
};

const byteLength = text => Buffer.byteLength(String(text || ''), 'utf8');

const serializePackageSnapshot = files => {
  const paths = Object.keys(files || {}).sort();
  const parts = [];
  let size = 0;
  for (const path of paths) {
    const block = `### ${path}\n${files[path]}`;
    if (size + byteLength(block) > MAX_SNAPSHOT_BYTES) {
      parts.push('（其余文件因上下文长度限制省略，未列出的文件保持不变）');
      break;
    }
    parts.push(block);
    size += byteLength(block);
  }
  return parts.join('\n\n');
};

const buildUserMessages = job => {
  const messages = Array.isArray(job.messages) ? job.messages.filter(m => m && (m.role === 'user' || m.role === 'assistant') && m.content).map(m => ({ role: m.role, content: String(m.content) })) : [];

  if (job.mode === 'generate') {
    const parts = [];
    const snapshot = serializePackageSnapshot(job.files);
    if (snapshot) {
      parts.push(`[当前 .live 包文件内容]\n${snapshot}`);
    }
    if (job.selection?.code) {
      parts.push(`[选中片段${job.selection.path ? ` ${job.selection.path}` : ''}]\n${job.selection.code}`);
    }
    if (parts.length) {
      messages.push({ role: 'user', content: parts.join('\n\n') });
    }
  } else if (job.selection?.code) {
    messages.push({
      role: 'user',
      content: `[当前选中片段参考${job.selection.path ? ` ${job.selection.path}` : ''}]\n${job.selection.code}`
    });
  }

  if (!messages.length) {
    messages.push({ role: 'user', content: job.mode === 'generate' ? '请根据对话生成 .live 包。' : '请帮助完善需求。' });
  }

  return messages;
};

const parseManifestFromFiles = (files, fallback) => {
  const text = files?.[MANIFEST_PATH];
  if (typeof text !== 'string') {
    return fallback || {};
  }
  try {
    const parsed = JSON.parse(text);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : fallback || {};
  } catch {
    return fallback || {};
  }
};

const runAiStream = async (job, reply, writer = createSseWriter(reply)) => {
  const writeSse = writer.write;
  const model = await job.getAIModel();
  if (!model) {
    writeSse({ text: 'AI model 未配置', done: true });
    return;
  }

  const hostRemotes = Array.isArray(job.hostRemotes) ? job.hostRemotes : [];
  const ctx = {
    mode: job.mode,
    selection: job.selection || null,
    files: job.files || {},
    manifest: job.manifest || {},
    libKeys: job.libs || [],
    catalogs: job.catalogs || [],
    messages: job.messages || [],
    hostRemotes
  };

  const system = job.mode === 'generate' ? buildGenerateSystemPrompt(ctx) : buildRefineSystemPrompt(ctx);
  let streamedText = '';
  const workingFiles = Object.assign({}, job.files);
  const changedFiles = {};

  const exampleTool = tool({
    description: job.mode === 'generate' ? '按示例 id 读取远程组件文档中的完整示例代码' : '可选：查看某示例代码以便更准确描述需求（refine 阶段仍不要输出业务实现代码）',
    inputSchema: z.object({
      remote: z.string(),
      version: z.string().optional(),
      component: z.string(),
      exampleId: z.string()
    }),
    execute: async ({ remote, version, component, exampleId }) => {
      return getExampleCode(job.catalogs, { remote, version, component, exampleId });
    }
  });

  const writeFileTool = tool({
    description: '写入或覆盖 .live 包内一个文件（相对包根路径，UTF-8 文本）。所有生成源码必须通过本工具交付，包括 manifest.json。',
    inputSchema: z.object({
      path: z.string().describe('相对包根的路径，如 src/index.jsx、manifest.json'),
      content: z.string().describe('文件完整 UTF-8 内容')
    }),
    execute: async ({ path, content }) => {
      if (!isValidPackagePath(path)) {
        return { ok: false, errors: [`非法包内文件路径: ${path}`] };
      }
      if (byteLength(content) > MAX_FILE_BYTES) {
        return { ok: false, errors: [`文件超过大小限制: ${path}`] };
      }
      const existingBytes = Object.prototype.hasOwnProperty.call(workingFiles, path) ? byteLength(workingFiles[path]) : 0;
      const totalBytes = byteLength(content) - existingBytes + Object.keys(workingFiles).reduce((sum, key) => sum + byteLength(workingFiles[key]), 0);
      if (totalBytes > MAX_TOTAL_BYTES) {
        return { ok: false, errors: [`包总大小超过 ${MAX_TOTAL_BYTES} 字节限制`] };
      }
      if (path === MANIFEST_PATH) {
        try {
          const parsed = JSON.parse(content);
          if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
            return { ok: false, errors: ['manifest.json 必须为 JSON 对象'] };
          }
        } catch (e) {
          return { ok: false, errors: [`manifest.json 无法解析: ${e.message}`] };
        }
      }
      if (!Object.prototype.hasOwnProperty.call(workingFiles, path) && Object.keys(workingFiles).length >= MAX_FILES) {
        return { ok: false, errors: [`包内文件数超过 ${MAX_FILES} 限制`] };
      }
      workingFiles[path] = content;
      changedFiles[path] = content;
      if (!writeSse({ file: path, content, done: false })) {
        return { ok: false, errors: ['SSE 连接已关闭'] };
      }
      return { ok: true, path };
    }
  });

  const validatePackageTool = tool({
    description: '校验当前 .live 包是否符合规范 1.0.0（路径、清单、层隔离、scope、libs、样式、props、环）。写完文件后应调用并在有错误时修正。',
    inputSchema: z.object({}),
    execute: async () => {
      return validateLivePackage({ manifest: parseManifestFromFiles(workingFiles, job.manifest), files: workingFiles }, { hostRemotes });
    }
  });

  const tools =
    job.mode === 'generate'
      ? {
          getComponentExample: exampleTool,
          writeFile: writeFileTool,
          validatePackage: validatePackageTool
        }
      : {
          getComponentExample: exampleTool
        };

  const result = streamText({
    model,
    system,
    messages: buildUserMessages(job),
    tools,
    stopWhen: stepCountIs(job.mode === 'generate' ? 12 : 4)
  });

  for await (const part of result.fullStream) {
    if (writer.isClosed()) {
      return;
    }
    if (part.type === 'text-delta') {
      const text = part.text || part.delta || part.textDelta || '';
      if (text) {
        streamedText += text;
        writeSse({ text, done: false });
      }
    }
  }

  if (writer.isClosed()) {
    return;
  }

  let finalText = streamedText;
  try {
    const fromResult = await result.text;
    if (typeof fromResult === 'string' && fromResult) {
      if (!streamedText) {
        finalText = fromResult;
        writeSse({ text: fromResult, done: false });
      } else if (fromResult.length > streamedText.length && fromResult.startsWith(streamedText)) {
        const rest = fromResult.slice(streamedText.length);
        finalText = fromResult;
        if (rest) {
          writeSse({ text: rest, done: false });
        }
      } else if (!streamedText.trim() && fromResult.trim()) {
        finalText = fromResult;
        writeSse({ text: fromResult, done: false });
      }
    }
  } catch {
    // ignore text aggregation errors; streamedText may still be enough
  }

  const donePayload = { done: true };
  if (!streamedText.trim() && finalText.trim()) {
    donePayload.text = finalText;
  }

  if (job.mode === 'generate') {
    const manifest = parseManifestFromFiles(workingFiles, job.manifest);
    const validation = validateLivePackage({ manifest, files: workingFiles }, { hostRemotes });
    donePayload.files = workingFiles;
    donePayload.manifest = manifest;
    donePayload.changedFiles = Object.keys(changedFiles);
    if (!validation.ok) {
      donePayload.errors = validation.errors;
    }
  }

  writeSse(donePayload);
};

module.exports = {
  createSseWriter,
  runAiStream,
  buildUserMessages,
  serializePackageSnapshot
};
