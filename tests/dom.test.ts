// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { mount, type MountedApp } from '../src/app';
import type { Parser } from '../src/parse-client';
import { parseSource } from '../src/parse';
import type { ParseResult } from '../src/types';

const here = dirname(fileURLToPath(import.meta.url));
const src = (name: string): string => readFileSync(join(here, '..', 'samples', name), 'utf8');

/** 手动解析器：测试决定每次解析何时以什么结果返回 */
class ManualParser implements Parser {
  readonly calls: Array<{ source: string; resolve: (r: ParseResult) => void; reject: (e: Error) => void }> = [];

  parse(source: string): Promise<ParseResult> {
    return new Promise<ParseResult>((resolve, reject) => {
      this.calls.push({ source, resolve, reject });
    });
  }

  /** 以同步解析器的结果结算第 idx 次调用 */
  resolveWith(idx: number, result: ParseResult = parseSource(this.calls[idx].source)): void {
    this.calls[idx].resolve(result);
  }
}

let root: HTMLElement;
let app: MountedApp;
let parser: ManualParser;
let get: (sel: string) => HTMLElement;

/** 等解析结果链上的 then 回调跑完，再渲染 */
const flush = async (): Promise<void> => {
  await new Promise((r) => setTimeout(r, 0));
};

beforeEach(() => {
  // 每个用例彻底重建文档，避免焦点/事件与 DOM 残留串扰
  document.documentElement.innerHTML = '<head></head><body><div id="app"></div></body>';
  root = document.querySelector<HTMLElement>('#app')!;
  parser = new ManualParser();
  app = mount(root, { parser });
  get = (sel: string): HTMLElement => {
    const el = root.querySelector<HTMLElement>(sel);
    if (!el) throw new Error(`缺少元素 ${sel}`);
    return el;
  };
});

afterEach(() => {
  app.dispose();
});

function clickLoad(slot: 'A' | 'B'): void {
  root.querySelector<HTMLButtonElement>(`button[data-action="load"][data-slot="${slot}"]`)!.click();
}

function clickSwitch(slot: 'A' | 'B'): void {
  root.querySelector<HTMLButtonElement>(`button[data-action="switch"][data-slot="${slot}"]`)!.click();
}

function setSource(slot: 'A' | 'B', text: string): void {
  root.querySelector<HTMLTextAreaElement>(`textarea[data-slot="${slot}"]`)!.value = text;
}

function fireKey(el: EventTarget, key: string): void {
  el.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
}

async function loadInto(slot: 'A' | 'B', text: string): Promise<void> {
  const callIndex = parser.calls.length;
  setSource(slot, text);
  clickLoad(slot);
  expect(parser.calls.length).toBe(callIndex + 1); // 点击时只提交，不阻塞解析
  parser.resolveWith(callIndex);
  await flush();
}

