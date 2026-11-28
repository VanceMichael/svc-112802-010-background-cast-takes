// 制片服务：把招募、实到工时、剪辑送版及结款凭据对到同一场戏。
//
// 角色视图：
//   演员     actorStatement   按邀约查实际工时、作品用途和应收
//   剪辑     footageDisposition 只可见素材授权处置
//   制片主管 pendingBoard      定位等待演员、剪辑、发行方还是现场制片的事项

import { toMinutes, toIso } from './intervals.mjs';
import { ATTENDANCE_KINDS, reconcileEvents, validateCorrection } from './attendance.mjs';
import {
  consentCoversTake,
  footageCallRefs,
  missingAuthorizations as findMissing,
} from './clearance.mjs';
import { computeShiftPay } from './payroll.mjs';

export class ServiceError extends Error {
  constructor(message, { status = 400, code = '业务错误' } = {}) {
    super(message);
    this.name = 'ServiceError';
    this.status = status;
    this.code = code;
  }
}

// 已进入发行环节的送版状态（另计使用费按这些版本采用的镜头计算）。
export const RELEASED_STATES = ['已送版', '已交付外部', '停投', '已换版'];

export const CONFIRM_ITEMS = {
  workDate: '工作日期',
  payTerms: '驻场计酬约定',
  imageScope: '影像使用范围',
};

function refsKey(refs) {
  return JSON.stringify(refs, Object.keys(refs).sort());
}

export class ProductionService {
  constructor({ now } = {}) {
    this.clock = typeof now === 'function' ? now : () => new Date().toISOString();
    this.agreements = new Map();
    this.calls = new Map();
    this.acceptances = new Map(); // `${callRef}::${person}` → 受理记录
    this.attendance = new Map();
    this.takes = new Map();
    this.submissions = new Map();
    this.consents = [];
    this.payments = new Map();
    this.adjustments = [];
    this.pending = new Map();
    this.seq = new Map();
  }

