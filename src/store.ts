import { firstLanding, isValidLanding, move, readAt } from './navigate';
import type { Direction, Landing, ParseResult, ProofState, Reading, SlotId } from './types';

export function initialState(): ProofState {
  return {
    slots: {
      A: { id: 'A', source: '', layout: null, error: null, pending: null },
      B: { id: 'B', source: '', layout: null, error: null, pending: null },
    },
    active: null,
    landing: null,
    announcement: null,
    notice: null,
    nextToken: 1,
  };
}

function announce(state: ProofState, layout = state.slots[state.active!].layout!, landing = state.landing!): void {
  const reading: Reading | null = readAt(layout, landing);
  state.announcement = reading ? reading.announcement : null;
}

/**
 * 状态快照：只复制状态与槽位壳，布局与原文按引用共享。
 * 布局在解析成功后即为不可变对象（本模块从不原地修改 Layout/DataCell），
 * 因此不必 structuredClone——否则等待大稿时每次按键都会深拷贝数 MB 的原文与单元格。
 */
function cloneState(state: ProofState): ProofState {
  return {
    ...state,
    slots: {
      A: { ...state.slots.A },
      B: { ...state.slots.B },
    },
  };
}

function missingLandingReasons(layout: ProofState['slots'][SlotId]['layout'], landing: Landing): string[] {
  if (!layout) return [];
  const reasons: string[] = [];
  if (!layout.rowIds.includes(landing.rowId)) reasons.push(`新稿缺少行编号 ${landing.rowId}`);
  if (!layout.colIds.includes(landing.colId)) reasons.push(`新稿缺少列编号 ${landing.colId}`);
  return reasons;
}

/**
 * 提交一次载入/替换：只登记等待状态，不在主线程解析。
 *
 * 每个槽位各自持有提交令牌；两栏互不影响。返回的 token 必须在结果返回时
 * 原样交给 settleLoad，旧提交（被同栏后续提交覆盖）的结果会被忽略。
 */
export function beginLoad(
  state: ProofState,
  slotId: SlotId,
  source: string,
): { state: ProofState; token: number } {
  const next: ProofState = cloneState(state);
  const token = next.nextToken;
  next.nextToken += 1;
  next.slots[slotId].pending = { token, source };
  next.notice = `稿件 ${slotId} 正在解析并校验…`;
  return { state: next, token };
}

/**
 * 结算一次载入/替换。
 * - 不是该栏最近一次提交：直接返回原状态，不换稿、不动提示。
 * - 校验失败：保留该栏旧稿、当前活动栏与落点，只记录失败原因。
 * - 替换活动稿：按**结果返回时**的落点编号在新稿续读；缺编号则拒绝替换。
 * - 替换非活动稿：只更新该栏稿件，不改变当前活动栏与落点。
 */
export function settleLoad(
  state: ProofState,
  slotId: SlotId,
  token: number,
  result: ParseResult,
): ProofState {
  const slot = state.slots[slotId];
  if (!slot.pending || slot.pending.token !== token) return state;

  const next: ProofState = cloneState(state);
  const nextSlot = next.slots[slotId];
  const submitted = nextSlot.pending!;
  nextSlot.pending = null;

  if (!result.ok) {
    nextSlot.error = result.errors.join('；');
    next.notice = `稿件 ${slotId} 未更新：${nextSlot.error}`;
    return next;
  }

  const newLayout = result.layout;
  const hadLayout = nextSlot.layout !== null;
  const isActive = next.active === slotId;

  // 替换活动稿：以结果返回这一刻的落点为准续读，缺编号则整次替换作废
  if (hadLayout && isActive && next.landing && !isValidLanding(newLayout, next.landing)) {
    nextSlot.error = missingLandingReasons(newLayout, next.landing).join('；');
    next.notice = `稿件 ${slotId} 替换被拒绝，仍读原稿原落点：${nextSlot.error}`;
    return next;
  }

  nextSlot.source = submitted.source;
  nextSlot.layout = newLayout;
  nextSlot.error = null;

  if (!hadLayout) {
    if (next.active === null) {
      next.active = slotId;
      next.landing = firstLanding(newLayout);
      announce(next, newLayout, next.landing);
    }
    next.notice = `稿件 ${slotId} 已载入（${newLayout.name}）`;
    return next;
  }

  if (isActive && next.landing) {
    announce(next, newLayout, next.landing);
  }
  next.notice = `稿件 ${slotId} 已替换（${newLayout.name}）${
    isActive && next.landing ? `，已按编号 ${next.landing.rowId}/${next.landing.colId} 续读` : ''
  }`;
  return next;
}

/** 切换到另一槽位；按当前落点的稳定编号在目标稿中续读，缺编号则拒绝切换 */
export function switchSlot(state: ProofState, target: SlotId): ProofState {
  if (state.active === target) return state;
  const targetSlot = state.slots[target];
  if (!targetSlot.layout) {
    const next = cloneState(state);
    next.notice = `稿件 ${target} 尚未成功载入，无法切换`;
    return next;
  }
  if (state.landing && !isValidLanding(targetSlot.layout, state.landing)) {
    const next = cloneState(state);
    const reasons: string[] = [];
    if (!targetSlot.layout.rowIds.includes(state.landing.rowId)) {
      reasons.push(`目标稿缺少行编号 ${state.landing.rowId}`);
    }
    if (!targetSlot.layout.colIds.includes(state.landing.colId)) {
      reasons.push(`目标稿缺少列编号 ${state.landing.colId}`);
    }
    next.notice = `切换被拒绝，留在稿件 ${state.active} 原落点：${reasons.join('；')}`;
    return next;
  }

  const next = cloneState(state);
  next.active = target;
  if (!next.landing) next.landing = firstLanding(targetSlot.layout);
  announce(next);
  next.notice = `已切换到稿件 ${target}（${targetSlot.layout.name}），按编号 ${next.landing!.rowId}/${next.landing!.colId} 续读`;
  return next;
}

/** 数据区方向键移动；返回新状态（含新朗读句）。边界不动时仍重述当前落点。 */
export function moveLanding(state: ProofState, direction: Direction): ProofState {
  if (!state.active || !state.landing) return state;
  const layout = state.slots[state.active].layout;
  if (!layout) return state;
  const next = cloneState(state);
  next.landing = move(layout, next.landing!, direction);
  next.notice = null;
  announce(next);
  return next;
}

/** 点击数据格：把落点设为该合并格的锚定单格并重新朗读 */
export function setLanding(state: ProofState, landing: Landing): ProofState {
  if (!state.active || !state.slots[state.active].layout) return state;
  const layout = state.slots[state.active].layout!;
  if (!isValidLanding(layout, landing)) return state;
  const next = cloneState(state);
  next.landing = { ...landing };
  next.notice = null;
  announce(next);
  return next;
}

export function currentReading(state: ProofState): Reading | null {
  if (!state.active || !state.landing) return null;
  const layout = state.slots[state.active].layout;
  return layout ? readAt(layout, state.landing) : null;
}