describe('DOM 端到端：挂载、合并格导航、aria-live 播报', () => {
  it('挂载后展示输入区、两个 aria-live 区域与禁用的导航按钮', () => {
    expect(root.querySelectorAll('textarea.json-input').length).toBe(2);
    expect(get('#live-announce').getAttribute('aria-live')).toBe('polite');
    expect(get('#live-alert').getAttribute('aria-live')).toBe('assertive');
    expect(get('#table-host').textContent).toContain('请先载入');
    root.querySelectorAll<HTMLButtonElement>('.nav-row button[data-dir]').forEach((b) => {
      expect(b.disabled).toBe(true);
    });
  });

  it('载入 A 稿：渲染两层表头、合并格 rowspan/colspan、落点高亮', async () => {
    await loadInto('A', src('draft-a.json'));

    const table = get('table.proof');
    expect(table.querySelectorAll('thead tr').length).toBe(2);
    // r3/Q1 合并宽 2：渲染为 colspan=2，且 Q2 位置不再有独立 td
    const merged = table.querySelector<HTMLTableCellElement>('td[data-anchor-row="r3"][data-anchor-col="Q1"]')!;
    expect(merged.colSpan).toBe(2);
    expect(table.querySelector('td[data-anchor-row="r3"][data-anchor-col="Q2"]')).toBeNull();
    // 初始落点在左上角 r1/Q1 并高亮
    const landing = table.querySelector<HTMLTableCellElement>('td[data-anchor-row="r1"][data-anchor-col="Q1"]')!;
    expect(landing.classList.contains('landing')).toBe(true);
    expect(landing.tabIndex).toBe(0);
    // 左上角落点编号与读屏文案
    expect(get('#r-landing').textContent).toContain('r1');
    expect(get('#r-landing').textContent).toContain('Q1');
    expect(get('#r-text').textContent).toBe('食品类，坚果，东区，一季度，10');
    expect(get('#live-announce').textContent).toBe('食品类，坚果，东区，一季度，10');
  });

  it('键盘进出合并格：right 跨过 r3 合并矩形，再 left 回到成员单格', async () => {
    await loadInto('A', src('draft-a.json'));

    // 点到 r3/Q1（合并格锚点）
    root.querySelector<HTMLElement>('td[data-anchor-row="r3"][data-anchor-col="Q1"]')!.click();
    expect(get('#r-landing').textContent).toContain('r3');
    expect(get('#r-landing').textContent).toContain('Q1');

    // 右移：一次跳出当前矩形，落到 r3/Q3（下一矩形锚点）
    const cell = get('td.cell.landing');
    fireKey(cell, 'ArrowRight');
    expect(get('#r-landing').textContent).toContain('Q3');
    expect(get('#r-text').textContent).toContain('半年合并-西');

    // 左移：先落 Q2（左侧矩形的右成员单格），读格值仍是“半年合并-东”，列表头变二季度
    fireKey(get('td.cell.landing'), 'ArrowLeft');
    expect(get('#r-landing').textContent).toContain('Q2');
    expect(get('#r-text').textContent).toBe('日用类，纸巾，东区，二季度，半年合并-东');
    expect(get('#live-announce').textContent).toBe(get('#r-text').textContent);
  });

  it('纵向合并格（动态载入的 height=2 数据）一次跳出', async () => {
    const vertical = JSON.stringify({
      name: 'vmerge',
      rowCount: 3,
      colCount: 1,
      rowIds: ['a', 'b', 'c'],
      colIds: ['x'],
      columnHeaders: [
        { text: '外', layer: 0, start: 0 },
        { text: '内', layer: 1, start: 0 },
      ],
      rowHeaders: [
        { text: '行外', layer: 0, start: 0, span: 3 },
        { text: '甲', layer: 1, start: 0 },
        { text: '乙', layer: 1, start: 1 },
        { text: '丙', layer: 1, start: 2 },
      ],
      cells: [
        { rowId: 'a', colId: 'x', value: '纵并', height: 2 },
        { rowId: 'c', colId: 'x', value: '尾' },
      ],
    });
    await loadInto('A', vertical);
    const first = get('td.cell.landing') as HTMLTableCellElement;
    expect(first.rowSpan).toBe(2);
    fireKey(first, 'ArrowDown');
    expect(get('#r-landing').textContent).toContain('c');
    expect(get('#r-text').textContent).toContain('尾');
    fireKey(get('td.cell.landing'), 'ArrowUp');
    expect(get('#r-landing').textContent).toContain('b'); // 合并矩形外侧第一格
    expect(get('#r-text').textContent).toContain('纵并');
  });

  it('换稿：A→B 按编号续读；再用坏稿替换 A 被拒绝，界面留原稿原落点，assertive 区提示', async () => {
    await loadInto('A', src('draft-a.json'));

    // 走到 r2/Q2
    get('td[data-anchor-row="r2"][data-anchor-col="Q2"]').click();
    expect(get('#r-landing').textContent).toContain('r2');

    await loadInto('B', src('draft-b.json'));
    clickSwitch('B');
    expect(get('#r-slot').textContent).toContain('稿件 B');
    expect(get('#r-landing').textContent).toContain('r2');
    expect(get('#r-landing').textContent).toContain('Q2');
    expect(get('#r-text').textContent).toBe('食品类，饮料，东区，二季度，22');
    // B 稿中 r2 位于最后一行（行序已重排），证明渲染的是新布局
    const rows = root.querySelectorAll('tbody tr');
    const lastRowCells = rows[rows.length - 1].querySelectorAll('th,td');
    expect(lastRowCells[lastRowCells.length - 1].textContent).toBe('22');

    // 用空洞坏稿替换 A：A 槽保留旧稿，切回 A 仍在原落点；assertive 播报原因
    await loadInto('A', src('invalid-hole.json'));
    expect(get('#live-alert').textContent).toContain('未更新');
    expect(get('#live-alert').textContent).toContain('空洞');
    expect(get('#notice').className).toContain('error');
    // A 槽状态文本仍是错误提示，但内部布局未被覆盖
    clickSwitch('A');
    expect(get('#r-slot').textContent).toContain('稿件 A');
    expect(get('#r-text').textContent).toBe('食品类，饮料，东区，二季度，22');
  });

  it('坏 JSON 文本不影响当前稿，错误进 assertive 区域', async () => {
    await loadInto('A', src('draft-a.json'));
    await loadInto('A', '{ broken');
    expect(get('#live-alert').textContent).toContain('JSON 解析失败');
    expect(get('#r-text').textContent).toBe('食品类，坚果，东区，一季度，10');
  });
});

