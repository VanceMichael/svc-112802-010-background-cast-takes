import assert from 'node:assert/strict';
import { test } from 'node:test';
import { seeded } from './helpers.mjs';

test('演员按邀约查实际工时、作品用途和应收', async () => {
  const { service } = await seeded();
  service.createSubmission({ id: 'SUB-F', usage: '电视剧', takes: ['TK-7'] });
  service.submitSubmission('SUB-F');
  service.markDelivered('SUB-F', { distributor: 'dist-1' });
  service.settlePayment({ callRef: 'CALL-A', person: 'CAST-7' });
  const statement = service.actorStatement('CAST-7', 'CALL-A');
  assert.equal(statement.person, 'CAST-7');
  assert.equal(statement.callRef, 'CALL-A');
  assert.equal(statement.hours.payableMinutes, 420);
  assert.ok(statement.usages.some((u) => u.usage === '电视剧' && u.authorized));
  assert.ok(statement.usages.some((u) => u.usage === '宣传片' && !u.authorized));
  assert.equal(statement.receivable.payments.length, 1);
  assert.equal(statement.receivable.totalCents, 30060 + 2600);
});

test('剪辑只可见素材授权处置，看不到计酬', async () => {
  const { service } = await seeded();
  const view = service.footageDisposition('TK-P');
  assert.equal(view.take.id, 'TK-P');
  assert.equal(view.dispositions.length, 1);
  assert.equal(view.dispositions[0].person, 'CAST-7');
  assert.equal(view.dispositions[0].disposition, '缺授权');
  assert.ok(!/Cents|payment|应收|计酬/.test(JSON.stringify(view)));
});

test('制片主管按等待对象定位待办', async () => {
  const { service } = await seeded();
  const board = service.pendingBoard();
  assert.ok(board['演员'].some((item) => item.kind === '邀约待确认'));
  assert.ok(board['演员'].some((item) => item.kind === '授权待确认'));
  assert.ok(board['现场制片'].some((item) => item.kind === '考勤待补签'));
  service.markDelivered('SUB-P', { distributor: 'dist-2' });
  service.auditDelivered('SUB-P');
  assert.ok(service.pendingBoard()['发行方'].some((item) => item.kind === '待换版'));
  // 按等待对象过滤
  const onlyDistributor = service.pendingBoard('发行方');
  assert.deepEqual(Object.keys(onlyDistributor), ['发行方']);
});

test('授权补齐后授权待确认自动关闭', async () => {
  const { service } = await seeded();
  assert.ok(service.pendingBoard('演员')['演员'].some((item) => item.kind === '授权待确认'));
  service.grantConsent({ person: 'CAST-7', usage: '宣传片', takes: ['TK-8'], agreementRef: 'AG-1r' });
  assert.ok(!service.pendingBoard('演员')['演员']?.some((item) => item.kind === '授权待确认'));
});
