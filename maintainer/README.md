# 维护者说明

产品仅包含应用补丁和恢复备份两个手动入口。监控、自动下载、新版安装、热更新、图形助手和自动修复发布流水线已移除。维护工具只用于人工测试与纯发行打包。

支持旧 ESM 与新版 Rspack 分包的语义预演。Rspack 使用 Node 自带 Acorn 静态解析器识别工厂作用域、同步依赖和导出，不执行客户端代码；推荐使用 Node.js 24，解析器不可用时会明确拒绝。只读路径扫描分包后只保留目标直接依赖及企业判定候选，模块副本必须满足一致的导出与能力契约。结构识别失败时，已核验的目标文件哈希仍单独显示，不代表允许写入。

## 回归与打包

```bash
node --experimental-vm-modules --test maintainer/*.test.mjs
node bin/verify-release.mjs . --project
node maintainer/verify-project.mjs
node maintainer/build-release.mjs /tmp/quota-patcher-candidate
```

打包输出须在项目之外且不覆盖已有产物。协议2使用精确九文件白名单，协议1的助手包不再兼容；须使用完整新目录，不混装。修改运行文件后同步清单字节数与SHA-256。CI只生成候选ZIP，不发布。

## 隔离客户端验证

```bash
node maintainer/validate-client.mjs --app "<官方客户端.app>" --output "<项目外报告目录>"
```

验证器先验证原厂身份，在唯一副本上检查、应用、校验备份及全部签名、恢复并核对原始快照，确认源客户端未修改。失败保留副本和报告，不自动重试。

验证另一客户端版本时，先核对官方包，更新候选发行清单中的 `releaseVersion` 与 `targetClient`，再运行隔离验证。版本和构建号完全匹配后，仍须验证结构、补丁预演、完整性和签名。完整启动和人工验收仍需单独执行。

应用与恢复共用签名事务；临时签名必须移除关联域名等受限权限。恢复只接受同Bundle ID、版本和构建号，不能还原官方签名。保持原子写入、锁、竞态检查与失败回滚。

## 启动与人工验收

仅在专用测试账户或机器执行：

```bash
node maintainer/validate-client.mjs --app "<官方客户端.app>" --output "<报告目录>" --launch
```

不得在日常账户或通过sudo启动完整客户端来替代隔离账户。独立Electron profile不能隔离原生钥匙串和共享设置。默认跳过启动并报告partial；应用和恢复后的启动/AMFI、视觉、真实额度和登录须分别验收，自动结果不能批准发布。

标准测试账户仅日志权限失败时，可由管理员用 `maintainer/review-amfi.mjs` 对完整启动证据独立补验，原报告保持不变，不覆盖其他失败。

`AGENTS.md` 保存工程约束，Projectmem保存问题与决策。`CHANGELOG.md` 中的监控/助手内容仅是历史记录。
