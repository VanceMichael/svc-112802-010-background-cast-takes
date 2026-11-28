// 全流程演练：招募确认 → 工时核对 → 送版授权 → 交付稽核 → 结款与差额。
import { ProductionService } from './service.mjs';
import { seedService } from './seed.mjs';

const service = await seedService(new ProductionService());
const show = (title, data) => {
  console.log(`\n=== ${title} ===`);
  console.log(JSON.stringify(data, null, 2));
};

show('1 制片主管看待办（按等待对象分组）', service.pendingBoard());
show('2 核对 CAST-7 在 office-7 的实到工时（重叠只计一次）', service.reconcile('office-7', 'CAST-7'));

service.createSubmission({ id: 'SUB-F', usage: '电视剧', takes: ['TK-7'] });
show('3 剪辑送正片 SUB-F（TK-7：CAST-7、CAST-8）', service.submitSubmission('SUB-F'));
show('4 正片交付外部发行方', service.markDelivered('SUB-F', { distributor: 'dist-1' }));
const payA = service.settlePayment({ callRef: 'CALL-A', person: 'CAST-7' });
show('5 财务结 CAST-7 的 CALL-A 班次（保底+加班+电视剧使用费）', payA);

show('6 补拍替换正片镜头 TK-7 → TK-7R（只影响正片送版）', service.replaceTake('SUB-F', 'TK-7', 'TK-7R'));
show('7 换版后重核另计报酬（不追扣基础工时）', service.refreshUsageFees(payA.id));

show('8 宣传片 SUB-P 交付外部发行方', service.markDelivered('SUB-P', { distributor: 'dist-2' }));
show('9 稽核发现当时未经授权 → 停投并记待换版', service.auditDelivered('SUB-P'));

show('10 CAST-7 后补同意（限 TK-8 拍摄、宣传片用途）', service.grantConsent({
  person: 'CAST-7',
  usage: '宣传片',
  takes: ['TK-8'],
  agreementRef: 'AG-1r',
  note: '后补同意：仅适用 TK-8 拍摄的宣传片用途',
}));
show('11 发行责任人复查 SUB-P 缺授权（已补齐）', service.missingAuthorizations('SUB-P'));
show('12 发行方确认替换后关闭待办', service.confirmReplacement('SUB-P', { by: 'dist-2' }));
show('13 重核另计报酬（宣传片使用费入账）', service.refreshUsageFees(payA.id));

show('14 现场补签 CALL-B 签出（迟到的工时更正）', service.correctAttendance({
  corrects: null,
  workRef: 'CALL-B',
  person: 'CAST-7',
  kind: '签出',
  signedAt: '2026-12-06T02:00+08:00',
  reason: '现场制片补签',
}));
show('15 补签后工时（CALL-B 等候只计未重叠部分）', service.reconcile('office-7', 'CAST-7'));
const payB = service.settlePayment({ callRef: 'CALL-B', person: 'CAST-7' });
show('16 结 CALL-B 班次（到场等候未入镜仍按约定计费）', payB);

show('17 演员按邀约查单（工时、用途、应收）', service.actorStatement('CAST-7', 'CALL-A'));
show('18 剪辑只看素材授权处置', service.footageDisposition('TK-P'));
show('19 制片主管收尾看待办', service.pendingBoard());
