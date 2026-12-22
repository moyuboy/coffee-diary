# 一杯志 · 咖啡手账

在线地址：https://moyuboy.github.io/coffee-diary/

这是一个部署在 GitHub Pages 上的纯静态账本（手机优先），不依赖后端服务：

- 默认识图接入：OpenRouter 免费视觉模型（接口 `https://openrouter.ai/api/v1/chat/completions`，默认模型 `google/gemma-4-31b-it:free`）。[获取 API Key](https://openrouter.ai/settings/keys)。
- 免费模型会轮换。如果提示模型不可用，可以改用 `google/gemma-4-26b-a4b-it:free`、`nvidia/nemotron-3.5-super-vl:free` 或 `openrouter/free`。
- 备用识图接入：阿里云百炼 · 通义千问（接口 `https://dashscope.aliyuncs.com/compatible-mode/v1/chat/completions`，模型 `qwen3.6-plus`）。该地址使用北京地域的[百炼按量计费 API Key](https://bailian.console.aliyun.com/?apiKey=1#/api-key)。套餐 Key 请配合订阅控制台显示的专属接口及支持图片输入的模型使用。
- 视觉模型 API Key 默认只保留在当前页面会话；只有勾选“在此浏览器记住 API Key”才写入当前浏览器的 localStorage。Key 不写入本仓库，也不会进入账本备份或 GitHub 同步文件。
- 页面支持手动新增/编辑、识图入账、导出/导入备份和可选的私有 GitHub 仓库同步。

## 本地数据与恢复

- 本地数据使用带版本号的格式（当前 `schemaVersion: 2`）；旧版无版本/`schemaVersion: 1` 状态会在内存中无损迁移后写回。
- 若浏览器里的账本 JSON 损坏、格式异常、来自更高版本、包含无效或重复记录，页面会进入**只读保护**：原始 localStorage 原文保持不变，暂停保存、导入和同步，并在「我的数据」显示警告；可导出原始数据（`.txt`）或确认重置本机数据。重置只清本机并清除同步基线，不会删除 GitHub 账本，之后同步会从远端拉回。
- 导出备份为 `version: 2` 并带 `schemaVersion`，不含 API Key、GitHub Token 或原始截图；导入兼容旧 `version: 1` 备份和纯记录数组，拒绝未知的未来版本。导入前会校验并统计新增/覆盖/跳过数量；有覆盖或跳过时会先确认，取消则不会写入。
- 单个字段有长度上限，金额上限为 99,999 元，数量为 1–999，单次导入最多 5,000 条、文件不超过 2 MB。
- 多个标签页同时打开时会监听 localStorage 的 `storage` 事件重新加载，减少互相覆盖。

## 识图与隐私

- 只接受 PNG / JPG / WebP 截图，最大 15 MB；长截图会自动分段发送。请求最长等待 75 秒，支持取消识图；429/5xx 最多自动重试一次。
- 识图结果确认前不会写入账本；缺少咖啡名称或完整下单时间时可在确认页补填。对没有订单号或手动记录同单的情况，会按辅助指纹给出“可能重复”提示并需要二次确认。
- 页面不保存原始截图；截图仅在点击识图时发送给所选服务商。首次开始识图会提示这一点，界面上也提醒先在手机相册中裁掉收货地址、收货人和手机号。
- 旧版内置的示例记录使用虚构编号 `DEMO-ORDER-0001`；当前页面源码不再包含旧的真实订单号。已存在的本机记录/旧备份记录不受影响，旧版升级时会识别旧编号并迁移/去重。新设备不会自动插入演示记录。
- 仅文件名和历史记录可能暴露旧数据：旧版仓库历史中仍可能保留旧编号，彻底清除需要重写 Git 历史。

## 跨设备同步

1. 在 GitHub 上新建一个独立的 **Private** 仓库，并勾选初始化 README。
2. 创建 [Fine-grained personal access token](https://github.com/settings/personal-access-tokens/new)，仅授权该私有仓库，并给仓库的 **Contents** 设置 **Read and write**。
3. 在每台设备的「我的数据 → GitHub 同步」填入同一个 `owner/repo` 与 Token，点「同步账本」。有修改后再次点击同步。
4. **Token 默认不持久化**：只在当前页面会话内保存；勾选“在此浏览器记住 Token”且同步成功后，才会把仓库名和 Token 保存到 localStorage。取消勾选、修改仓库名/Token，或点击「断开同步并清除凭据」会立即删除本机保存的凭据并清空同步基线（本机记录仍保留）。
5. 旧版曾自动保存过 Token：首次打开新版时会将其从 localStorage 移出，只在当前会话保留并在界面提示；需要下次自动填入时重新勾选“记住 Token”并同步成功一次。
6. 同步将新增、修改、删除的账本记录写入私有仓库的 `ledger.json`（保持 `app: coffee-diary-sync`、`version: 1` 兼容现有文件）；页面里的每一条记录都会参与同步。旧版浏览器本地数据在首次打开新版时自动迁入普通记录，此后可像普通记录一样编辑、删除并同步，不会在其他设备上自动补回。
7. 两边对同一条记录的修改有冲突时，页面会请你选择保留哪个版本；Token、模型 API Key、备份/原始截图不进入同步文件。已同步记录的旧版本会留在私有仓库的提交历史里。
8. 安全护栏：本机读取异常时不会写入 GitHub；本机为空而远端非空时，同步前会再次确认是否会清空远端账本。用户正常逐条删除的记录会正常同步，撤销不依赖自动判断。
