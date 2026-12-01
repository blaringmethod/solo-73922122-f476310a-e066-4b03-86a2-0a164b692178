import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { beginLoad, initialState, moveLanding, setLanding, settleLoad, switchSlot } from '../src/store';
import { DedupeParser, type Parser } from '../src/parse-client';
import { parseSource } from '../src/parse';
import type { ParseResult, ProofState, SlotId } from '../src/types';

const here = dirname(fileURLToPath(import.meta.url));
const src = (name: string): string => readFileSync(join(here, '..', 'samples', name), 'utf8');

/** 同步解析器：把 begin + settle 串成一步，便于表达“提交立即结算”的场景 */
function load(state: ProofState, slotId: SlotId, source: string): ProofState {
  const begun = beginLoad(state, slotId, source);
  return settleLoad(begun.state, slotId, begun.token, parseSource(source));
}

describe('载入 / 替换 / 换稿续读', () => {
  it('首次载入：落点取首格并生成朗读', () => {
    let s = initialState();
    s = load(s, 'A', src('draft-a.json'));
    expect(s.active).toBe('A');
    expect(s.landing).toEqual({ rowId: 'r1', colId: 'Q1' });
    expect(s.announcement).toContain('食品类');
    expect(s.slots.A.error).toBeNull();
    expect(s.slots.A.pending).toBeNull();
  });

  it('替换当前稿：按行列编号在新稿续读，表头与值按新稿朗读', () => {
    let s = initialState();
    s = load(s, 'A', src('draft-a.json'));
    s = moveLanding(s, 'right');
    s = moveLanding(s, 'down');
    expect(s.landing).toEqual({ rowId: 'r2', colId: 'Q2' });
    s = load(s, 'A', src('draft-b.json'));
    expect(s.slots.A.error).toBeNull();
    expect(s.landing).toEqual({ rowId: 'r2', colId: 'Q2' });
    expect(s.announcement).toBe('食品类，饮料，东区，二季度，22');
    expect(s.notice).toContain('续读');
  });

  it('切到 B 稿：同一编号落点继续读', () => {
    let s = initialState();
    s = load(s, 'A', src('draft-a.json'));
    s = load(s, 'B', src('draft-b.json'));
    s = moveLanding(s, 'down');
    expect(s.landing).toEqual({ rowId: 'r2', colId: 'Q1' });
    s = switchSlot(s, 'B');
    expect(s.active).toBe('B');
    expect(s.landing).toEqual({ rowId: 'r2', colId: 'Q1' });
    expect(s.announcement).toContain('20');
  });

  it('新稿缺列编号：拒绝替换，留在原稿原落点', () => {
    const mk = (colIds: string[]): string =>
      JSON.stringify({
        name: 'mini',
        rowCount: 1,
        colCount: 2,
        rowIds: ['r1'],
        colIds,
        columnHeaders: [
          { text: '外', layer: 0, start: 0, span: 2 },
          { text: '内1', layer: 1, start: 0 },
          { text: '内2', layer: 1, start: 1 },
        ],
        rowHeaders: [
          { text: '行外', layer: 0, start: 0 },
          { text: '行内', layer: 1, start: 0 },
        ],
        cells: [
          { rowId: 'r1', colId: colIds[0], value: 'a' },
          { rowId: 'r1', colId: colIds[1], value: 'b' },
        ],
      });

    let s = initialState();
    s = load(s, 'A', mk(['c1', 'c2']));
    expect(s.landing).toEqual({ rowId: 'r1', colId: 'c1' });
    const beforeName = s.slots.A.layout!.name;
    // 结构完整可通过校验，但缺当前落点的列编号 c1
    s = load(s, 'A', mk(['cx', 'c2']));
    expect(s.slots.A.layout!.name).toBe(beforeName);
    expect(s.landing).toEqual({ rowId: 'r1', colId: 'c1' });
    expect(s.notice).toContain('替换被拒绝');
    expect(s.notice).toContain('c1');
  });

  it('切换目标稿缺行编号：拒绝切换并说明原因', () => {
    let s = initialState();
    s = load(s, 'A', src('draft-a.json'));
    const mutated = JSON.parse(src('draft-b.json')) as { rowIds: string[]; cells: Array<{ rowId: string }> };
    mutated.rowIds = ['r3', 'rX', 'r4', 'r2'];
    mutated.cells = mutated.cells.map((c) => (c.rowId === 'r1' ? { ...c, rowId: 'rX' } : c));
    s = load(s, 'B', JSON.stringify(mutated));
    expect(s.slots.B.error).toBeNull(); // 非活动槽：结构本身合法，先存放
    s = switchSlot(s, 'B');
    expect(s.active).toBe('A');
    expect(s.notice).toContain('切换被拒绝');
    expect(s.notice).toContain('r1');
  });

  it('坏稿（空洞/重叠/JSON 语法）不会覆盖当前稿', () => {
    let s = initialState();
    s = load(s, 'A', src('draft-a.json'));
    const goodName = s.slots.A.layout!.name;
    s = load(s, 'A', src('invalid-hole.json'));
    expect(s.slots.A.layout!.name).toBe(goodName);
    expect(s.slots.A.error).toContain('空洞');
    s = load(s, 'A', src('invalid-overlap.json'));
    expect(s.slots.A.layout!.name).toBe(goodName);
    expect(s.slots.A.error).toContain('重叠');
    s = load(s, 'A', '{ not json');
    expect(s.slots.A.layout!.name).toBe(goodName);
    expect(s.slots.A.error).toContain('JSON 解析失败');
  });

  it('点击 setLanding 后落点为合并前锚定单格并重新朗读', () => {
    let s = initialState();
    s = load(s, 'A', src('draft-a.json'));
    s = setLanding(s, { rowId: 'r3', colId: 'Q2' });
    expect(s.landing).toEqual({ rowId: 'r3', colId: 'Q2' });
    expect(s.announcement).toContain('半年合并-东');
  });
});

