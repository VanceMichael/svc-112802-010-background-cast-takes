// 实到工时核对：把签入、签出、到场等候重建成区间，
// 跨邀约重叠时以现场实际确认区分原组加班与新组等候，
// 同一分钟只计酬一次。

import { Ranges } from './intervals.mjs';

export const ATTENDANCE_KINDS = ['签入', '签出', '到场等候'];

// 把一名演员的考勤事件（可跨邀约）重建为区间。
// 返回 { intervals, anomalies }；未闭合的区间 end 为 null。
export function buildIntervals(events) {
  const byCall = new Map();
  for (const event of events) {
    const list = byCall.get(event.workRef) ?? [];
    list.push(event);
    byCall.set(event.workRef, list);
  }
  const intervals = [];
  const anomalies = [];
  for (const [callRef, list] of byCall) {
    list.sort((a, b) => a.at - b.at || String(a.id).localeCompare(String(b.id)));
    let open = null;
    for (const event of list) {
      if (event.kind === '签入') {
        if (open?.type === '工作') {
          anomalies.push({ kind: '重复签入', callRef, recordId: event.id });
          continue;
        }
        if (open?.type === '等候') {
          intervals.push({ ...open, end: event.at });
          open = { callRef, type: '工作', start: event.at, from: [...open.from, event.id] };
          continue;
        }
        open = { callRef, type: '工作', start: event.at, from: [event.id] };
      } else if (event.kind === '到场等候') {
        if (open) {
          anomalies.push({ kind: '等候与已在场记录冲突', callRef, recordId: event.id });
          continue;
        }
        open = { callRef, type: '等候', start: event.at, from: [event.id] };
      } else if (event.kind === '签出') {
        if (!open) {
          anomalies.push({ kind: '签出无签入', callRef, recordId: event.id });
          continue;
        }
        intervals.push({ ...open, end: event.at, from: [...open.from, event.id] });
        open = null;
      }
    }
    if (open) intervals.push({ ...open, end: null });
  }
  return { intervals, anomalies };
}

function newLine(callRef) {
  return {
    callRef,
    workMinutes: 0,
    waitingMinutes: 0,
    payableMinutes: 0,
    overlapExcludedMinutes: 0,
    segments: [],
    overlaps: [],
    unclosed: [],
  };
}

// 核对一名演员的考勤事件，输出每个邀约的可计酬分钟。
// 重叠部分归属现场确认在先的区间，另一方记为重叠不计。
export function reconcileEvents(events) {
  const { intervals, anomalies } = buildIntervals(events);
  const ranges = new Ranges();
  const perCall = new Map();
  const lineOf = (callRef) => {
    if (!perCall.has(callRef)) perCall.set(callRef, newLine(callRef));
    return perCall.get(callRef);
  };

  const closed = intervals
    .filter((interval) => interval.end !== null)
    .sort((a, b) => a.start - b.start || a.callRef.localeCompare(b.callRef));

  for (const interval of closed) {
    const owner = { callRef: interval.callRef, type: interval.type };
    const { free, taken } = ranges.claim(interval.start, interval.end, owner);
    const line = lineOf(interval.callRef);
    for (const [start, end] of free) {
      const minutes = end - start;
      line.segments.push({ type: interval.type, startMinute: start, endMinute: end, minutes });
      if (interval.type === '工作') line.workMinutes += minutes;
      else line.waitingMinutes += minutes;
      line.payableMinutes += minutes;
    }
    for (const part of taken) {
      const minutes = part.end - part.start;
      line.overlapExcludedMinutes += minutes;
      line.overlaps.push({
        startMinute: part.start,
        endMinute: part.end,
        minutes,
        attributedTo: part.owner,
      });
    }
  }

  for (const interval of intervals.filter((item) => item.end === null)) {
    const line = lineOf(interval.callRef);
    const overlaps = ranges.overlaps(interval.start, Number.MAX_SAFE_INTEGER);
    line.unclosed.push({
      type: interval.type,
      startMinute: interval.start,
      overlapWithPaidMinutes: overlaps.reduce((sum, part) => sum + (part.end - part.start), 0),
      from: interval.from,
    });
  }

  const lines = [...perCall.values()].sort((a, b) => a.callRef.localeCompare(b.callRef));
  return { lines, anomalies };
}

// 迟到的工时更正：先套用更正再重建区间，核对与已有签入签出是否冲突。
// 返回冲突列表，空数组表示可以直接采用。
export function validateCorrection(events, correction) {
  const remaining = events.filter((event) => event.id !== correction.corrects);
  if (correction.corrects && remaining.length === events.length) {
    return [{ kind: '更正对象不存在', recordId: correction.corrects }];
  }
  const applied = [
    ...remaining,
    { id: correction.id, workRef: correction.workRef, kind: correction.kind, at: correction.at },
  ];
  return buildIntervals(applied).anomalies;
}
