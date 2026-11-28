// 用 fixtures/ 的来源资料装配演示场景。
// 来源资料缺少的字段（工作日期、影像范围、拍摄轮次归属）按演练设定补充，
// 只用于本地演示，不改动来源文件。

import { readRecords } from './records.mjs';

const CALL_EXTRA = {
  'CALL-A': { workDate: '2026-12-05', imageScope: ['电视剧'] },
  'CALL-B': { workDate: '2026-12-06', imageScope: ['电视剧'] },
};

// 镜头属于哪一轮拍摄：TK-7、TK-8 为正拍（CALL-A），TK-7R 为补拍（CALL-B）。
// TK-P 是宣传片送版镜头，画面来自 references 的 TK-8。
const SHOOT_OF = { 'TK-7': 'CALL-A', 'TK-8': 'CALL-A', 'TK-7R': 'CALL-B' };

// 受理与逐项确认：CAST-7 对补拍邀约 CALL-B 尚未确认影像使用范围。
const ACCEPTANCES = [
  { callRef: 'CALL-A', person: 'CAST-7', agreementRef: 'AG-1', confirm: ['workDate', 'payTerms', 'imageScope'] },
  { callRef: 'CALL-A', person: 'CAST-8', agreementRef: 'AG-2', confirm: ['workDate', 'payTerms', 'imageScope'] },
  { callRef: 'CALL-B', person: 'CAST-8', agreementRef: 'AG-2', confirm: ['workDate', 'payTerms', 'imageScope'] },
  { callRef: 'CALL-B', person: 'CAST-7', agreementRef: 'AG-1', confirm: ['workDate', 'payTerms'] },
];

export async function seedService(service) {
  const [calls, agreements, takes, attendance] = await Promise.all(
    ['call', 'agreement', 'take', 'attendance'].map((kind) => readRecords(kind)),
  );
  for (const agreement of agreements) service.registerAgreement(agreement);
  for (const call of calls) service.issueCall({ ...call, ...CALL_EXTRA[call.id] });
  for (const acceptance of ACCEPTANCES) {
    service.acceptCall(acceptance.callRef, acceptance.person, { agreementRef: acceptance.agreementRef });
    for (const item of acceptance.confirm) {
      service.confirmCallItem(acceptance.callRef, acceptance.person, item);
    }
  }
  for (const take of takes) service.registerTake({ ...take, shootOf: SHOOT_OF[take.id] ?? null });
  for (const record of attendance) service.recordAttendance(record);
  // 来源资料显示 TK-P 已随宣传片送版。
  service.createSubmission({ id: 'SUB-P', usage: '宣传片', takes: ['TK-P'] });
  service.submitSubmission('SUB-P');
  return service;
}