describe('异步提交：等待态、令牌与交错结算', () => {
  const resultB: ParseResult = parseSource(src('draft-b.json'));

  it('beginLoad 只登记等待，不改变稿件、活动栏与落点', () => {
    let s = initialState();
    s = load(s, 'A', src('draft-a.json'));
    const before = s.landing;
    const begun = beginLoad(s, 'A', src('draft-b.json'));
    s = begun.state;
    expect(s.slots.A.pending).toEqual({ token: begun.token, source: src('draft-b.json') });
    expect(s.slots.A.layout!.name).toContain('初稿 A');
    expect(s.active).toBe('A');
    expect(s.landing).toEqual(before);
    expect(s.notice).toContain('正在解析');
  });

  it('等待期间仍可移动落点，结果按返回时的编号续读', () => {
    let s = initialState();
    s = load(s, 'A', src('draft-a.json'));
    const begun = beginLoad(s, 'A', src('draft-b.json'));
    s = begun.state;
    s = moveLanding(s, 'down'); // 等待期间用户继续按键
    s = moveLanding(s, 'right');
    expect(s.landing).toEqual({ rowId: 'r2', colId: 'Q2' });
    s = settleLoad(s, 'A', begun.token, resultB);
    expect(s.landing).toEqual({ rowId: 'r2', colId: 'Q2' });
    expect(s.slots.A.layout!.name).toContain('修订稿 B');
    expect(s.announcement).toBe('食品类，饮料，东区，二季度，22');
  });

  it('同栏旧提交先返回：不换稿、不改提示', () => {
    let s = initialState();
    s = load(s, 'A', src('draft-a.json'));
    const first = beginLoad(s, 'A', src('draft-b.json'));
    const second = beginLoad(first.state, 'A', src('invalid-hole.json'));
    s = second.state;
    // 旧请求（B 稿）晚到：令牌已被覆盖，整次结算作废
    const afterOld = settleLoad(s, 'A', first.token, resultB);
    expect(afterOld).toBe(s);
    expect(afterOld.slots.A.layout!.name).toContain('初稿 A');
    expect(afterOld.slots.A.pending!.token).toBe(second.token);
    // 最近一次提交（空洞坏稿）失败：保留旧稿并提示原因
    s = settleLoad(afterOld, 'A', second.token, parseSource(src('invalid-hole.json')));
    expect(s.slots.A.layout!.name).toContain('初稿 A');
    expect(s.slots.A.error).toContain('空洞');
    expect(s.notice).toContain('未更新');
    expect(s.landing).toEqual({ rowId: 'r1', colId: 'Q1' });
  });

  it('另一栏的提交与结算不影响本栏等待', () => {
    let s = initialState();
    s = load(s, 'A', src('draft-a.json'));
    const waitingA = beginLoad(s, 'A', src('draft-b.json'));
    s = waitingA.state;
    const begunB = beginLoad(s, 'B', src('draft-b.json'));
    s = begunB.state;
    // B 先结算：A 仍是等待态，活动栏与落点不因 B 的载入改变
    s = settleLoad(s, 'B', begunB.token, resultB);
    expect(s.slots.B.layout!.name).toContain('修订稿 B');
    expect(s.slots.A.pending!.token).toBe(waitingA.token);
    expect(s.active).toBe('A');
    // A 随后结算：只剩 A 的等待清空
    s = settleLoad(s, 'A', waitingA.token, resultB);
    expect(s.slots.A.pending).toBeNull();
    expect(s.slots.A.layout!.name).toContain('修订稿 B');
    expect(s.active).toBe('A');
  });

  it('替换活动稿缺落点编号：结果返回时按当时的落点判定并保留旧稿', () => {
    let s = initialState();
    s = load(s, 'A', src('draft-a.json'));
    const begun = beginLoad(s, 'A', src('draft-b.json'));
    s = begun.state;
    // 等待期间把落点移到 B 稿不存在的编号上（模拟中途换稿后的落点）
    s = { ...s, landing: { rowId: 'r1', colId: 'QX' } };
    s = settleLoad(s, 'A', begun.token, resultB);
    expect(s.slots.A.layout!.name).toContain('初稿 A');
    expect(s.notice).toContain('替换被拒绝');
    expect(s.notice).toContain('QX');
    expect(s.slots.A.pending).toBeNull();
  });
});

