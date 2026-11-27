# 来源资料

每个资料类型对应 `fixtures/` 下同名的 UTF-8 JSON 文件。顶层是记录数组，`id` 是这份来源资料内的行号。
文件中的时间字符串如果含 `Z` 则使用 UTC，其他完整时刻含本地偏移。资料保留各来源分别报告的事实，某个来源版本可能先于另一个来源取得。
不同来源的业务字段按下表对应。空值表示该记录未提供该字段。

| 文件 | 字段说明 |
| --- | --- |
| `call.json` | dayClass 决定报酬约定，plannedMinutes 是预计驻组时间，group 分辨不同招募方 |
| `agreement.json` | scope 列出允许用的发行用途，person 是稳定演员代号，forScenes 是参加场次 |
| `take.json` | selectedSeconds 用于区别用到演员画面的片段，state 为拍摄、选用或重拍替换 |
| `attendance.json` | signedAt 是现场确认时间，workRef 指排班，无工牌姓名等真实资料 |
