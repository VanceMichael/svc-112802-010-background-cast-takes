import assert from 'node:assert/strict';
import { test } from 'node:test';
import { seeded } from './helpers.mjs';

test('重叠区间以现场实际确认区分，同一分钟不计酬两遍', async () => {
  const { service } = await seeded();
  const reconciliation = service.reconcile('office-7', 'CAST-7');
  const callA = reconciliation.calls.find((line) => line.callRef === 'CALL-A');
  const callB = reconciliation.calls.find((line) => line.callRef === 'CALL-B');
  // 原组：签入 18:20 到签出 01:20，含加班
  assert.equal(callA.workMinutes, 420);
  assert.equal(callA.payableMinutes, 420);
  // 新组 00:10 起等候，与 CALL-A 已计酬区间重叠 70 分钟，未闭合
  assert.equal(callB.payableMinutes, 0);
  assert.equal(callB.unclosed.length, 1);
  assert.equal(callB.unclosed[0].overlapWithPaidMinutes, 70);
  const total = reconciliation.calls.reduce((sum, line) => sum + line.payableMinutes, 0);
  assert.equal(total, 420);
});

test('补签后等候计酬，重叠部分仍归属原组加班', async () => {
  const { service } = await seeded();
  const result = service.correctAttendance({
    corrects: null,
    workRef: 'CALL-B',
    person: 'CAST-7',
    kind: '签出',
    signedAt: '2026-12-06T02:00+08:00',
    reason: '现场补签',
  });
  assert.equal(result.applied, true);
  const reconciliation = service.reconcile('office-7', 'CAST-7');
  const callB = reconciliation.calls.find((line) => line.callRef === 'CALL-B');
  assert.equal(callB.waitingMinutes, 40);
  assert.equal(callB.payableMinutes, 40);
  assert.equal(callB.overlapExcludedMinutes, 70);
  assert.equal(callB.overlaps[0].attributedTo.callRef, 'CALL-A');
  assert.equal(callB.overlaps[0].attributedTo.type, '工作');
});

test('更正与已有签入签出冲突时留现场制片签认，驳回后记录不变', async () => {
  const { service } = await seeded();
  const result = service.correctAttendance({
    corrects: 'AT-9',
    workRef: 'CALL-A',
    person: 'CAST-7',
    kind: '签出',
    signedAt: '2026-12-05T17:00+08:00',
    reason: '试图把签出改到签入之前',
  });
  assert.equal(result.applied, false);
  assert.ok(result.anomalies.length > 0);
  const board = service.pendingBoard('现场制片');
  const held = board['现场制片'].find((item) => item.kind === '工时更正待签认');
  assert.ok(held);
  service.resolvePending(held.id, { decision: '驳回', by: '现场制片' });
  const reconciliation = service.reconcile('office-7', 'CAST-7');
  assert.equal(reconciliation.calls.find((line) => line.callRef === 'CALL-A').payableMinutes, 420);
});

test('已结算班次的更正需现场制片签认，批准后生效且不改原付款', async () => {
  const { service } = await seeded();
  const payment = service.settlePayment({ callRef: 'CALL-A', person: 'CAST-7' });
  assert.equal(payment.baseCents, 30060);
  const result = service.correctAttendance({
    corrects: 'AT-9',
    workRef: 'CALL-A',
    person: 'CAST-7',
    kind: '签出',
    signedAt: '2026-12-06T00:30+08:00',
    reason: '核对后改签出',
  });
  assert.equal(result.applied, false);
  const board = service.pendingBoard('现场制片');
  const held = board['现场制片'].find((item) => item.kind === '工时更正待签认');
  service.resolvePending(held.id, { decision: '批准', by: '现场制片' });
  const reconciliation = service.reconcile('office-7', 'CAST-7');
  assert.equal(reconciliation.calls.find((line) => line.callRef === 'CALL-A').payableMinutes, 370);
  // 已支付的劳务凭据保留到人和班次，不随更正改写
  assert.equal(service.payments.get(payment.id).baseCents, 30060);
});

test('取消排班只影响未发生的待办', async () => {
  const { service } = await seeded();
  const before = service.pendingBoard('演员');
  assert.ok(before['演员'].some((item) => item.kind === '邀约待确认' && item.refs.callRef === 'CALL-B'));
  const { closedPending } = service.cancelCall('CALL-B');
  assert.ok(closedPending.length >= 1);
  const after = service.pendingBoard('演员');
  assert.ok(!after['演员']?.some((item) => item.kind === '邀约待确认' && item.refs.callRef === 'CALL-B'));
  // 已发生的考勤记录保留
  const reconciliation = service.reconcile('office-7', 'CAST-7');
  assert.ok(reconciliation.calls.find((line) => line.callRef === 'CALL-B'));
  // 关于已发生事实的考勤待办不随取消关闭
  const board = service.pendingBoard('现场制片');
  assert.ok(board['现场制片'].some((item) => item.kind === '考勤待补签'));
});

test('演员可分别确认工作日期、计酬约定和影像范围', async () => {
  const { service } = await seeded();
  service.issueCall({ id: 'CALL-C', scene: 'office-7', workDate: '2026-12-08', dayClass: '补拍', plannedMinutes: 60, group: 'agent-p', imageScope: ['电视剧'] });
  service.acceptCall('CALL-C', 'CAST-7', { agreementRef: 'AG-1' });
  assert.ok(service.pendingBoard('演员')['演员'].some((item) => item.kind === '邀约待确认' && item.refs.callRef === 'CALL-C'));
  service.confirmCallItem('CALL-C', 'CAST-7', 'workDate');
  service.confirmCallItem('CALL-C', 'CAST-7', 'payTerms');
  // 三项未齐，待办仍在
  assert.ok(service.pendingBoard('演员')['演员'].some((item) => item.kind === '邀约待确认' && item.refs.callRef === 'CALL-C'));
  service.confirmCallItem('CALL-C', 'CAST-7', 'imageScope');
  assert.ok(!service.pendingBoard('演员')['演员']?.some((item) => item.kind === '邀约待确认' && item.refs.callRef === 'CALL-C'));
  // 影像范围确认生成该轮拍摄的授权
  assert.ok(service.consents.some((c) => c.person === 'CAST-7' && c.shootOf === 'CALL-C' && c.usage === '电视剧'));
});
