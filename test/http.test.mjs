import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createApp } from '../lib/server.mjs';
import { ProductionService } from '../lib/service.mjs';
import { seedService } from '../lib/seed.mjs';

async function withServer(run) {
  const service = await seedService(new ProductionService());
  const app = createApp(service);
  await new Promise((resolve) => app.listen(0, '127.0.0.1', resolve));
  const { port } = app.address();
  const base = `http://127.0.0.1:${port}`;
  const req = async (path, { method = 'GET', body } = {}) => {
    const res = await fetch(base + path, {
      method,
      headers: body ? { 'content-type': 'application/json' } : undefined,
      body: body ? JSON.stringify(body) : undefined,
    });
    return { status: res.status, data: await res.json() };
  };
  try {
    await run(base, req);
  } finally {
    app.close();
  }
}

test('HTTP：健康检查、待办、缺授权与工时核对', async () => {
  await withServer(async (base, req) => {
    const health = await req('/health');
    assert.equal(health.status, 200);
    assert.equal(health.data.ok, true);

    const pending = await req('/pending');
    assert.ok(pending.data['演员']);
    assert.ok(pending.data['现场制片']);

    const missing = await req('/submissions/SUB-P/missing-authorizations');
    assert.equal(missing.data[0].person, 'CAST-7');

    const reconciliation = await req('/scenes/office-7/people/CAST-7/reconciliation');
    const callA = reconciliation.data.calls.find((line) => line.callRef === 'CALL-A');
    assert.equal(callA.payableMinutes, 420);

    const statement = await req('/people/CAST-7/statement?callRef=CALL-A');
    assert.equal(statement.data.hours.payableMinutes, 420);
  });
});

test('HTTP：结算、重复结算与错误状态', async () => {
  await withServer(async (base, req) => {
    const pay = await req('/payments', { method: 'POST', body: { callRef: 'CALL-A', person: 'CAST-7' } });
    assert.equal(pay.status, 200);
    assert.equal(pay.data.totalCents, 30060);

    const duplicate = await req('/payments', { method: 'POST', body: { callRef: 'CALL-A', person: 'CAST-7' } });
    assert.equal(duplicate.status, 400);
    assert.match(duplicate.data.error, /已结算/);

    const notFound = await req('/nope');
    assert.equal(notFound.status, 404);

    const badJson = await fetch(base + '/calls', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '{bad',
    });
    assert.equal(badJson.status, 400);
  });
});

test('HTTP：送版稽核到后补同意的完整流转', async () => {
  await withServer(async (base, req) => {
    await req('/submissions/SUB-P/deliver', { method: 'POST', body: { distributor: 'dist-2' } });
    const audit = await req('/submissions/SUB-P/audit', { method: 'POST', body: {} });
    assert.equal(audit.data.result, '停投待换版');

    const redeliver = await req('/submissions/SUB-P/deliver', { method: 'POST', body: { distributor: 'dist-2' } });
    assert.equal(redeliver.status, 400);

    await req('/consents', { method: 'POST', body: { person: 'CAST-7', usage: '宣传片', takes: ['TK-8'], agreementRef: 'AG-1r' } });
    const missing = await req('/submissions/SUB-P/missing-authorizations');
    assert.deepEqual(missing.data, []);

    const confirm = await req('/submissions/SUB-P/confirm-replacement', { method: 'POST', body: { by: 'dist-2' } });
    assert.equal(confirm.data.state, '已换版');
    const board = await req('/pending?waitingOn=发行方');
    assert.deepEqual(board.data, {});
  });
});
