import { parseSource } from './parse';
import type { ParseResult } from './types';

interface ParseRequestMessage {
  id: number;
  source: string;
}

interface ParseReplyMessage {
  id: number;
  result: ParseResult;
}

const ctx = self as unknown as {
  addEventListener: (type: 'message', listener: (ev: MessageEvent<ParseRequestMessage>) => void) => void;
  postMessage: (message: ParseReplyMessage) => void;
};

// JSON.parse 与全量校验都留在 Worker 里，主线程在解析期间仍可响应方向键与换稿
ctx.addEventListener('message', (ev) => {
  const { id, source } = ev.data;
  ctx.postMessage({ id, result: parseSource(source) });
});
