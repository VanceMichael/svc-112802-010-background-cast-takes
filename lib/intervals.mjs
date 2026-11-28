// 时间解析与分钟级区间占用。
// 计酬以分钟为粒度：同一演员的同一分钟只能归属一个邀约，
// 先被现场确认区间占用的分钟不再重复计酬。

export function toMinutes(isoString) {
  const ms = Date.parse(isoString);
  if (Number.isNaN(ms)) {
    throw new Error(`无法识别的时间：${isoString}`);
  }
  return Math.round(ms / 60000);
}

export function toIso(minute) {
  return new Date(minute * 60000).toISOString();
}

function sameOwner(left, right) {
  return left?.callRef === right?.callRef && left?.type === right?.type;
}

function mergeTaken(list) {
  const out = [];
  for (const item of list) {
    const last = out[out.length - 1];
    if (last && last.end === item.start && sameOwner(last.owner, item.owner)) {
      last.end = item.end;
    } else {
      out.push({ ...item });
    }
  }
  return out;
}

// 已占用区间的并集。claim 返回新区间中尚未被占用的部分（可计酬）
// 和已被占用的部分（重叠，归属先到者）。
export class Ranges {
  #parts = []; // [start, end, owner)，互不相交，按 start 排序

  claim(start, end, owner) {
    const free = [];
    const taken = [];
    let cursor = start;
    for (const [s, e, o] of this.#parts) {
      if (e <= cursor) continue;
      if (s >= end) break;
      if (s > cursor) free.push([cursor, Math.min(s, end)]);
      taken.push({ start: Math.max(cursor, s), end: Math.min(e, end), owner: o });
      cursor = Math.max(cursor, e);
      if (cursor >= end) break;
    }
    if (cursor < end) free.push([cursor, end]);
    for (const [s, e] of free) this.#addOwned(s, e, owner);
    return { free, taken: mergeTaken(taken) };
  }

  // 只查询不占用：用于未闭合区间与已计酬区间的重叠说明。
  overlaps(start, end) {
    const out = [];
    for (const [s, e, o] of this.#parts) {
      if (e <= start) continue;
      if (s >= end) break;
      out.push({ start: Math.max(start, s), end: Math.min(end, e), owner: o });
    }
    return mergeTaken(out);
  }

  #addOwned(start, end, owner) {
    this.#parts.push([start, end, owner]);
    this.#parts.sort((a, b) => a[0] - b[0]);
    const merged = [];
    for (const part of this.#parts) {
      const last = merged[merged.length - 1];
      if (last && part[0] <= last[1] && sameOwner(last[2], part[2])) {
        last[1] = Math.max(last[1], part[1]);
      } else {
        merged.push(part);
      }
    }
    this.#parts = merged;
  }
}
