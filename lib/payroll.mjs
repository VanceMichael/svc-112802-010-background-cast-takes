// 劳务计酬：驻场计酬为班次保底，超出预计驻组时间的部分按加班单价另计。
// 到场等候与入镜工作同样计酬；另计使用费在 service 层按用途与授权核算。

export function computeShiftPay(agreement, plannedMinutes, payableMinutes) {
  const overtimeMinutes = Math.max(0, payableMinutes - plannedMinutes);
  const overtimeCents = overtimeMinutes * agreement.overtimePerMinute;
  return {
    minimumCents: agreement.minimumCents,
    overtimeMinutes,
    overtimeCents,
    baseCents: agreement.minimumCents + overtimeCents,
  };
}
