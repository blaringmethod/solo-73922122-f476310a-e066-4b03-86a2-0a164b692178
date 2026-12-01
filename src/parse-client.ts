import { parseSource } from './parse';
import type { ParseResult } from './types';

/** 解析器抽象：输入 JSON 原文，异步返回校验结果；实现不得抛异常（失败走 ok:false） */
export interface Parser {
  parse(source: string): Promise<ParseResult>;
  dispose?: () => void;
}

interface WorkerReply {
  id: number;
  result: ParseResult;
}

/**
 * 把同一份原文的并发请求合并成一次解析。
 * A、B 两栏同时等待同一段 JSON 时共享同一个 Promise，只解析、校验一次。
 * 仅在请求未结算期间去重；结算后同文再提交会重新解析（原文可能已不同批次）。
 */
export class DedupeParser implements Parser {
  private readonly inflight = new Map<string, Promise<ParseResult>>();

  constructor(private readonly inner: Parser) {}

  parse(source: string): Promise<ParseResult> {
    const existing = this.inflight.get(source);
    if (existing) return existing;
    const pending = this.inner.parse(source).finally(() => {
      if (this.inflight.get(source) === pending) this.inflight.delete(source);
    });
    this.inflight.set(source, pending);
    return pending;
  }

  dispose(): void {
    this.inflight.clear();
    this.inner.dispose?.();
  }
}

function createWorkerParser(): Parser {
  const worker = new Worker(new URL('./parse.worker.ts', import.meta.url), { type: 'module' });
  let nextId = 1;
  const waiting = new Map<number, { resolve: (r: ParseResult) => void; reject: (e: Error) => void }>();

  worker.addEventListener('message', (ev: MessageEvent<WorkerReply>) => {
    const entry = waiting.get(ev.data.id);
    if (!entry) return;
    waiting.delete(ev.data.id);
    entry.resolve(ev.data.result);
  });

  const failAll = (message: string): void => {
    for (const entry of waiting.values()) entry.reject(new Error(message));
    waiting.clear();
  };
  worker.addEventListener('error', () => failAll('解析线程异常退出'));
  worker.addEventListener('messageerror', () => failAll('解析线程消息无法解码'));

  return {
    parse(source: string): Promise<ParseResult> {
      const id = nextId;
      nextId += 1;
      return new Promise<ParseResult>((resolve, reject) => {
        waiting.set(id, { resolve, reject });
        worker.postMessage({ id, source });
      });
    },
    dispose(): void {
      failAll('解析线程已关闭');
      worker.terminate();
    },
  };
}

/**
 * 默认解析器：浏览器内用 Web Worker 解析，避免大份 JSON 的 JSON.parse + 全量校验
 * 阻塞主线程（等待期间方向键、换稿仍可操作）。
 * 无 Worker 的环境（如 jsdom 测试）退化为异步微任务，语义一致但会占用主线程。
 */
export function createDefaultParser(): Parser {
  if (typeof Worker === 'function') {
    try {
      return createWorkerParser();
    } catch {
      // 例如 CSP 禁止 worker：退回主线程解析
    }
  }
  return {
    parse: (source: string): Promise<ParseResult> => Promise.resolve(parseSource(source)),
  };
}
