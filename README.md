# 一杯志 · 咖啡手账

在线地址：https://moyuboy.github.io/coffee-diary/

这是一个单文件静态页面：

- 默认识图接入：阿里云百炼 · 通义千问（接口 `https://dashscope.aliyuncs.com/compatible-mode/v1/chat/completions`，模型 `qwen3.6-plus`）
- 默认地址使用北京地域的[百炼按量计费 API Key](https://bailian.console.aliyun.com/?apiKey=1#/api-key)。Token Plan 和 Coding Plan 的 Key 应配合各自控制台显示的专属接口及支持图片输入的模型使用。
- 截图识别记录、手动记录与修改会保存在当前浏览器的本地存储（localStorage）中
- 视觉模型 API Key 由使用者在页面内填写，不会写入本仓库
- 暂未接入云端数据库，因此数据不会自动跨设备同步；换设备请使用页面内的「导出备份 / 导入备份」
