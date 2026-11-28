import assert from 'node:assert/strict';
import { test } from 'node:test';
import { seeded } from './helpers.mjs';

test('发行责任人查出送版中缺授权的可辨认表演者', async () => {
  const { service } = await seeded();
  const missing = service.missingAuthorizations('SUB-P');
  assert.deepEqual(missing, [{ take: 'TK-P', person: 'CAST-7', usage: '宣传片', reason: '缺授权' }]);
  // 正片送版：TK-7 的两人都已有电视剧授权
  service.createSubmission({ id: 'SUB-F', usage: '电视剧', takes: ['TK-7'] });
  const { missing: featureMissing } = service.submitSubmission('SUB-F');
  assert.deepEqual(featureMissing, []);
});

test('补拍只替换正片，不能拿新演员授权顶替仍在宣传片里的原演员', async () => {
  const { service } = await seeded();
  service.createSubmission({ id: 'SUB-F', usage: '电视剧', takes: ['TK-7'] });
  service.submitSubmission('SUB-F');
  service.replaceTake('SUB-F', 'TK-7', 'TK-7R');
  // 正片换版后 CAST-7 已不在正片，但宣传片仍用其画面
  const missing = service.missingAuthorizations('SUB-P');
  assert.equal(missing.length, 1);
  assert.equal(missing[0].person, 'CAST-7');
  assert.equal(missing[0].usage, '宣传片');
  // 补拍镜头 TK-7R 里只有 CAST-8，其授权不解决 CAST-7 的缺口
  const featureMissing = service.missingAuthorizations('SUB-F');
  assert.deepEqual(featureMissing, []);
});

test('最近签的条款不自动为另一轮拍摄或另种用途开绿灯', async () => {
  const { service } = await seeded();
  // AG-1r（含宣传片）已登记，但未指明适用拍摄，SUB-P 仍缺授权
  assert.equal(service.missingAuthorizations('SUB-P').length, 1);
  // 后补同意明确限 TK-8 这次拍摄、宣传片这个用途
  service.grantConsent({ person: 'CAST-7', usage: '宣传片', takes: ['TK-8'], agreementRef: 'AG-1r' });
  assert.equal(service.missingAuthorizations('SUB-P').length, 0);
  // 同一同意不为另一轮拍摄开绿灯：补拍的新镜头仍缺授权
  service.registerTake({ id: 'TK-9', scene: 'office-7', appears: ['CAST-7'], selectedSeconds: 4, state: '拍摄', shootOf: 'CALL-B' });
  service.createSubmission({ id: 'SUB-P2', usage: '宣传片', takes: ['TK-9'] });
  const { missing } = service.submitSubmission('SUB-P2');
  assert.equal(missing.length, 1);
  assert.equal(missing[0].take, 'TK-9');
  assert.equal(missing[0].person, 'CAST-7');
});

test('出演记录更正后重核需要确认的用途和镜头', async () => {
  const { service } = await seeded();
  service.correctAppearance('TK-P', ['CAST-7', 'CAST-9']);
  let missing = service.missingAuthorizations('SUB-P');
  assert.deepEqual(missing.map((item) => item.person).sort(), ['CAST-7', 'CAST-9']);
  service.correctAppearance('TK-P', ['CAST-7']);
  missing = service.missingAuthorizations('SUB-P');
  assert.deepEqual(missing.map((item) => item.person), ['CAST-7']);
});

test('已交外部的送版发现当时未经同意：停投、记待换版、对方确认后关闭', async () => {
  const { service } = await seeded();
  service.markDelivered('SUB-P', { distributor: 'dist-2' });
  const audit = service.auditDelivered('SUB-P');
  assert.equal(audit.result, '停投待换版');
  assert.equal(audit.submission.state, '停投');
  assert.equal(audit.unconsentedAtDelivery.length, 1);
  // 停止再次投递
  assert.throws(() => service.markDelivered('SUB-P', { distributor: 'dist-2' }), /停投/);
  const board = service.pendingBoard('发行方');
  assert.ok(board['发行方'].some((item) => item.kind === '待换版' && item.refs.usage === '宣传片'));
  // 对方确认替换后才关闭待办
  service.confirmReplacement('SUB-P', { by: 'dist-2' });
  assert.equal(service.submissions.get('SUB-P').state, '已换版');
  assert.equal(service.pendingBoard('发行方')['发行方'], undefined);
});

test('稽核前补齐后补同意则不停投，但仍记录交付当时未授权', async () => {
  const { service, clock } = await seeded();
  service.markDelivered('SUB-P', { distributor: 'dist-2' });
  clock.set('2026-12-08T00:00:00.000Z');
  service.grantConsent({ person: 'CAST-7', usage: '宣传片', takes: ['TK-8'], agreementRef: 'AG-1r' });
  const audit = service.auditDelivered('SUB-P');
  assert.equal(audit.result, '授权齐全');
  assert.equal(audit.submission.state, '已交付外部');
  assert.equal(audit.unconsentedAtDelivery.length, 1);
  assert.equal(audit.unconsentedAtDelivery[0].person, 'CAST-7');
});

test('送版引用未登记镜头时等待剪辑补清单', async () => {
  const { service } = await seeded();
  service.createSubmission({ id: 'SUB-X', usage: '电视剧', takes: ['TK-UNKNOWN'] });
  service.submitSubmission('SUB-X');
  const board = service.pendingBoard('剪辑');
  assert.ok(board['剪辑'].some((item) => item.kind === '镜头清单待补' && item.refs.take === 'TK-UNKNOWN'));
  service.registerTake({ id: 'TK-UNKNOWN', scene: 'office-7', appears: [], shootOf: 'CALL-A' });
  assert.equal(service.pendingBoard('剪辑')['剪辑'], undefined);
});
