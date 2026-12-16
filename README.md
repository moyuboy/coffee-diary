# 一杯志 · 咖啡手账

在线地址：https://moyuboy.github.io/coffee-diary/

这是一个部署在 GitHub Pages 上的静态账本：

- 默认识图接入：OpenRouter 免费视觉模型（接口 `https://openrouter.ai/api/v1/chat/completions`，默认模型 `google/gemma-4-31b-it:free`）。[获取 API Key](https://openrouter.ai/settings/keys)。
- 免费模型会轮换。如果提示模型不可用，可以改用 `google/gemma-4-26b-a4b-it:free`、`nvidia/nemotron-3.5-super-vl:free` 或 `openrouter/free`。
- 备用识图接入：阿里云百炼 · 通义千问（接口 `https://dashscope.aliyuncs.com/compatible-mode/v1/chat/completions`，模型 `qwen3.6-plus`）。该地址使用北京地域的[百炼按量计费 API Key](https://bailian.console.aliyun.com/?apiKey=1#/api-key)。套餐 Key 请配合订阅控制台显示的专属接口及支持图片输入的模型使用。
- 截图识别记录、手动记录与修改会保存在当前浏览器的本地存储（localStorage）中
- 视觉模型 API Key 由使用者在页面内填写，不会写入本仓库
- 在「我的数据」里可使用「GitHub 同步」，也可以继续导出或导入本机备份。

## 跨设备同步

1. 在 GitHub 上新建一个独立的 **Private** 仓库，并勾选初始化 README。
2. 创建 [Fine-grained personal access token](https://github.com/settings/personal-access-tokens/new)，仅授权该私有仓库，并给仓库的 **Contents** 设置 **Read and write**。
3. 在每台设备的「我的数据 → GitHub 同步」填入同一个 `owner/repo`，使用该仓库的 Token，点「同步账本」。有修改后再次点击同步。仓库和 Token 会保存在当前浏览器的本地存储（localStorage）中，刷新后自动填入；Token 只保存在该设备，不会写入 GitHub 账本或同步文件。更换浏览器或设备时需重新填写一次。

同步将新增、修改和删除的账本记录写入私有仓库的 `ledger.json`，页面里的每一条记录（包括旧版内置的「丝绒拿铁」）都会参与同步；新设备填入同一仓库和 Token 后点「同步账本」即可取回全部记录。旧版浏览器里已有的本地数据会在首次打开新版时自动迁入普通记录，此后这些记录也可以像其他记录一样编辑、删除并同步，不会在其他设备上被自动补回。两边对同一条记录的修改有冲突时，页面会请你选择保留哪个版本。原始截图、模型 API Key 和 GitHub Token 不进入同步文件。已同步记录的旧版本会留在私有仓库的提交历史里。