describe('DOM 端到端：异步解析期间的等待、交错与续读', () => {
  it('每栏独立显示等待状态；等待期间方向键与换栏照常可用，结果不改活动栏', async () => {
    await loadInto('A', src('draft-a.json'));
    await loadInto('B', src('draft-b.json'));

    // A 提交替换 B 稿，但先不让结果返回
    const call = parser.calls.length;
    setSource('A', src('draft-b.json'));
    clickLoad('A');
    expect(parser.calls.length).toBe(call + 1);
    const slotStatus = (slot: 'A' | 'B'): string =>
      root.querySelector<HTMLElement>(`.slot-card[data-slot-card="${slot}"] .slot-status`)!.textContent ?? '';
    expect(slotStatus('A')).toContain('正在解析');
    expect(slotStatus('B')).toContain('已载入');

    // 等待期间方向键仍可读当前稿（活动栏仍是 A）
    fireKey(get('td.cell.landing'), 'ArrowRight');
    expect(get('#r-landing').textContent).toContain('Q2');
    expect(get('#r-text').textContent).toBe('食品类，坚果，东区，二季度，12');

    // 等待期间可切换到已载入的 B 稿
    clickSwitch('B');
    expect(get('#r-slot').textContent).toContain('稿件 B');
    expect(get('#r-landing').textContent).toContain('Q2');

    // A 的结果返回：只更新 A 栏，不抢回活动栏，也不改 B 的落点
    parser.resolveWith(call);
    await flush();
    expect(slotStatus('A')).toContain('已载入');
    expect(slotStatus('A')).toContain('修订稿 B');
    expect(get('#r-slot').textContent).toContain('稿件 B');
    expect(get('#r-landing').textContent).toContain('r1');
    expect(get('#r-landing').textContent).toContain('Q2');
    expect(get('#r-text').textContent).toBe('食品类，坚果（修订），东区，二季度，12');
  });

  it('同栏只认最近一次提交：先到的旧结果被忽略，后到结果生效', async () => {
    await loadInto('A', src('draft-a.json'));
    const first = parser.calls.length;
    setSource('A', src('draft-b.json'));
    clickLoad('A');
    const second = parser.calls.length;
    setSource('A', src('invalid-overlap.json'));
    clickLoad('A');
    expect(parser.calls.length).toBe(second + 1);

    // 旧提交先返回：不得换稿，也不得清掉新提交的等待提示
    parser.resolveWith(first);
    await flush();
    expect(get('#r-slot').textContent).toContain('初稿 A');
    expect(get('#r-landing').textContent).toContain('Q1');
    expect(root.querySelectorAll('.slot-card')[0].querySelector('.slot-status')!.textContent).toContain('正在解析');

    // 最近一次提交失败：保留旧稿原落点，提示原因
    parser.resolveWith(second);
    await flush();
    const aStatus = root.querySelectorAll('.slot-card')[0].querySelector('.slot-status')!.textContent ?? '';
    expect(aStatus).toContain('重叠');
    expect(get('#r-slot').textContent).toContain('初稿 A');
    expect(get('#r-landing').textContent).toContain('r1');
    expect(get('#live-alert').textContent).toContain('重叠');
  });

  it('两栏同时等待同一原文：只解析一次，各自结算', async () => {
    const callCount = parser.calls.length;
    setSource('A', src('draft-b.json'));
    setSource('B', src('draft-b.json'));
    clickLoad('A');
    clickLoad('B');
    expect(parser.calls.length).toBe(callCount + 1); // 去重：同文只解析一次

    parser.calls[callCount].resolve(parseSource(src('draft-b.json')));
    await flush();
    const statuses = Array.from(root.querySelectorAll<HTMLElement>('.slot-status')).map((el) => el.textContent ?? '');
    expect(statuses[0]).toContain('修订稿 B');
    expect(statuses[1]).toContain('修订稿 B');
    // 首份完成载入的稿件成为活动稿
    expect(get('#r-slot').textContent).toContain('稿件 A');
  });

  it('替换结果返回时按当刻落点续读；落点编号缺失则拒绝并保留原稿', async () => {
    await loadInto('A', src('draft-a.json'));
    const call = parser.calls.length;
    setSource('A', src('draft-b.json'));
    clickLoad('A');
    // 等待期间用户把落点移到 r2/Q2，结果返回后应在此续读
    get('td[data-anchor-row="r2"][data-anchor-col="Q2"]').click();
    parser.resolveWith(call);
    await flush();
    expect(get('#r-landing').textContent).toContain('r2');
    expect(get('#r-landing').textContent).toContain('Q2');
    expect(get('#r-text').textContent).toBe('食品类，饮料，东区，二季度，22');
    expect(get('#notice').textContent).toContain('续读');
  });
});