  #next(prefix) {
    const n = (this.seq.get(prefix) ?? 0) + 1;
    this.seq.set(prefix, n);
    return `${prefix}-${n}`;
  }

  #get(map, id, what) {
    const value = map.get(id);
    if (value === undefined) {
      throw new ServiceError(`找不到${what}：${id}`, { status: 404, code: '记录不存在' });
    }
    return value;
  }

  // ---------- 待办 ----------

  #openPending(kind, waitingOn, refs, note, hold = null) {
    const key = refsKey(refs);
    for (const item of this.pending.values()) {
      if (item.status === '待处理' && item.kind === kind && refsKey(item.refs) === key) {
        return item;
      }
    }
    const item = {
      id: this.#next('PEND'),
      kind,
      waitingOn,
      refs,
      note,
      hold,
      status: '待处理',
      createdAt: this.clock(),
      closedAt: null,
      resolvedBy: null,
    };
    this.pending.set(item.id, item);
    return item;
  }

  #closePendingWhere(predicate, note) {
    const closed = [];
    for (const item of this.pending.values()) {
      if (item.status === '待处理' && predicate(item)) {
        item.status = '已关闭';
        item.closedAt = this.clock();
        if (note) item.note = `${item.note}｜${note}`;
        closed.push(item);
      }
    }
    return closed;
  }

  // ---------- 招募 ----------

  registerAgreement(agreement) {
    const { id, person, scope, forScenes, revision, minimumCents, overtimePerMinute } = agreement;
    if (!id || !person) throw new ServiceError('劳务约定需要 id 与 person', { code: '字段缺失' });
    if (this.agreements.has(id)) {
      throw new ServiceError(`约定编号重复：${id}`, { code: '编号重复' });
    }
    if (!Array.isArray(scope) || !Array.isArray(forScenes)) {
      throw new ServiceError(`约定 ${id} 需要 scope 与 forScenes 数组`, { code: '字段缺失' });
    }
    if (!Number.isInteger(revision) || !Number.isInteger(minimumCents)) {
      throw new ServiceError(`约定 ${id} 需要 revision 与 minimumCents`, { code: '字段缺失' });
    }
    if (!Number.isInteger(overtimePerMinute)) {
      throw new ServiceError(`约定 ${id} 需要 overtimePerMinute`, { code: '字段缺失' });
    }
    this.agreements.set(id, { usageFeeCents: {}, ...agreement });
    return this.agreements.get(id);
  }

  issueCall({ id, scene, workDate, dayClass = null, plannedMinutes = 0, group = null, imageScope = [] }) {
    if (!id || !scene) throw new ServiceError('邀约需要 id 与 scene', { code: '字段缺失' });
    if (!workDate) throw new ServiceError('邀约需要准确的工作日期 workDate', { code: '字段缺失' });
    if (this.calls.has(id)) throw new ServiceError(`邀约编号重复：${id}`, { code: '编号重复' });
    const call = {
      id,
      scene,
      workDate,
      dayClass,
      plannedMinutes,
      group,
      imageScope: [...imageScope],
      state: '已发出',
      createdAt: this.clock(),
    };
    this.calls.set(id, call);
    return call;
  }

  acceptCall(callId, person, { agreementRef } = {}) {
    const call = this.#get(this.calls, callId, '邀约');
    if (call.state === '已取消') {
      throw new ServiceError(`邀约已取消：${callId}`, { code: '邀约已取消' });
    }
    if (!agreementRef) throw new ServiceError('受理邀约需要 agreementRef', { code: '字段缺失' });
    const agreement = this.#get(this.agreements, agreementRef, '劳务约定');
    if (agreement.person !== person) {
      throw new ServiceError(`约定 ${agreementRef} 不属于 ${person}`, { code: '约定不符' });
    }
    if (!agreement.forScenes.includes(call.scene)) {
      throw new ServiceError(`约定 ${agreementRef} 不含场次 ${call.scene}`, { code: '约定不符' });
    }
    const key = `${callId}::${person}`;
    if (this.acceptances.has(key)) {
      throw new ServiceError(`邀约已受理：${callId} / ${person}`, { code: '重复受理' });
    }
    const acceptance = { callRef: callId, person, agreementRef, confirmed: {}, acceptedAt: this.clock() };
    this.acceptances.set(key, acceptance);
    this.#openPending('邀约待确认', '演员', { callRef: callId, person }, `待确认：${Object.values(CONFIRM_ITEMS).join('、')}`);
    return acceptance;
  }

  confirmCallItem(callId, person, item) {
    if (!CONFIRM_ITEMS[item]) {
      throw new ServiceError(`确认项只能是：${Object.keys(CONFIRM_ITEMS).join(' / ')}`, { code: '确认项无效' });
    }
    const call = this.#get(this.calls, callId, '邀约');
    if (call.state === '已取消') {
      throw new ServiceError(`邀约已取消：${callId}`, { code: '邀约已取消' });
    }
    const acceptance = this.acceptances.get(`${callId}::${person}`);
    if (!acceptance) {
      throw new ServiceError(`邀约未受理：${callId} / ${person}`, { status: 404, code: '未受理' });
    }
    if (acceptance.confirmed[item]) return acceptance;
    if (item === 'imageScope') {
      const agreement = this.#get(this.agreements, acceptance.agreementRef, '劳务约定');
      const beyond = call.imageScope.filter((usage) => !agreement.scope.includes(usage));
      if (beyond.length) {
        throw new ServiceError(`影像范围超出劳务约定：${beyond.join('、')}`, { code: '范围不符' });
      }
    }
    acceptance.confirmed[item] = this.clock();
    if (item === 'imageScope') {
      for (const usage of call.imageScope) {
        this.consents.push({
          id: this.#next('CON'),
          person,
          usage,
          shootOf: callId,
          takes: null,
          agreementRef: acceptance.agreementRef,
          source: '邀约确认',
          note: `确认邀约 ${callId} 的影像使用范围`,
          createdAt: this.clock(),
        });
      }
      this.#recheckAllSubmissions();
    }
    if (Object.keys(CONFIRM_ITEMS).every((key) => acceptance.confirmed[key])) {
      this.#closePendingWhere(
        (pending) => pending.kind === '邀约待确认' && pending.refs.callRef === callId && pending.refs.person === person,
        '三项约定均已确认',
      );
    }
    return acceptance;
  }

  // 排班取消只影响未发生的待办；已发生的考勤与已结款项不受影响。
  cancelCall(callId) {
    const call = this.#get(this.calls, callId, '邀约');
    call.state = '已取消';
    call.cancelledAt = this.clock();
    const closed = this.#closePendingWhere(
      (pending) => pending.kind === '邀约待确认' && pending.refs.callRef === callId,
      '排班取消，仅关闭未发生的待办',
    );
    return { call, closedPending: closed.map((item) => item.id) };
  }

  // ---------- 实到工时 ----------

  #attendanceEvents(person) {
    return [...this.attendance.values()]
      .filter((record) => record.person === person && !record.supersededBy)
      .map((record) => ({ id: record.id, workRef: record.workRef, kind: record.kind, at: record.at }));
  }

  recordAttendance({ id, workRef, person, kind, signedAt }) {
    if (!ATTENDANCE_KINDS.includes(kind)) {
      throw new ServiceError(`考勤类型只能是：${ATTENDANCE_KINDS.join(' / ')}`, { code: '考勤类型无效' });
    }
    this.#get(this.calls, workRef, '邀约');
    if (!person) throw new ServiceError('考勤需要 person', { code: '字段缺失' });
    const at = toMinutes(signedAt);
    const recordId = id ?? this.#next('AT');
    if (this.attendance.has(recordId)) {
      throw new ServiceError(`考勤编号重复：${recordId}`, { code: '编号重复' });
    }
    const record = { id: recordId, workRef, person, kind, signedAt, at, supersededBy: null, createdAt: this.clock() };
    this.attendance.set(recordId, record);
    this.#syncAttendancePending(person);
    return record;
  }

  // 迟到的现场工时更正：核对已有签入签出；冲突或涉及已结算班次的，
  // 留作待办由现场制片签认，不直接改动。
  correctAttendance({ id, corrects = null, workRef, person, kind, signedAt, reason = null }) {
    if (!ATTENDANCE_KINDS.includes(kind)) {
      throw new ServiceError(`考勤类型只能是：${ATTENDANCE_KINDS.join(' / ')}`, { code: '考勤类型无效' });
    }
    this.#get(this.calls, workRef, '邀约');
    if (!person) throw new ServiceError('更正需要 person', { code: '字段缺失' });
    const at = toMinutes(signedAt);
    const correctionId = id ?? this.#next('CORR');
    const correction = { id: correctionId, corrects, workRef, kind, at };
    const anomalies = validateCorrection(this.#attendanceEvents(person), correction);
    const settled = [...this.payments.values()].some(
      (payment) => payment.person === person && payment.callRef === workRef,
    );
    if (anomalies.length || settled) {
      const note = anomalies.length
        ? `更正与已有签入签出冲突：${anomalies.map((a) => a.kind).join('、')}`
        : '更正涉及已结算班次，需现场制片签认';
      const item = this.#openPending(
        '工时更正待签认',
        '现场制片',
        { person, workRef, corrects },
        note,
        { ...correction, person, signedAt, reason },
      );
      return { applied: false, pendingId: item.id, anomalies };
    }
    const record = {
      id: correctionId,
      workRef,
      person,
      kind,
      signedAt,
      at,
      corrects,
      reason,
      supersededBy: null,
      createdAt: this.clock(),
    };
    this.attendance.set(correctionId, record);
    if (corrects) {
      this.#get(this.attendance, corrects, '考勤记录').supersededBy = correctionId;
    }
    this.#syncAttendancePending(person);
    return { applied: true, record };
  }

  #syncAttendancePending(person) {
    const { lines, anomalies } = reconcileEvents(this.#attendanceEvents(person));
    const issueCalls = new Set();
    for (const line of lines) {
      if (!line.unclosed.length) continue;
      issueCalls.add(line.callRef);
      const notes = line.unclosed.map((u) => `${u.type}自 ${toIso(u.startMinute)} 未闭合`);
      this.#openPending('考勤待补签', '现场制片', { person, callRef: line.callRef }, notes.join('；'));
    }
    for (const anomaly of anomalies) {
      issueCalls.add(anomaly.callRef);
      this.#openPending('考勤待补签', '现场制片', { person, callRef: anomaly.callRef }, `考勤异常：${anomaly.kind}（记录 ${anomaly.recordId}）`);
    }
    this.#closePendingWhere(
      (pending) => pending.kind === '考勤待补签' && pending.refs.person === person && !issueCalls.has(pending.refs.callRef),
      '考勤已补齐',
    );
  }

  // 同一场戏下一名演员的实到工时：按邀约分列，重叠区间只计酬一次。
  reconcile(scene, person) {
    const callIds = new Set(
      [...this.calls.values()].filter((call) => call.scene === scene).map((call) => call.id),
    );
    const events = this.#attendanceEvents(person).filter((event) => callIds.has(event.workRef));
    const { lines, anomalies } = reconcileEvents(events);
    return {
      scene,
      person,
      calls: lines.map((line) => ({
        callRef: line.callRef,
        workMinutes: line.workMinutes,
        waitingMinutes: line.waitingMinutes,
        payableMinutes: line.payableMinutes,
        overlapExcludedMinutes: line.overlapExcludedMinutes,
        segments: line.segments.map((s) => ({ type: s.type, start: toIso(s.startMinute), end: toIso(s.endMinute), minutes: s.minutes })),
        overlaps: line.overlaps.map((o) => ({ start: toIso(o.startMinute), end: toIso(o.endMinute), minutes: o.minutes, attributedTo: o.attributedTo })),
        unclosed: line.unclosed.map((u) => ({ type: u.type, start: toIso(u.startMinute), overlapWithPaidMinutes: u.overlapWithPaidMinutes })),
      })),
      anomalies,
    };
  }

  // ---------- 镜头与送版 ----------

  registerTake({ id, scene, appears = [], selectedSeconds = 0, state = '拍摄', replaces = null, references = [], shootOf = null }) {
    if (!id || !scene) throw new ServiceError('镜头需要 id 与 scene', { code: '字段缺失' });
    if (this.takes.has(id)) throw new ServiceError(`镜头编号重复：${id}`, { code: '编号重复' });
    if (shootOf) this.#get(this.calls, shootOf, '邀约');
    const take = { id, scene, appears: [...appears], selectedSeconds, state, replaces, references: [...references], shootOf, history: [] };
    this.takes.set(id, take);
    this.#recheckAllSubmissions();
    return take;
  }

  createSubmission({ id, usage, takes = [] }) {
    if (!id || !usage) throw new ServiceError('送版需要 id 与 usage', { code: '字段缺失' });
    if (this.submissions.has(id)) throw new ServiceError(`送版编号重复：${id}`, { code: '编号重复' });
    const submission = {
      id,
      usage,
      takes: [...takes],
      state: '草稿',
      createdAt: this.clock(),
      submittedAt: null,
      deliveredAt: null,
      distributor: null,
      history: [],
    };
    this.submissions.set(id, submission);
    return submission;
  }

  submitSubmission(id) {
    const submission = this.#get(this.submissions, id, '送版');
    if (submission.state !== '草稿') {
      throw new ServiceError(`送版状态不允许提交：${submission.state}`, { code: '状态不符' });
    }
    submission.state = '已送版';
    submission.submittedAt = this.clock();
    const missing = this.#recheckSubmission(submission);
    return { submission, missing };
  }

  // 补拍替换只作用于指定送版；仍在其他送版（如宣传片）里的原镜头不受影响。
  replaceTake(id, oldTake, newTake) {
    const submission = this.#get(this.submissions, id, '送版');
    const index = submission.takes.indexOf(oldTake);
    if (index === -1) {
      throw new ServiceError(`送版 ${id} 不含镜头 ${oldTake}`, { code: '镜头不符' });
    }
    this.#get(this.takes, newTake, '镜头');
    submission.takes[index] = newTake;
    submission.history.push({ at: this.clock(), change: '替换镜头', oldTake, newTake });
    const missing = this.#recheckSubmission(submission);
    return { submission, missing };
  }

  markDelivered(id, { distributor = null } = {}) {
    const submission = this.#get(this.submissions, id, '送版');
    if (submission.state === '停投') {
      throw new ServiceError('送版已停投，待换版确认后才能再次投递', { code: '已停投' });
    }
    if (submission.state !== '已送版') {
      throw new ServiceError(`送版状态不允许交付：${submission.state}`, { code: '状态不符' });
    }
    submission.state = '已交付外部';
    submission.distributor = distributor;
    submission.deliveredAt = this.clock();
    const missing = findMissing(submission, this.takes, this.consents);
    return { submission, missing };
  }

  // 稽核已交外部发行方的送版：仍有未授权画面则停止再次投递并记待换版。
  auditDelivered(id) {
    const submission = this.#get(this.submissions, id, '送版');
    if (submission.state !== '已交付外部' && submission.state !== '停投') {
      throw new ServiceError('只有已交付外部的送版需要稽核', { code: '状态不符' });
    }
    const missing = findMissing(submission, this.takes, this.consents);
    const unconsentedAtDelivery = findMissing(submission, this.takes, this.consents, { asOf: submission.deliveredAt });
    if (missing.length === 0) {
      return { submission, result: '授权齐全', unconsentedAtDelivery };
    }
    submission.state = '停投';
    const item = this.#openPending(
      '待换版',
      '发行方',
      { submissionId: submission.id, usage: submission.usage },
      `送版含未经授权的画面，停止再次投递，待 ${submission.distributor ?? '发行方'} 确认替换`,
    );
    return { submission, result: '停投待换版', missing, unconsentedAtDelivery, pendingId: item.id };
  }

  // 待换版的待办等对方确认替换后才关闭。
  confirmReplacement(id, { by = null } = {}) {
    const submission = this.#get(this.submissions, id, '送版');
    if (submission.state !== '停投') {
      throw new ServiceError(`送版不在停投状态：${submission.state}`, { code: '状态不符' });
    }
    const closed = this.#closePendingWhere(
      (pending) => pending.kind === '待换版' && pending.refs.submissionId === id,
      `发行方 ${by ?? '对方'} 确认替换`,
    );
    if (!closed.length) throw new ServiceError('没有待换版的待办', { code: '状态不符' });
    submission.state = '已换版';
    submission.history.push({ at: this.clock(), change: '发行方确认替换', by });
    return submission;
  }

  // 发行责任人查询：一份送版中哪些可公开辨认的表演者缺授权。
  missingAuthorizations(id) {
    const submission = this.#get(this.submissions, id, '送版');
    return findMissing(submission, this.takes, this.consents);
  }

  // 出演记录更正后，重核需要确认的用途和镜头。
  correctAppearance(takeId, appears) {
    const take = this.#get(this.takes, takeId, '镜头');
    if (!Array.isArray(appears)) {
      throw new ServiceError('appears 须为演员数组', { code: '字段缺失' });
    }
    take.history.push({ at: this.clock(), change: '出演更正', from: take.appears, to: [...appears] });
    take.appears = [...appears];
    const rechecked = this.#recheckAllSubmissions();
    return { take, rechecked };
  }

  // 演员后补同意：必须明确适用先前哪次拍摄（takes 或 shootOf）及哪个用途。
  grantConsent({ person, usage, takes = null, shootOf = null, agreementRef = null, note = null }) {
    if (!person || !usage) throw new ServiceError('授权需要 person 与 usage', { code: '字段缺失' });
    if (!takes?.length && !shootOf) {
      throw new ServiceError('后补同意须明确适用的拍摄（takes 或 shootOf）', { code: '授权范围缺失' });
    }
    if (takes) for (const takeId of takes) this.#get(this.takes, takeId, '镜头');
    if (shootOf) this.#get(this.calls, shootOf, '邀约');
    if (agreementRef) {
      const agreement = this.#get(this.agreements, agreementRef, '劳务约定');
      if (agreement.person !== person) {
        throw new ServiceError(`约定 ${agreementRef} 不属于 ${person}`, { code: '约定不符' });
      }
      if (!agreement.scope.includes(usage)) {
        throw new ServiceError(`约定 ${agreementRef} 的用途范围不含 ${usage}`, { code: '范围不符' });
      }
    }
    const consent = {
      id: this.#next('CON'),
      person,
      usage,
      takes: takes ? [...takes] : null,
      shootOf,
      agreementRef,
      source: '后补同意',
      note,
      createdAt: this.clock(),
    };
    this.consents.push(consent);
    this.#recheckAllSubmissions();
    return consent;
  }

  #recheckSubmission(submission) {
    if (submission.state === '草稿') return [];
    const missing = findMissing(submission, this.takes, this.consents);
    const openKeys = new Set(missing.map((m) => `${m.take}::${m.person ?? ''}`));
    this.#closePendingWhere(
      (pending) =>
        (pending.kind === '授权待确认' || pending.kind === '镜头清单待补') &&
        pending.refs.submissionId === submission.id &&
        !openKeys.has(`${pending.refs.take}::${pending.refs.person ?? ''}`),
      '重核后已解决',
    );
    for (const item of missing) {
      if (item.reason === '镜头未登记') {
        this.#openPending('镜头清单待补', '剪辑', { submissionId: submission.id, take: item.take, person: null }, `送版 ${submission.id} 引用了未登记的镜头 ${item.take}`);
      } else {
        this.#openPending('授权待确认', '演员', { submissionId: submission.id, take: item.take, person: item.person, usage: item.usage }, `${item.person} 在镜头 ${item.take} 的「${item.usage}」用途缺授权`);
      }
    }
    return missing;
  }

  #recheckAllSubmissions() {
    const out = [];
    for (const submission of this.submissions.values()) {
      const missing = this.#recheckSubmission(submission);
      if (missing.length) out.push({ submissionId: submission.id, missing });
    }
    return out;
  }

  // ---------- 结款 ----------

  // 另计使用费费率：取该演员约定了此用途的最新版本条款。
  usageRate(person, usage) {
    const revisions = [...this.agreements.values()]
      .filter((agreement) => agreement.person === person)
      .sort((a, b) => b.revision - a.revision);
    for (const agreement of revisions) {
      const rate = agreement.usageFeeCents?.[usage];
      if (rate != null) return rate;
    }
    return null;
  }

  // 按各发行用途实际采用的镜头和授权计算另计使用费。
  // 只计画面来自 callRef 这一轮拍摄的镜头，避免跨班次重复。
  usageFeesDue(person, callRef) {
    const due = new Map();
    for (const submission of this.submissions.values()) {
      if (!RELEASED_STATES.includes(submission.state)) continue;
      for (const takeId of submission.takes) {
        const take = this.takes.get(takeId);
        if (!take || !take.appears?.includes(person)) continue;
        if (!footageCallRefs(take, this.takes).has(callRef)) continue;
        const covered = this.consents.some(
          (consent) =>
            consent.person === person &&
            consent.usage === submission.usage &&
            consentCoversTake(consent, take, this.takes),
        );
        if (!covered) continue;
        const rate = this.usageRate(person, submission.usage);
        if (rate == null) continue;
        const entry = due.get(submission.usage) ?? { cents: rate, takes: new Set(), submissions: new Set() };
        entry.cents = Math.max(entry.cents, rate);
        entry.takes.add(takeId);
        entry.submissions.add(submission.id);
        due.set(submission.usage, entry);
      }
    }
    return due;
  }

  // 财务按有效工时和劳务约定付款；凭据保留到人和班次。
  settlePayment({ callRef, person }) {
    const call = this.#get(this.calls, callRef, '邀约');
    const acceptance = this.acceptances.get(`${callRef}::${person}`);
    if (!acceptance) {
      throw new ServiceError(`邀约未受理：${callRef} / ${person}`, { status: 404, code: '未受理' });
    }
    for (const payment of this.payments.values()) {
      if (payment.callRef === callRef && payment.person === person) {
        throw new ServiceError('该班次已结算，另计报酬变化请用差额调整', { code: '已结算' });
      }
    }
    const reconciliation = this.reconcile(call.scene, person);
    const line = reconciliation.calls.find((item) => item.callRef === callRef);
    if (!line || (!line.segments.length && !line.overlaps.length && !line.unclosed.length)) {
      throw new ServiceError('无出勤记录，不能结算', { code: '无出勤' });
    }
    if (line.unclosed.length) {
      throw new ServiceError(`考勤未闭合（${line.unclosed.map((u) => u.type).join('、')}），先补签再结算`, { code: '考勤未闭合' });
    }
    if (line.payableMinutes === 0) {
      throw new ServiceError('可计酬分钟为零（全部与他组重叠），不能重复结算', { code: '重复计酬' });
    }
    const agreement = this.#get(this.agreements, acceptance.agreementRef, '劳务约定');
    const shift = computeShiftPay(agreement, call.plannedMinutes, line.payableMinutes);
    const due = this.usageFeesDue(person, callRef);
    const usageFees = {};
    let usageFeeCents = 0;
    for (const [usage, info] of due) {
      usageFees[usage] = { cents: info.cents, takes: [...info.takes], submissions: [...info.submissions] };
      usageFeeCents += info.cents;
    }
    const payment = {
      id: this.#next('PAY'),
      person,
      callRef,
      agreementRef: agreement.id,
      revision: agreement.revision,
      payableMinutes: line.payableMinutes,
      plannedMinutes: call.plannedMinutes,
      minimumCents: shift.minimumCents,
      overtimeMinutes: shift.overtimeMinutes,
      overtimeCents: shift.overtimeCents,
      baseCents: shift.baseCents,
      usageFees,
      usageFeeCents,
      totalCents: shift.baseCents + usageFeeCents,
      settledAt: this.clock(),
    };
    this.payments.set(payment.id, payment);
    return payment;
  }

  // 换版或授权变化后重核另计报酬：对原付款解释差额，
  // 已发生的基础工时不追扣。
  refreshUsageFees(paymentId) {
    const payment = this.#get(this.payments, paymentId, '付款');
    const due = this.usageFeesDue(payment.person, payment.callRef);
    const effective = {};
    for (const [usage, info] of Object.entries(payment.usageFees)) effective[usage] = info.cents;
    for (const adjustment of this.adjustments.filter((item) => item.paymentId === paymentId)) {
      for (const [usage, detail] of Object.entries(adjustment.details)) effective[usage] = detail.to;
    }
    const dueMap = {};
    for (const [usage, info] of due) dueMap[usage] = info.cents;
    const usages = new Set([...Object.keys(effective), ...Object.keys(dueMap)]);
    const details = {};
    let delta = 0;
    for (const usage of usages) {
      const from = effective[usage] ?? 0;
      const to = dueMap[usage] ?? 0;
      if (from !== to) details[usage] = { from, to };
      delta += to - from;
    }
    if (delta === 0) return { payment, adjustment: null, due: dueMap };
    const adjustment = {
      id: this.#next('ADJ'),
      paymentId,
      deltaCents: delta,
      details,
      note: '换版或授权变化，对原付款解释差额；已发生的基础工时不追扣',
      createdAt: this.clock(),
    };
    this.adjustments.push(adjustment);
    return { payment, adjustment, due: dueMap };
  }

  // ---------- 角色视图 ----------

  // 演员按邀约查：实际工时、作品用途、应收。
  actorStatement(person, callRef) {
    const call = this.#get(this.calls, callRef, '邀约');
    const reconciliation = this.reconcile(call.scene, person);
    const line = reconciliation.calls.find((item) => item.callRef === callRef) ?? {
      callRef,
      workMinutes: 0,
      waitingMinutes: 0,
      payableMinutes: 0,
      overlapExcludedMinutes: 0,
      unclosed: [],
    };
    const usages = [];
    for (const submission of this.submissions.values()) {
      if (!RELEASED_STATES.includes(submission.state)) continue;
      for (const takeId of submission.takes) {
        const take = this.takes.get(takeId);
        if (!take || !take.appears?.includes(person)) continue;
        if (!footageCallRefs(take, this.takes).has(callRef)) continue;
        const covered = this.consents.some(
          (consent) =>
            consent.person === person &&
            consent.usage === submission.usage &&
            consentCoversTake(consent, take, this.takes),
        );
        usages.push({ usage: submission.usage, submissionId: submission.id, take: takeId, authorized: covered });
      }
    }
    const payments = [...this.payments.values()].filter((p) => p.person === person && p.callRef === callRef);
    const paymentIds = new Set(payments.map((p) => p.id));
    const adjustments = this.adjustments.filter((a) => paymentIds.has(a.paymentId));
    const totalCents =
      payments.reduce((sum, p) => sum + p.totalCents, 0) +
      adjustments.reduce((sum, a) => sum + a.deltaCents, 0);
    return {
      person,
      callRef,
      hours: {
        workMinutes: line.workMinutes,
        waitingMinutes: line.waitingMinutes,
        payableMinutes: line.payableMinutes,
        overlapExcludedMinutes: line.overlapExcludedMinutes,
        unclosed: line.unclosed,
      },
      usages,
      receivable: { payments, adjustments, totalCents },
    };
  }

  // 剪辑只可见素材授权处置，看不到计酬。
  footageDisposition(takeId) {
    const take = this.#get(this.takes, takeId, '镜头');
    const dispositions = [];
    for (const submission of this.submissions.values()) {
      if (!submission.takes.includes(takeId)) continue;
      for (const person of take.appears ?? []) {
        const covered = this.consents.some(
          (consent) =>
            consent.person === person &&
            consent.usage === submission.usage &&
            consentCoversTake(consent, take, this.takes),
        );
        dispositions.push({
          usage: submission.usage,
          submissionId: submission.id,
          submissionState: submission.state,
          person,
          disposition: covered ? '已授权' : '缺授权',
        });
      }
    }
    return {
      take: {
        id: take.id,
        scene: take.scene,
        appears: take.appears,
        state: take.state,
        shootOf: take.shootOf,
        references: take.references,
      },
      dispositions,
    };
  }

  // 制片主管定位待办：按等待对象（演员/剪辑/发行方/现场制片）分组。
  pendingBoard(waitingOn = null) {
    const board = {};
    for (const item of this.pending.values()) {
      if (item.status !== '待处理') continue;
      if (waitingOn && item.waitingOn !== waitingOn) continue;
      (board[item.waitingOn] ??= []).push({
        id: item.id,
        kind: item.kind,
        refs: item.refs,
        note: item.note,
        createdAt: item.createdAt,
      });
    }
    return board;
  }

  // 现场制片签认工时更正，或关闭其他待办。
  resolvePending(id, { decision, by = null, note = null } = {}) {
    const item = this.#get(this.pending, id, '待办');
    if (item.status !== '待处理') {
      throw new ServiceError(`待办已关闭：${id}`, { code: '状态不符' });
    }
    if (item.kind === '工时更正待签认' && decision === '批准') {
      const hold = item.hold;
      const anomalies = validateCorrection(this.#attendanceEvents(hold.person), hold);
      if (anomalies.length) {
        throw new ServiceError(`更正仍与已有签入签出冲突：${anomalies.map((a) => a.kind).join('、')}`, { code: '更正冲突' });
      }
      const record = {
        id: hold.id,
        workRef: hold.workRef,
        person: hold.person,
        kind: hold.kind,
        signedAt: hold.signedAt,
        at: hold.at,
        corrects: hold.corrects,
        reason: hold.reason ?? null,
        supersededBy: null,
        createdAt: this.clock(),
      };
      this.attendance.set(record.id, record);
      if (hold.corrects) {
        this.#get(this.attendance, hold.corrects, '考勤记录').supersededBy = record.id;
      }
      this.#syncAttendancePending(hold.person);
    }
    item.status = '已关闭';
    item.closedAt = this.clock();
    item.resolvedBy = by;
    if (note) item.note = `${item.note}｜${note}`;
    return item;
  }
}
