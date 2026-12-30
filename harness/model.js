const MAX_LABEL_PART = 128;

function safeModelName(value) {
  if (typeof value !== 'string' || value.length < 1 || value.length > MAX_LABEL_PART) return false;
  if (!/^[\p{L}\p{N}][\p{L}\p{N}._:/+ -]*$/u.test(value)) return false;
  if (/^(?:https?|wss?|ftp):/i.test(value) || /\bwww\./i.test(value)) return false;
  if (/\b(?:bearer|api[_ -]?key|access[_ -]?token)\b/i.test(value)) return false;
  if (/(?:^|\b)(?:sk|pk|rk|ak)-[A-Za-z0-9_-]{12,}/i.test(value)) return false;
  if (/^[A-Fa-f0-9]{32,}$/.test(value)) return false;
  return true;
}

function selectionFrom(ctx) {
  try {
    const selection = ctx?.agentDefaultModel?.currentSelection?.();
    if (!selection || !safeModelName(selection.provider) || !safeModelName(selection.model)) return null;
    if (selection.reasoningEffort !== undefined &&
        (typeof selection.reasoningEffort !== 'string' || selection.reasoningEffort.length > MAX_LABEL_PART)) return null;
    return {
      provider: selection.provider,
      model: selection.model,
      ...(selection.reasoningEffort === undefined ? {} : { reasoningEffort: selection.reasoningEffort }),
    };
  } catch {
    return null;
  }
}

function sameSelection(left, right) {
  return !!left && !!right && left.provider === right.provider && left.model === right.model &&
    left.reasoningEffort === right.reasoningEffort;
}

function abortError() {
  return new DOMException('模型请求已取消。', 'AbortError');
}

/** Build a no-tools, single-attempt adapter over the currently configured Harness model. */
export function harnessModel(ctx) {
  const selection = selectionFrom(ctx);
  const stream = ctx?.llm?.stream;
  const usable = !!selection && typeof stream === 'function';
  const label = selection ? `${selection.provider} · ${selection.model}` : '模型不可用';

  if (!usable) return { label };

  return {
    label,
    async ask({ system, prompt } = {}, signal) {
      if (typeof prompt !== 'string' || !prompt.trim()) throw new TypeError('请输入要处理的文本。');
      if (system !== undefined && typeof system !== 'string') throw new TypeError('系统提示必须是文本。');
      if (signal?.aborted) throw abortError();

      let answer = '';
      let terminal;
      const request = {
        provider: selection.provider,
        model: selection.model,
        messages: [{ role: 'user', content: [{ type: 'text', text: prompt }] }],
        signal,
        ...(system === undefined ? {} : { system }),
        ...(selection.reasoningEffort === undefined ? {} : { reasoningEffort: selection.reasoningEffort }),
      };
      for await (const chunk of stream.call(ctx.llm, request)) {
        if (signal?.aborted) throw abortError();
        if (chunk?.type === 'text-delta' && typeof chunk.text === 'string') answer += chunk.text;
        if (chunk?.type === 'finish') {
          terminal = chunk;
          break;
        }
      }

      if (signal?.aborted || terminal?.reason?.kind === 'aborted') throw abortError();
      if (terminal?.reason?.kind !== 'stop') throw new Error('模型未能完整完成回答，请重试。');
      if (!sameSelection(selection, selectionFrom(ctx))) throw new Error('模型配置在请求期间发生变化，请重新提交。');
      return answer;
    },
  };
}
