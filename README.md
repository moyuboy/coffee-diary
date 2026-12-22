# 一杯志 · 咖啡手账

在线地址：https://moyuboy.github.io/coffee-diary/

把每天喝过的咖啡、口味和花费记成一本手机优先的小手账。项目是**纯静态前端应用**（GitHub Pages 托管，无服务器、无构建步骤、无第三方运行时依赖），模块化的数据服务层与 UI 分离，方便以后接入后端或继续加功能。

## 功能

- **识图入账**：上传订单截图，用 OpenAI 兼容的视觉模型识别咖啡、规格、金额、时间与订单号，核对后入账。默认接入 **OpenRouter 免费视觉模型**（`google/gemma-4-31b-it:free`），获取 Key：https://openrouter.ai/settings/keys 。免费模型会轮换，提示不可用时可在高级设置改成 `google/gemma-4-26b-a4b-it:free`、`nvidia/nemotron-3.5-super-vl:free` 或 `openrouter/free`。
- **备用识图**：阿里云百炼 · 通义千问（`qwen3.6-plus`，北京地域按量计费 Key）、OpenAI、智谱 GLM-4.6V-Flash（跨域受限）、豆包、本地网关、自定义。
- **手动记账**：新增、编辑、删除，编辑带打包费/配送费/多杯的识图记录时保留原始金额明细与元数据；只有真的改金额时才按简化规则重算并提示。
- **本地账本**：`schemaVersion: 2`，兼容无版本/v1 与旧版 `seedOverrides` 迁移；损坏、无效、未来版本数据进入只读保护，原文不覆盖，可导出原始数据或两次确认后重置本机。
- **备份**：导出 `version: 2` JSON（不含 API Key、GitHub Token、截图或行为偏好），兼容导入旧 `version: 1` 与纯记录数组；覆盖/跳过前会确认。
- **私有 GitHub 同步**：可选把账本同步到自己的 **Private** 仓库的 `ledger.json`（保持 `version: 1` 兼容）。Token 默认只在当前页面会话内保存；显式勾选“记住 Token”且同步成功后才写入 localStorage；可随时“断开同步并清除凭据”。空本机清空非空远端前会二次确认。本机落盘失败时不会写入新基线。
- **杯印月历**：按北京时间把每一杯盖在月历上，点日期筛选时间线，再点取消；可切月/回本月。
- **咖啡印章成就墙**：12 枚由账本推导的印章（首杯、连记、同日冰火、单月十杯、省钱、集品牌、隐藏的深夜续命/同口味三连）；解锁状态只保存在本机偏好里。
- **碰杯名片**：把杯数、天数、Top 品牌、口味与冷热偏好压成 `#cup=...` 只读链接分享给朋友；不含金额、门店、订单号、备注、记录 id；好友打开只读展示并算出娱乐性“合拍度”，不进入账本/备份/同步。关闭会清理 hash。
- **一杯一相**：首页大杯随最新一杯的温度（热/冰/常温）、品类（奶咖/黑咖/琥珀特调）与北京时间时段（晨/日/暮/夜）变化；可在外观设置关闭。
- **四季纸**：按北京时间月份自动使用 春樱/夏冰蓝/秋栗/冬松绿 主题色，也可固定季节；只影响 CSS 变量与 `theme-color`，设置只存本机偏好。
- **杯底有字**：点首页大杯翻到杯底看当日咖啡签（约 40 条本地文案，按北京日期确定性选取），再点翻回。
- **手机优先**：底部固定五格导航（首页/记录/月历/印章/我的），记录列表排在月历之前，温度筛选横向滑动不换行，搜索一键清空，点选日期有顶部提示条和一键取消；弹层标题与保存按钮固定吸顶/吸底，`interactive-widget=resizes-content` 与输入自动滚动防软键盘遮挡，输入框 16px 防 iOS 缩放；安全区适配、触控目标≥44px（月历日期格≥40px）、`prefers-reduced-motion` 降级、离屏暂停杯子装饰动画；320–430px 无横向溢出。

## 隐私与密钥

- 模型 API Key：默认只保留在页面内存；取消“记住 API Key”、切换服务商或修改接口地址会立即清除 localStorage 中的旧 Key；Key 不进入仓库、备份、账本或同步文件。非本机回环地址的接口必须使用 `https://`。
- 截图：页面不保存原始截图；仅在点击识图时发送给所选服务商。首次识图会提示，界面上也提醒先在相册裁掉收货地址、收货人和手机号。旧版内置示例使用虚构编号 `DEMO-ORDER-0001`，当前源码不含旧真实订单号（旧号仍可能存在于 Git 历史中）。
- GitHub Token：只保存在当前设备浏览器（显式记住且同步成功后才写入 localStorage）；不进入仓库、账本、备份或 `ledger.json`。建议使用仅授权单个私有仓库、Contents 读写的 Fine-grained Token。

## 本地运行

因为使用了原生 ES Modules，直接双击 `index.html`（file://）会被浏览器 CORS 限制。在项目目录起任意静态文件服务器即可，例如：

```powershell
npx serve .
# 或
python -m http.server 8080
```

然后打开本地地址（`index.html` 会加载 `styles/` 与 `js/`）。线上 GitHub Pages 直接访问即可；部署目录包含 `index.html`、`styles/`、`js/`、`README.md`、`ARCHITECTURE.md`、`.nojekyll`。

## 代码结构

```
index.html            页面骨架，只保留 DOM 结构与模块入口
styles/
  app.css             基础设计系统、原有布局/组件/响应式
  features/           月历、印章、名片、个性化功能的独立样式
  mobile.css          最后加载的手机优先覆盖层：底栏、弹层吸顶/吸底、横向筛选与触控尺寸
js/
  config.js           常量、模型预设、提示词、示例记录
  domain/             纯业务规则（金额/日期/校验/迁移辅助、成就、月历、名片、外观）
  services/           数据与外部 I/O 适配（账本存储、备份、视觉 API、GitHub 同步、偏好）
  ui/                 DOM 视图与交互控制器（render/entry-form/vision-dialog/data-panel/...）
  app.js              组合根：装配各层、共享 UI 状态、事件接线
```

依赖方向：`ui → domain / services / config`，`services → domain / config`，`domain` 只依赖 domain/config。`domain` 不碰 DOM、存储和网络；`services` 不操作页面 DOM；`ui` 不直接 fetch 或读写 localStorage。详细接口与约束见 [ARCHITECTURE.md](./ARCHITECTURE.md)。

## 已有测试与验收口径（2026-12-23）

- 旧版修复回归：482 项断言通过（编辑保真、损坏数据只读、空删除护栏、Token/Key 边界、schema 迁移、识图超时/重试/取消/竞争、筛选/搜索防抖、移动端无溢出）。
- v2 模块化重构后由独立 QA 验证：旧功能回归与新功能 E2E（真实页面 + 无头 Edge，mock 视觉/同步接口）。未使用真实付费模型 Key 或真实私有仓库 Token 进行线上调用。
- 旧真实订单号仍可能保留在公开 Git 历史中；彻底清除需要重写历史，本次未做破坏性历史重写。
