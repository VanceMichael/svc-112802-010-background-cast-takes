// 制片服务的 HTTP 接口（仅 Node 标准库）。
// 演示未做身份鉴别；各角色应只使用对应视图端点（见 docs/service.md）。

import { createServer } from 'node:http';
import { pathToFileURL } from 'node:url';
import { ProductionService, ServiceError } from './service.mjs';
import { seedService } from './seed.mjs';

const routes = [
  ['GET', ['health'], (service) => ({ ok: true, now: service.clock() })],
  // 招募
  ['POST', ['calls'], (service, body) => service.issueCall(body)],
  ['POST', ['calls', ':id', 'accept'], (service, body, p) => service.acceptCall(p.id, body.person, body)],
  ['POST', ['calls', ':id', 'confirm'], (service, body, p) => service.confirmCallItem(p.id, body.person, body.item)],
  ['POST', ['calls', ':id', 'cancel'], (service, body, p) => service.cancelCall(p.id)],
  // 实到工时
  ['POST', ['attendance'], (service, body) => service.recordAttendance(body)],
  ['POST', ['attendance', 'corrections'], (service, body) => service.correctAttendance(body)],
  ['GET', ['scenes', ':scene', 'people', ':person', 'reconciliation'], (service, body, p) => service.reconcile(p.scene, p.person)],
  // 镜头与送版
  ['POST', ['takes'], (service, body) => service.registerTake(body)],
  ['POST', ['takes', ':id', 'appearance'], (service, body, p) => service.correctAppearance(p.id, body.appears)],
  ['GET', ['takes', ':id', 'disposition'], (service, body, p) => service.footageDisposition(p.id)],
  ['POST', ['submissions'], (service, body) => service.createSubmission(body)],
  ['POST', ['submissions', ':id', 'submit'], (service, body, p) => service.submitSubmission(p.id)],
  ['POST', ['submissions', ':id', 'replace'], (service, body, p) => service.replaceTake(p.id, body.oldTake, body.newTake)],
  ['POST', ['submissions', ':id', 'deliver'], (service, body, p) => service.markDelivered(p.id, body)],
  ['POST', ['submissions', ':id', 'audit'], (service, body, p) => service.auditDelivered(p.id)],
  ['POST', ['submissions', ':id', 'confirm-replacement'], (service, body, p) => service.confirmReplacement(p.id, body)],
  ['GET', ['submissions', ':id', 'missing-authorizations'], (service, body, p) => service.missingAuthorizations(p.id)],
  // 授权
  ['POST', ['consents'], (service, body) => service.grantConsent(body)],
  // 结款
  ['POST', ['payments'], (service, body) => service.settlePayment(body)],
  ['POST', ['payments', ':id', 'refresh'], (service, body, p) => service.refreshUsageFees(p.id)],
  // 角色视图与待办
  ['GET', ['people', ':person', 'statement'], (service, body, p, query) => service.actorStatement(p.person, query.get('callRef'))],
  ['GET', ['pending'], (service, body, p, query) => service.pendingBoard(query.get('waitingOn'))],
  ['POST', ['pending', ':id', 'resolve'], (service, body, p) => service.resolvePending(p.id, body)],
];

function match(pattern, segments) {
  if (pattern.length !== segments.length) return null;
  const params = {};
  for (let i = 0; i < pattern.length; i += 1) {
    if (pattern[i].startsWith(':')) params[pattern[i].slice(1)] = segments[i];
    else if (pattern[i] !== segments[i]) return null;
  }
  return params;
}

async function readBody(req) {
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  const text = Buffer.concat(chunks).toString('utf8');
  if (!text.trim()) return {};
  try {
    return JSON.parse(text);
  } catch {
    throw new ServiceError('请求体须为 JSON', { status: 400, code: '请求格式' });
  }
}

export function createApp(service) {
  return createServer(async (req, res) => {
    const send = (status, data) => {
      res.writeHead(status, { 'content-type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify(data, null, 2));
    };
    try {
      const url = new URL(req.url ?? '/', 'http://localhost');
      const segments = url.pathname.split('/').filter(Boolean).map(decodeURIComponent);
      const body = req.method === 'GET' ? {} : await readBody(req);
      for (const [method, pattern, handler] of routes) {
        if (method !== req.method) continue;
        const params = match(pattern, segments);
        if (!params) continue;
        send(200, handler(service, body, params, url.searchParams) ?? { ok: true });
        return;
      }
      send(404, { error: `没有此路径：${req.method} ${url.pathname}`, code: '路径不存在' });
    } catch (error) {
      send(error.status ?? 500, { error: error.message, code: error.code ?? '内部错误' });
    }
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const service = await seedService(new ProductionService());
  const port = Number(process.env.PORT ?? 8080);
  createApp(service).listen(port, () => {
    console.log(`制片服务已启动：http://localhost:${port}（演示数据已载入）`);
  });
}