describe('DedupeParser：同文并发只解析一次', () => {
  it('两栏同时等待同一原文共享一次解析；不同原文各自解析', async () => {
    let calls = 0;
    let release: Array<(r: ParseResult) => void> = [];
    const inner: Parser = {
      parse: () => {
        calls += 1;
        return new Promise<ParseResult>((resolve) => release.push(resolve));
      },
    };
    const parser = new DedupeParser(inner);
    const a = parser.parse('same');
    const b = parser.parse('same');
    const c = parser.parse('other');
    expect(calls).toBe(2); // same 一次 + other 一次
    release[0](resultOf('A'));
    release[1](resultOf('B'));
    release = [];
    expect(await Promise.all([a, b, c])).toHaveLength(3);
    // 结算后同文再提交会重新解析
    const again = parser.parse('same');
    expect(calls).toBe(3);
    release[0](resultOf('A'));
    expect(await again).toMatchObject({ ok: false, errors: ['A'] });

    function resultOf(tag: string): ParseResult {
      return { ok: false, errors: [tag] };
    }
  });

  it('解析失败（Promise reject）不会卡住后续同文请求', async () => {
    let calls = 0;
    const inner: Parser = {
      parse: () => {
        calls += 1;
        return calls === 1 ? Promise.reject(new Error('线程挂了')) : Promise.resolve({ ok: false, errors: ['再来'] });
      },
    };
    const parser = new DedupeParser(inner);
    await expect(parser.parse('x')).rejects.toThrow('线程挂了');
    expect(await parser.parse('x')).toEqual({ ok: false, errors: ['再来'] });
  });
});
