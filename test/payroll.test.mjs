import assert from 'node:assert/strict';
import { test } from 'node:test';
import { seeded } from './helpers.mjs';

test('按有效工时和劳务约定付款：驻场保底加加班', async () => {
  const { service } = await seeded();
  const payment = service.settlePayment({ callRef: 'CALL-A', person: 'CAST-7' });
  assert.equal(payment.payableMinutes, 420);
  assert.equal(payment.minimumCents, 18000);
  assert.equal(payment.overtimeMinutes, 180);
  assert.equal(payment.overtimeCents, 180 * 67);
  assert.equal(payment.baseCents, 30060);
  // SUB-P 已送版但 CAST-7 宣传片未授权，不计使用费
  assert.equal(payment.usageFeeCents, 0);
  assert.equal(payment.totalCents, 30060);
  // 凭据保留到人和班次
  assert.equal(payment.person, 'CAST-7');
  assert.equal(payment.callRef, 'CALL-A');
});

test('使用费按各发行用途实际采用的镜头和授权分别计算', async () => {
  const { service } = await seeded();
  service.createSubmission({ id: 'SUB-F', usage: '电视剧', takes: ['TK-7'] });
  service.submitSubmission('SUB-F');
  service.markDelivered('SUB-F', { distributor: 'dist-1' });
  const payment = service.settlePayment({ callRef: 'CALL-A', person: 'CAST-7' });
  assert.equal(payment.usageFees['电视剧'].cents, 2600);
  assert.equal(payment.totalCents, 30060 + 2600);
  // 宣传片获后补同意后重核，对原付款解释差额
  service.grantConsent({ person: 'CAST-7', usage: '宣传片', takes: ['TK-8'], agreementRef: 'AG-1r' });
  const { adjustment } = service.refreshUsageFees(payment.id);
  assert.equal(adjustment.deltaCents, 4100);
  assert.deepEqual(adjustment.details, { 宣传片: { from: 0, to: 4100 } });
});

test('换版不追扣已发生的基础工时，另计报酬变化对原付款解释差额', async () => {
  const { service } = await seeded();
  service.createSubmission({ id: 'SUB-F', usage: '电视剧', takes: ['TK-7'] });
  service.submitSubmission('SUB-F');
  service.markDelivered('SUB-F', { distributor: 'dist-1' });
  const payment = service.settlePayment({ callRef: 'CALL-A', person: 'CAST-7' });
  service.replaceTake('SUB-F', 'TK-7', 'TK-7R');
  const { adjustment } = service.refreshUsageFees(payment.id);
  assert.equal(adjustment.deltaCents, -2600);
  assert.equal(adjustment.paymentId, payment.id);
  assert.match(adjustment.note, /不追扣/);
  // 基础工时部分不变
  assert.equal(service.payments.get(payment.id).baseCents, 30060);
  // 再次重核不重复产生差额
  const again = service.refreshUsageFees(payment.id);
  assert.equal(again.adjustment, null);
});

test('同一班次不能重复结算', async () => {
  const { service } = await seeded();
  service.settlePayment({ callRef: 'CALL-A', person: 'CAST-7' });
  assert.throws(() => service.settlePayment({ callRef: 'CALL-A', person: 'CAST-7' }), /已结算/);
});

test('考勤未闭合不能结算；补签后到场等候未入镜仍按约定计费', async () => {
  const { service } = await seeded();
  assert.throws(() => service.settlePayment({ callRef: 'CALL-B', person: 'CAST-7' }), /未闭合/);
  service.correctAttendance({
    corrects: null,
    workRef: 'CALL-B',
    person: 'CAST-7',
    kind: '签出',
    signedAt: '2026-12-06T02:00+08:00',
  });
  // CAST-7 没进补拍镜头，但等候仍计酬
  assert.ok(!service.takes.get('TK-7R').appears.includes('CAST-7'));
  const payment = service.settlePayment({ callRef: 'CALL-B', person: 'CAST-7' });
  assert.equal(payment.payableMinutes, 40);
  assert.equal(payment.overtimeMinutes, 0);
  assert.equal(payment.totalCents, 18000);
});

test('不能仅凭两个邀约把同一个已计酬的分钟算两遍', async () => {
  const { service } = await seeded();
  service.issueCall({ id: 'CALL-C', scene: 'office-7', workDate: '2026-12-05', dayClass: '夜班', plannedMinutes: 120, group: 'agent-q', imageScope: [] });
  service.acceptCall('CALL-C', 'CAST-7', { agreementRef: 'AG-1' });
  service.recordAttendance({ id: 'AT-C1', workRef: 'CALL-C', person: 'CAST-7', kind: '签入', signedAt: '2026-12-05T20:00+08:00' });
  service.recordAttendance({ id: 'AT-C2', workRef: 'CALL-C', person: 'CAST-7', kind: '签出', signedAt: '2026-12-05T22:00+08:00' });
  // CALL-C 的区间完全落在 CALL-A 已计酬区间内
  const reconciliation = service.reconcile('office-7', 'CAST-7');
  const callC = reconciliation.calls.find((line) => line.callRef === 'CALL-C');
  assert.equal(callC.payableMinutes, 0);
  assert.equal(callC.overlapExcludedMinutes, 120);
  assert.throws(() => service.settlePayment({ callRef: 'CALL-C', person: 'CAST-7' }), /重复计酬|可计酬分钟为零/);
});
