# 群众演员补拍中的镜头使用和工时报酬

演练记录使用虚构群演、制片组、镜头和排班单。出勤时长按分钟，报酬用分，镜头只标编号。

## 本地运行

运行环境使用 Node.js 22.23.4。程序只使用 Node.js 标准库。

```shell
npm ci --offline --ignore-scripts --no-audit --no-fund
npm test
npm run records -- attendance AT-10
```

检索命令读取对应来源的合成资料，返回原始 JSON 记录。省略最后一个参数可查看该资料类型的全部记录。

[来源资料字段](docs/records.md)

## 制片服务

在来源资料之上，把招募、实到工时、剪辑送版及结款凭据对到同一场戏：

```shell
npm run serve   # HTTP 服务（默认 8080，载入演示数据）
npm run demo    # 全流程演练：确认、工时核对、送版稽核、结款差额
```

[服务规则与接口](docs/service.md)
