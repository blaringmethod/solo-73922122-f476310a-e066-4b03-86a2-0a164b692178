import { describe, expect, it } from 'vitest';
import { createDefaultParser, DedupeParser, type Parser } from '../src/parse-client';
import { parseSource } from '../src/parse';
import type { ParseResult } from '../src/types';

const valid = JSON.stringify({
  name: 'mini',
  rowCount: 1,
  colCount: 1,
  rowIds: ['r'],
  colIds: ['c'],
  columnHeaders: [
    { text: '外', layer: 0, start: 0 },
    { text: '内', layer: 1, start: 0 },
  ],
  rowHeaders: [
    { text: '行外', layer: 0, start: 0 },
    { text: '行内', layer: 1, start: 0 },
  ],
  cells: [{ rowId: 'r', colId: 'c', value: 'v' }],
});

describe('createDefaultParser（无 Worker 环境）', () => {
  it('退化为异步解析，结果与同步 parseSource 一致', async () => {
    const parser = createDefaultParser();
    const pending = parser.parse(valid);
    expect(pending).toBeInstanceOf(Promise);
    const result = await pending;
    expect(result).toEqual(parseSource(valid));
    expect(result.ok).toBe(true);
    await expect(parser.parse('{ broken')).resolves.toMatchObject({ ok: false });
    parser.dispose?.();
  });

  it('语法错误不会抛异常，而是 ok:false 与原因', async () => {
    const parser = createDefaultParser();
    const result = await parser.parse('{ not json');
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.errors[0]).toContain('JSON 解析失败');
  });
});

describe('DedupeParser 生命周期', () => {
  it('dispose 会释放内层解析器', () => {
    let disposed = false;
    const inner: Parser = { parse: async (): Promise<ParseResult> => ({ ok: false, errors: [] }), dispose: () => { disposed = true; } };
    const parser = new DedupeParser(inner);
    parser.dispose();
    expect(disposed).toBe(true);
  });

  it('结算后清理去重表，不会无限累积原文', async () => {
    let calls = 0;
    const inner: Parser = { parse: async (): Promise<ParseResult> => { calls += 1; return { ok: false, errors: [] }; } };
    const parser = new DedupeParser(inner);
    await parser.parse('a');
    await parser.parse('a');
    expect(calls).toBe(2);
  });
});
