# 一杯志 · 架构说明

本项目是部署在 GitHub Pages 的纯静态前端应用（无服务器、无构建步骤），按“领域规则 / 数据与外部服务 / 页面视图 / 组合根”分层，便于以后更换存储或接入后端。

```
index.html                  语义化页面骨架，只保留 DOM 结构和模块入口
styles/
  app.css                   基础设计系统、布局、原有组件与响应式（由旧版迁移）
  features/                 各新功能的独立样式，按功能拆分
  mobile.css                最后加载的手机优先覆盖层（底栏、弹层吸顶吸底、触控尺寸、横向筛选），不改业务 id
js/
  config.js                 常量、模型预设、提示词、示例记录
  domain/                   纯业务规则：不碰 DOM、不直接读写 localStorage / fetch
    format.js               金额、日期（北京时间）、文本清洗、统计与搜索
    records.js              记录校验、归一化、编辑保真、重复指纹、表单值校验
    vision-record.js        模型 JSON 提取、视觉得分归一化与错误分类
    calendar.js             杯印月历（月矩阵、每日汇总）
    achievements.js         咖啡印章成就墙规则
    clink.js                碰杯名片编码/解码/合拍度计算
    appearance.js           四季纸、一杯一相外观映射、每日咖啡签
  services/                 数据与外部 I/O 适配层（“后端接口层”）
    storage.js              localStorage 账本、schemaVersion 2、损坏只读保护、迁移
    backup.js               备份导出/导入校验与合并计划
    vision.js               模型配置、图片预处理、识别请求（超时/重试）
    sync.js                 GitHub 私有仓库同步、令牌与基线管理
    preferences.js          外观/已看成就/每日签的本地偏好（不同步、不备份）
  ui/                       视图与交互控制器：只操作 DOM，业务规则调用 domain
    dom.js                  通用 DOM/弹窗/复制/Toast 工具
    render.js               首页主视觉外的统计、时间线、侧栏、订单明细
    cup-view.js             一杯一相动态杯子 + 杯底有字交互
    entry-form.js           手动记录/编辑表单
    vision-dialog.js        识图弹窗状态机
    data-panel.js           我的数据卡片、同步弹窗、导入导出、异常恢复、外观设置
    calendar-view.js        杯印月历视图
    achievements-view.js    印章成就墙视图
    clink-view.js           碰杯名片弹窗
  app.js                    组合根：初始化各层、共享状态、事件绑定、首屏渲染
```

## 依赖方向

`ui/*` → `domain/*`、`services/*`、`config.js`；`services/*` → `domain/*`、`config.js`；`domain/*` → 仅 `domain/*` / `config.js`。
`domain/*` 禁止 `document`、`window`、`localStorage`、`fetch`；`services/*` 不操作页面 DOM（下载文件等浏览器适配除外）；`ui/*` 不直接调用 GitHub API 或自己拼模型 HTTP 请求。

## 兼容约束

- 纯静态、免充值、手机优先；默认模型保持 OpenRouter `google/gemma-4-31b-it:free`。
- API Key 默认仅会话内；记住才写 `coffee-diary-ai-config-v1`；不进备份、账本、同步。
- GitHub Token 默认仅会话内；显式记住且同步成功后才持久化；支持断开清除。
- 账本 localStorage key 仍为 `coffee-diary-v1`，`schemaVersion: 2`；兼容旧无版本 / v1。
- 同步文件仍为 `{ app: 'coffee-diary-sync', version: 1, records }`；不放进截图、API Key、Token。
- 备份 `version: 2` 带 `schemaVersion: 2`；兼容旧 `version: 1` 和数组。
- 偏好使用独立 key `coffee-diary-preferences-v1`，不参与账本、备份、同步。

## 新功能要点

- **杯印月历**：按北京时间日期聚合 `quantity` 与实付；月历 7 列、可切月/回本月、显示本月天数/杯数/实付；点某天筛选时间线，再点取消；与温度筛选、搜索叠加；空状态引导。
- **咖啡印章成就墙**：全部由账本实时推导（不落账本字段）；至少包含首杯、连记 3/7/14/30 天、同日冰火、单月 10 杯、省下 ¥50/¥100、集齐 5 个品牌，以及 2 枚隐藏趣味印章；解锁状态只在偏好中记录已提示的 ID；记录增删/导入/同步后重算。
- **碰杯名片**：从账本生成不含金额/门店/订单号/备注/记录 ID 的紧凑摘要，base64url 放入 `#cup=...`；好友打开只读展示并按共有品牌/口味/冷热偏好计算 0–100 娱乐性合拍度；可复制自己的名片链接，访客名片不进入账本/备份/同步；弹窗关闭时清理 hash。
- **一杯一相**：首页大杯按最新记录的温度（热/冰/常温）、品类（奶咖/黑咖/琥珀）、北京时间时段（晨/日/暮/夜）变化；无记录时保留空状态；不影响统计与布局。
- **四季纸**：按北京时间月份自动映射 春（3–5）/夏（6–8）/秋（9–11）/冬（12–2），保留奶油纸+咖啡色识别；设置可选自动或固定季节，只改 `html[data-season]` 下的 CSS 变量与 `theme-color`，对比度满足可读性。
- **杯底有字**：首页大杯为可点击按钮，翻面显示当日一句本地短签（约 40 条，按北京时间日期确定性选取，同日固定）；首次/再次打开可看到今日签提示；`prefers-reduced-motion` 降级；不弹第三方请求。
