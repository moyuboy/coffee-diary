# 一杯志 · 咖啡手账

在线地址：https://moyuboy.github.io/coffee-diary/

这是一个单文件静态页面：

- 默认识图接入：OpenRouter 免费视觉模型（免充值；接口 `https://openrouter.ai/api/v1/chat/completions`，默认模型 `google/gemma-4-31b-it:free`）
- API Key 获取页面：https://openrouter.ai/settings/keys （GitHub 或 Google 登录即可，无需信用卡；免费模型约 20 次/分钟、50 次/天）
- 免费模型列表会轮换；提示模型不可用时，可在页面把模型换成 `google/gemma-4-26b-a4b-it:free`、`nvidia/nemotron-3.5-super-vl:free` 或 `openrouter/free`
- 备用识图接入：阿里云百炼 · 通义千问（接口 `https://dashscope.aliyuncs.com/compatible-mode/v1/chat/completions`，模型 `qwen3.6-plus`；`qwen-vl-plus` 已于 2026-10-10 下线）
- 百炼默认地址使用北京地域的[百炼按量计费 API Key](https://bailian.console.aliyun.com/?apiKey=1#/api-key)。Token Plan 和 Coding Plan 的 Key 应配合各自控制台显示的专属接口及支持图片输入的模型使用。
- 截图识别记录、手动记录与修改会保存在当前浏览器的本地存储（localStorage）中
- 视觉模型 API Key 由使用者在页面内填写，不会写入本仓库
- 暂未接入云端数据库，因此数据不会自动跨设备同步；换设备请使用页面内的「导出备份 / 导入备份」
