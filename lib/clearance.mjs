// 素材授权核对：授权只覆盖明确适用的拍摄轮次与发行用途。
// 后补同意必须指明先前哪次拍摄、哪个用途；
// 不能凭最近签的条款自动为另一轮拍摄或另种发行用途开绿灯。

// 镜头画面来源的拍摄轮次（邀约编号）。
// 版本镜头（如宣传片送版）的画面来自其 references 的原始镜头。
export function footageCallRefs(take, takesById, seen = new Set()) {
  const out = new Set();
  if (!take || seen.has(take.id)) return out;
  seen.add(take.id);
  if (take.shootOf) out.add(take.shootOf);
  for (const ref of take.references ?? []) {
    const source = takesById.get(ref);
    for (const callRef of footageCallRefs(source, takesById, seen)) out.add(callRef);
  }
  return out;
}

export function consentCoversTake(consent, take, takesById) {
  if (!take) return false;
  if (consent.takes?.includes(take.id)) return true;
  for (const ref of take.references ?? []) {
    if (consent.takes?.includes(ref)) return true;
  }
  if (consent.shootOf && footageCallRefs(take, takesById).has(consent.shootOf)) return true;
  return false;
}

// 一份送版中缺授权的可公开辨认表演者。
// asOf 用于稽核"交付当时"的授权状态（ISO 字符串按字典序可比）。
export function missingAuthorizations(submission, takesById, consents, { asOf } = {}) {
  const usable = asOf ? consents.filter((consent) => consent.createdAt <= asOf) : consents;
  const missing = [];
  for (const takeId of submission.takes) {
    const take = takesById.get(takeId);
    if (!take) {
      missing.push({ take: takeId, person: null, usage: submission.usage, reason: '镜头未登记' });
      continue;
    }
    for (const person of take.appears ?? []) {
      const covered = usable.some(
        (consent) =>
          consent.person === person &&
          consent.usage === submission.usage &&
          consentCoversTake(consent, take, takesById),
      );
      if (!covered) {
        missing.push({ take: takeId, person, usage: submission.usage, reason: '缺授权' });
      }
    }
  }
  return missing;
}
