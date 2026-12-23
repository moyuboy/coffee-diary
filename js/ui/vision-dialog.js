/* 识图弹窗控制器：从旧版内联脚本的识图状态机迁移，并适配新分层（domain / services / ui）。
 *
 * 用法（app.js 组合根）：
 *   const visionDialog = createVisionDialog({
 *     store,                              // services/storage.js 的 LedgerStorage 实例
 *     onSaved(record) { ... },            // 入账成功后：app 重置筛选并调用各视图重新渲染
 *     onManualEntry() { ... },            // “手动记一杯”：app 关闭识图弹窗并打开空白手动表单
 *     onDraftFallback(draft) { ... },     // “补全识别结果”：entryForm.openFromVisionDraft(draft)
 *     showToast                           // 可选，默认 dom.js 的 showToast
 *   });
 *   visionBtn.addEventListener('click', () => visionDialog.open());
 *
 * 工厂初始化时已调用一次 bind() 绑定全部事件（重复 bind() 不会重复绑定，destroy() 后可重新创建实例）。
 * 返回 { open, close, bind, cancel, destroy }：
 *   - open()     中止旧请求、重置上传与结果、按当前表单配置展开/收起设置、打开弹窗并聚焦；
 *   - close()    中止请求并关闭弹窗（弹窗自身的 close 事件也会清理加载状态与 modal-open）；
 *   - bind()     绑定一次事件（幂等；工厂创建时已自动绑定）；
 *   - cancel()   取消正在进行的识图请求（等价于点击“取消识图”，未加载时无操作）；
 *   - destroy()  解绑事件、中止请求、清除定时器并关闭弹窗。
 *
 * 依赖方向：ui -> domain / services / config；不直接访问 localStorage、fetch、GitHub API，
 * 也不 import entry-form（手动表单只通过 onManualEntry / onDraftFallback 回调打开）。
 *
 * 可选注入（测试或特殊宿主用，缺省即真实实现）：
 *   - aiStorage：传给 services/vision.js 的 loadAiConfig / saveAiConfig / forgetSavedAiKey 的 Storage，
 *     缺省 undefined（由服务层探测 window.localStorage）；
 *   - confirm：替代 window.confirm 的确认函数（隐私提示）；
 *   - notify：showToast 的别名（与 entry-form 的选项命名保持一致）；
 *   - visionApi：对象，覆盖 loadAiConfig / saveAiConfig / forgetSavedAiKey / validateVisionConfig /
 *     prepareImagePayload / requestVisionCompletion 中的任意函数（默认全部来自 services/vision.js）。
 *
 * 与旧版保持一致的关键行为：
 *   - 首次开始识图前 window.confirm 隐私提示，确认后本实例（页面会话）不再重复询问，取消则不发请求；
 *   - 切换服务商、修改接口地址、取消“记住 API Key”时立即 forgetSavedAiKey 清掉持久化 Key；
 *     前两者保留当前输入框里未保存的会话 Key（取消记住同时清空输入框勾选状态）；
 *   - requestToken / prepareToken 防过期响应；abort 后旧的 finally 不会关掉新请求的 loading；
 *   - 结果入账前用 store.getRecords()/store.getRecord() 复查订单号与辅助指纹，可能重复需二次点击；
 *   - 补全缺失的咖啡名称 / 下单时间后动态重置二次确认；确认时重新 normalizeRecord(..., 'ai') + isValidRecord；
 *   - store.addRecord(record) 返回 { ok, saved, readOnly, reason, error, record }：只读/重复/失败只提示不崩溃，
 *     成功后 close → onSaved(record) → showToast（saved=false 时提示本地存储不可用）。
 */
import {
  $, esc, openModal, closeModal, showToast as defaultShowToast
} from './dom.js';
import {
  VISION_PRESETS, PROVIDER_HELP, VISION_REQUEST_TIMEOUT_MS
} from '../config.js';
import {
  toCents, formatMoney, getDateParts, sanitizeText
} from '../domain/format.js';
import {
  normalizeRecord, isValidRecord, normalizeVisionOrderedAt, findPossibleDuplicateRecords
} from '../domain/records.js';
import {
  extractJsonObject, normalizeVisionRecord, isVisionCancelled, isVisionTimeout
} from '../domain/vision-record.js';
import {
  loadAiConfig, saveAiConfig, forgetSavedAiKey, validateVisionConfig,
  prepareImagePayload, requestVisionCompletion
} from '../services/vision.js';

/* 旧版 ensureLocalWritable 的提示文案（只读保护时所有写入入口共用）。 */
export const READONLY_TOAST = '本机账本需要先恢复或重置，暂时不能修改。请先导出原始数据，再点「确认重置本机数据」。';
export const SAVE_FAILED_TOAST = '保存失败，请稍后重试';
export const PRIVACY_NOTICE = '识图会把订单截图发送给你选择的模型服务商，截图可能包含收货地址、手机号等隐私信息。请确认已在手机相册中裁掉敏感信息。\n\n继续开始识图？';
export const FOCUS_DELAY_MS = 40;

/* index.html 里 #visionDialog 必须存在的全部元素（缺一个就尽早报错，而不是事件里静默失败）。 */
const ELEMENT_IDS = {
  dialog: 'visionDialog',
  closeBtn: 'closeVisionDialog',
  uploadStep: 'visionUploadStep',
  dropzone: 'visionDropzone',
  preview: 'visionPreview',
  previewImg: 'visionPreviewImg',
  fileName: 'visionFileName',
  fileMeta: 'visionFileMeta',
  replaceBtn: 'visionReplaceBtn',
  removeBtn: 'visionRemoveBtn',
  fileInput: 'visionFileInput',
  error: 'visionError',
  errorText: 'visionErrorText',
  errorActions: 'visionErrorActions',
  manualFallback: 'visionManualFallback',
  preparing: 'visionPreparing',
  loading: 'visionLoading',
  loadingText: 'visionLoadingText',
  cancelBtn: 'visionCancelBtn',
  configDetails: 'visionConfigDetails',
  configState: 'aiConfigState',
  provider: 'aiProvider',
  key: 'aiKey',
  keyToggle: 'aiKeyToggle',
  providerNote: 'aiProviderNote',
  providerKeyLink: 'aiProviderKeyLink',
  usageLink: 'aiUsageLink',
  remember: 'aiRemember',
  advanced: 'visionAdvanced',
  endpoint: 'aiEndpoint',
  model: 'aiModel',
  providerHint: 'aiProviderHint',
  manualBtn: 'visionManualBtn',
  recognizeBtn: 'visionRecognizeBtn',
  resultStep: 'visionResultStep',
  resultContent: 'visionResultContent',
  resultError: 'visionResultError',
  backBtn: 'visionBackBtn',
  confirmBtn: 'visionConfirmBtn'
};

export function createVisionDialog(options = {}) {
  const opts = options && typeof options === 'object' ? options : {};
  const store = opts.store;
  if (!store || typeof store.getRecords !== 'function' || typeof store.addRecord !== 'function') {
    throw new TypeError('createVisionDialog：需要注入 store（LedgerStorage 实例，至少含 getRecords / addRecord）');
  }

  /* 默认使用 services/vision.js 的真实导出；测试可用 visionApi 覆盖任意一项。 */
  const api = {
    loadAiConfig, saveAiConfig, forgetSavedAiKey, validateVisionConfig,
    prepareImagePayload, requestVisionCompletion,
    ...(opts.visionApi && typeof opts.visionApi === 'object' ? opts.visionApi : {})
  };
  const aiStorage = Object.prototype.hasOwnProperty.call(opts, 'aiStorage') ? opts.aiStorage : undefined;
  const notify = typeof opts.showToast === 'function'
    ? opts.showToast
    : (typeof opts.notify === 'function' ? opts.notify : defaultShowToast);
  const confirmAction = typeof opts.confirm === 'function'
    ? opts.confirm
    : (message) => window.confirm(message);
  const onSaved = typeof opts.onSaved === 'function' ? opts.onSaved : null;
  const onManualEntry = typeof opts.onManualEntry === 'function' ? opts.onManualEntry : null;
  const onDraftFallback = typeof opts.onDraftFallback === 'function' ? opts.onDraftFallback : null;

  /* ---------- DOM 引用 ---------- */
  const el = {};
  const missing = [];
  for (const [key, id] of Object.entries(ELEMENT_IDS)) {
    const node = $(id);
    if (!node) missing.push('#' + id);
    else el[key] = node;
  }
  /* lead 新增的可选按钮：不存在时不报错。 */
  el.switchFreeModel = typeof $ === 'function' ? $('aiSwitchFreeModelBtn') : null;
  if (missing.length) {
    throw new TypeError('createVisionDialog：找不到必需的 DOM 元素 ' + missing.join('、'));
  }

  /* ---------- 状态 ---------- */
  const state = {
    file: null,
    prepared: null,
    preparing: false,
    loading: false,
    requestToken: 0,
    prepareToken: 0,
    abortController: null,
    parsedDraft: null,
    result: null
  };
  let privacyNoticeAccepted = false; // 本实例（页面会话）内只确认一次
  let focusTimer = null;
  let bound = false;
  let destroyed = false;
  const listeners = [];

  /* ---------- 小工具 ---------- */

  function bindEvent(target, type, handler) {
    if (!target || typeof target.addEventListener !== 'function') return;
    target.addEventListener(type, handler);
    listeners.push([target, type, handler]);
  }

  function toast(message) {
    try {
      if (typeof notify === 'function') notify(message);
    } catch (error) {
      /* toast 失败不影响主流程 */
    }
  }

  function invokeCallback(name, fn, ...args) {
    if (typeof fn !== 'function') return undefined;
    try {
      const value = fn(...args);
      if (value && typeof value.then === 'function' && typeof value.catch === 'function') {
        value.catch(error => console.error(`[一杯志] vision-dialog ${name} 回调失败：`, error));
      }
      return value;
    } catch (error) {
      console.error(`[一杯志] vision-dialog ${name} 回调失败：`, error);
      return undefined;
    }
  }

  function storeRecords() {
    try {
      const records = store.getRecords();
      return Array.isArray(records) ? records : [];
    } catch (error) {
      return [];
    }
  }

  function storeReadOnly() {
    if (typeof store.isReadOnly === 'function') {
      try { return !!store.isReadOnly(); } catch (error) { return false; }
    }
    return false;
  }

  function storeHasRecordId(id) {
    if (!id) return false;
    try {
      if (typeof store.getRecord === 'function') {
        const found = store.getRecord(id);
        if (found) return true;
      }
    } catch (error) {
      /* 退回 getRecords 判断 */
    }
    return storeRecords().some(record => record && record.id === id);
  }

  /* ---------- AI 配置表单 ---------- */

  function readAiConfigForm() {
    return {
      provider: el.provider.value,
      endpoint: el.endpoint.value.trim(),
      model: el.model.value.trim(),
      apiKey: el.key.value.trim(),
      rememberKey: el.remember.checked
    };
  }

  /* 切 provider / 改 endpoint：仅清除本机持久化 Key 并取消“记住”，保留用户当前输入框里的会话 Key。 */
  function clearPersistedAiKeyForEndpointChange() {
    el.key.type = 'password';
    el.keyToggle.textContent = '显示';
    el.remember.checked = false;
  }

  function updateAiConfigState() {
    const stateEl = el.configState;
    if (!stateEl) return;
    const model = el.model.value.trim();
    const endpoint = el.endpoint.value.trim();
    const provider = el.provider.value;
    const missingKey = !['local', 'custom'].includes(provider) && !el.key.value.trim();
    const label = missingKey ? '待填写 API Key' : (model || (endpoint ? '自定义接口' : '待配置'));
    stateEl.textContent = label;
    stateEl.title = label;
    stateEl.classList.toggle('is-missing', missingKey);

    const help = PROVIDER_HELP[provider] || {};
    const note = el.providerNote;
    const keyLink = el.providerKeyLink;
    const usageLink = el.usageLink;
    const hint = el.providerHint;
    note.hidden = !help.note;
    note.textContent = help.note || '';
    keyLink.hidden = !help.key;
    if (help.key) keyLink.href = help.key;
    usageLink.hidden = !help.usage;
    if (help.usage) {
      usageLink.textContent = help.usage[0];
      usageLink.href = help.usage[1];
    }
    hint.hidden = !help.hint;
    hint.textContent = help.hint || '';
    note.parentElement.hidden = !help.note && !help.key && !help.usage;
  }

  function applyAiConfigToForm(config) {
    const safe = config && typeof config === 'object' ? config : {};
    el.provider.value = Object.prototype.hasOwnProperty.call(VISION_PRESETS, safe.provider) ? safe.provider : 'custom';
    el.endpoint.value = safe.endpoint || '';
    el.model.value = safe.model || '';
    el.key.value = safe.apiKey || '';
    el.remember.checked = Boolean(safe.rememberKey);
    el.key.type = 'password';
    el.keyToggle.textContent = '显示';
    updateAiConfigState();
  }

  function handleProviderChange() {
    const provider = el.provider.value;
    const preset = VISION_PRESETS[provider];
    api.forgetSavedAiKey(aiStorage);
    clearPersistedAiKeyForEndpointChange();
    if (preset) {
      el.endpoint.value = preset.endpoint;
      el.model.value = preset.model;
      el.advanced.open = !preset.endpoint || !preset.model;
    }
    updateAiConfigState();
  }

  function handleEndpointInput() {
    api.forgetSavedAiKey(aiStorage);
    clearPersistedAiKeyForEndpointChange();
    updateAiConfigState();
  }

  function handleRememberChange() {
    if (!el.remember.checked) {
      const removed = api.forgetSavedAiKey(aiStorage);
      /* 取消记住只清存储里的 Key 与勾选，输入框里正在用的会话 Key 保留供本次识图。 */
      el.remember.checked = false;
      if (removed) toast('已取消记住，并清除本机保存的 API Key');
    }
    updateAiConfigState();
  }

  /* 修改 API Key 输入框时，若与已持久化的 Key 不同则先清掉存储里的旧 Key（新 Key 仅在识图且勾选记住时保存）。 */
  function handleKeyInput() {
    try {
      const saved = api.loadAiConfig(aiStorage);
      const current = String(el.key.value || '').trim();
      if (saved && saved.apiKey && saved.apiKey !== current) {
        api.forgetSavedAiKey(aiStorage);
        el.remember.checked = false;
      }
    } catch (error) { /* 清理失败不阻塞输入 */ }
    updateAiConfigState();
  }

  function handleKeyToggle() {
    const keyInput = el.key;
    const show = keyInput.type === 'password';
    keyInput.type = show ? 'text' : 'password';
    el.keyToggle.textContent = show ? '隐藏' : '显示';
  }

  /* ---------- 上传 / 状态 ---------- */

  function renderVisionPreview(prepared, file) {
    el.dropzone.hidden = true;
    el.preview.hidden = false;
    el.previewImg.src = prepared.dataUrl;
    el.fileName.textContent = file.name || '剪贴板截图.jpg';
    const originalKb = Math.max(1, Math.round(file.size / 1024));
    const sentKb = Math.max(1, Math.round(prepared.bytes / 1024));
    const parts = prepared.imageDataUrls.length > 1 ? `分 ${prepared.imageDataUrls.length} 段发送` : '压缩后发送';
    el.fileMeta.textContent = `${prepared.originalWidth} × ${prepared.originalHeight} 像素 · 原图约 ${originalKb} KB · ${parts}，约 ${sentKb} KB`;
  }

  function updateVisionRecognizeButton() {
    const button = el.recognizeBtn;
    if (!button) return;
    button.disabled = state.loading || state.preparing || !state.prepared;
    button.textContent = state.loading ? '正在识图…' : (state.preparing ? '正在处理图片…' : '开始识图');
  }

  function updateVisionControls() {
    const locked = Boolean(state.loading);
    for (const element of [el.replaceBtn, el.removeBtn, el.dropzone, el.fileInput]) {
      if (element) element.disabled = locked;
    }
    const panel = el.dialog.querySelector('.vision-panel');
    if (panel) panel.setAttribute('aria-busy', state.loading || state.preparing ? 'true' : 'false');
    if (el.preparing) el.preparing.hidden = !state.preparing;
  }

  function setVisionLoading(loading, message = '') {
    state.loading = loading;
    el.loading.hidden = !loading;
    if (loading) {
      el.loadingText.textContent = message
        || `正在请求模型，通常需要几秒到几十秒（最长等待 ${Math.round(VISION_REQUEST_TIMEOUT_MS / 1000)} 秒；点取消或关闭窗口会中止）…`;
    }
    updateVisionRecognizeButton();
    updateVisionControls();
  }

  function abortVisionRequest() {
    state.requestToken = (state.requestToken || 0) + 1;
    state.prepareToken = (state.prepareToken || 0) + 1;
    if (state.preparing) state.preparing = false;
    const controller = state.abortController;
    state.abortController = null;
    if (controller) controller.abort();
    if (state.loading) setVisionLoading(false);
    else {
      updateVisionRecognizeButton();
      updateVisionControls();
    }
  }

  function clearVisionError() {
    el.error.hidden = true;
    el.errorText.textContent = '';
    el.errorActions.hidden = true;
    if (el.switchFreeModel) el.switchFreeModel.hidden = true;
    state.parsedDraft = null;
  }

  function showVisionError(message, draft = null) {
    const text = message == null ? '' : String(message);
    el.errorText.textContent = text;
    state.parsedDraft = draft || null;
    el.errorActions.hidden = !draft;
    el.error.hidden = false;
    if (el.switchFreeModel) {
      el.switchFreeModel.hidden = !(el.provider.value === 'openrouter' && /模型|model|429|404|免费|额度/i.test(text));
    }
  }

  function handleSwitchFreeModelClick() {
    const currentModel = String(el.model.value || '').trim();
    el.model.value = currentModel === 'openrouter/free' ? 'google/gemma-4-26b-a4b-it:free' : 'openrouter/free';
    if (el.advanced) el.advanced.open = true;
    updateAiConfigState();
    el.error.hidden = true;
    el.errorText.textContent = '';
    el.errorActions.hidden = true;
    state.parsedDraft = null;
    if (el.switchFreeModel) el.switchFreeModel.hidden = true;
    toast('已切换模型为 ' + el.model.value + '，可点击「开始识图」重试');
    const panel = el.dialog.querySelector('.vision-panel');
    if (panel) panel.scrollTop = 0;
  }

  function setVisionStep(step) {
    const isResult = step === 'result';
    el.uploadStep.hidden = isResult;
    el.resultStep.hidden = !isResult;
    const panel = el.dialog.querySelector('.vision-panel');
    if (panel) panel.scrollTop = 0;
  }

  function resetVisionUpload() {
    state.prepareToken = (state.prepareToken || 0) + 1;
    state.file = null;
    state.prepared = null;
    state.preparing = false;
    state.result = null;
    el.fileInput.value = '';
    el.preview.hidden = true;
    el.dropzone.hidden = false;
    el.previewImg.removeAttribute('src');
    el.fileName.textContent = '';
    el.fileMeta.textContent = '';
    el.preparing.hidden = true;
    clearVisionError();
    setVisionStep('upload');
    updateVisionRecognizeButton();
    updateVisionControls();
  }

  async function handleVisionFile(file) {
    if (!file) return;
    if (state.loading) {
      toast('正在识图，请先取消或等待完成后再更换图片');
      return;
    }
    clearVisionError();
    const token = (state.prepareToken || 0) + 1;
    state.prepareToken = token;
    state.file = null;
    state.prepared = null;
    state.result = null;
    state.preparing = true;
    el.preview.hidden = true;
    el.dropzone.hidden = false;
    updateVisionRecognizeButton();
    updateVisionControls();
    try {
      const prepared = await api.prepareImagePayload(file);
      if (token !== state.prepareToken) return;
      state.file = file;
      state.prepared = prepared;
      renderVisionPreview(prepared, file);
    } catch (error) {
      if (token !== state.prepareToken) return;
      el.preview.hidden = true;
      el.dropzone.hidden = false;
      showVisionError((error && error.message) || '图片处理失败，请换一张图片');
    } finally {
      if (token === state.prepareToken) {
        state.preparing = false;
        updateVisionRecognizeButton();
        updateVisionControls();
      }
    }
  }

  /* ---------- 识别请求 ---------- */

  async function startVisionRecognition() {
    if (destroyed || state.loading || state.preparing) return;
    clearVisionError();
    if (!state.file || !state.prepared) {
      showVisionError('请先选择一张订单截图');
      return;
    }
    const config = readAiConfigForm();
    const configError = api.validateVisionConfig(config);
    if (configError) {
      showVisionError(configError);
      el.configDetails.open = true;
      const isAddressOrModelError = /API 地址|地址格式|https|模型名称|推理接入点/.test(configError);
      if (isAddressOrModelError) el.advanced.open = true;
      const focusTarget = isAddressOrModelError
        ? (/地址|https/.test(configError) ? el.endpoint : el.model)
        : (/API Key/.test(configError) ? el.key : (el.configDetails.querySelector('summary') || el.key));
      if (typeof el.error.scrollIntoView === 'function') {
        try { el.error.scrollIntoView({ block: 'nearest' }); } catch (error) { /* 极简 DOM 忽略 */ }
      }
      if (focusTarget && typeof focusTarget.focus === 'function') {
        try { focusTarget.focus({ preventScroll: true }); } catch (error) { /* 极简 DOM 忽略 */ }
      }
      return;
    }
    if (!privacyNoticeAccepted) {
      const accepted = confirmAction(PRIVACY_NOTICE);
      if (!accepted) return;
      privacyNoticeAccepted = true;
    }
    api.saveAiConfig(config, aiStorage);
    updateAiConfigState();
    const token = (state.requestToken || 0) + 1;
    state.requestToken = token;
    const controller = new AbortController();
    state.abortController = controller;
    const imageDataUrls = state.prepared.imageDataUrls;
    setVisionLoading(true);
    try {
      const response = await api.requestVisionCompletion(config, imageDataUrls, controller.signal, {
        onRetry: info => {
          if (token !== state.requestToken || !state.loading) return;
          if (info.phase === 'wait') {
            const seconds = Math.ceil(info.waitMs / 1000);
            el.loadingText.textContent = info.waitMs > 0
              ? `接口返回 ${info.status}，${seconds} 秒后自动重试（仅一次）…`
              : `接口返回 ${info.status}，正在自动重试（仅一次）…`;
          } else {
            el.loadingText.textContent = `正在重新请求模型（已重试 ${info.attempt} 次）…`;
          }
        }
      });
      if (token !== state.requestToken) return;
      const parsed = extractJsonObject(response.answer);
      state.parsedDraft = parsed;
      const normalized = normalizeVisionRecord(parsed);
      const records = storeRecords();
      const duplicate = records.some(record => record && record.id === normalized.record.id)
        || storeHasRecordId(normalized.record.id);
      const possibleDuplicates = duplicate ? [] : findPossibleDuplicateRecords(normalized.record, records);
      state.result = {
        ...normalized,
        duplicate,
        possibleDuplicates,
        duplicateAcknowledged: false,
        model: config.model,
        elapsedMs: response.elapsedMs
      };
      state.parsedDraft = null;
      renderVisionResult(state.result);
      setVisionStep('result');
    } catch (error) {
      if (token !== state.requestToken) return;
      if (isVisionCancelled(error)) {
        if (el.dialog.open) showVisionError('已取消识图');
      } else {
        const message = (error && error.message) || '识图失败，请稍后重试';
        showVisionError(message, state.parsedDraft);
        /* 超时属于网络/模型速度问题，不自动展开接口设置（旧版会因文案含“模型”而展开）。 */
        if (!isVisionTimeout(error)) {
          let openedDetails = false;
          if (/API Key|API 地址|模型|CORS|跨域|接口返回/.test(message)) {
            el.configDetails.open = true;
            openedDetails = true;
          }
          if (/模型名称|API 地址|CORS|跨域|模型不可用|模型名称\/接入点/.test(message)) {
            el.advanced.open = true;
            openedDetails = true;
          }
          if (openedDetails) {
            if (typeof el.error.scrollIntoView === 'function') {
              try { el.error.scrollIntoView({ block: 'nearest' }); } catch (err) { /* 忽略 */ }
            }
            let focusInput = null;
            if (/API Key/.test(message)) focusInput = el.key;
            else if (/API 地址|CORS|跨域/.test(message)) focusInput = el.endpoint;
            else if (/模型|接口返回/.test(message)) focusInput = el.model;
            if (focusInput && typeof focusInput.focus === 'function') {
              try { focusInput.focus({ preventScroll: true }); } catch (err) { /* 忽略 */ }
            }
          }
        }
      }
    } finally {
      if (state.abortController === controller) {
        state.abortController = null;
        if (token === state.requestToken) setVisionLoading(false);
      }
    }
  }

  function cancelVisionRecognition() {
    if (!state.loading) return false;
    abortVisionRequest();
    if (el.dialog.open) showVisionError('已取消识图');
    return true;
  }

  /* ---------- 结果渲染 / 重复确认 ---------- */

  function describePossibleDuplicates(matches) {
    if (!Array.isArray(matches) || !matches.length) return '';
    const first = matches[0];
    const parts = getDateParts(first.orderedAt);
    const label = [first.brand, first.shop, first.item && first.item.name].filter(Boolean).join(' · ');
    const time = parts ? `${parts.year}-${parts.month}-${parts.day} ${parts.hour}:${parts.minute}` : '';
    const paid = first.totals && first.totals.paid != null ? first.totals.paid : (first.item && first.item.paidPrice);
    const summary = [label, time, `¥${formatMoney(paid)}`].filter(Boolean).join(' · ');
    return matches.length > 1
      ? `本地账本里发现 ${matches.length} 条可能重复的记录，例如：${summary}。`
      : `本地账本里已有相似记录：${summary}。`;
  }

  function updateVisionDuplicateNotice(result) {
    const warn = $('visionDuplicateWarn');
    if (!warn) return;
    const matches = result && !result.duplicate && Array.isArray(result.possibleDuplicates) ? result.possibleDuplicates : [];
    if (!matches.length) {
      warn.hidden = true;
      warn.textContent = '';
      return;
    }
    warn.hidden = false;
    warn.textContent = `可能重复：${describePossibleDuplicates(matches)}请核对品牌、门店、下单时间、品名和实付金额；如果确认不是同一单，请再次点击按钮确认入账。`;
  }

  function updateVisionConfirmButton(result) {
    const button = el.confirmBtn;
    if (!button) return;
    if (result.duplicate) {
      button.disabled = true;
      button.textContent = '已存在，无需入账';
      return;
    }
    const hasPossible = Array.isArray(result.possibleDuplicates) && result.possibleDuplicates.length > 0;
    button.disabled = false;
    if (!hasPossible) button.textContent = '确认入账';
    else button.textContent = result.duplicateAcknowledged ? '确认仍要入账' : '可能重复，仍要入账';
  }

  function renderVisionResult(result) {
    const record = result.record;
    const parts = getDateParts(record.orderedAt);
    /* 标题已含杯型、温度不重复作为规格胶囊，规格 chips 只展示 item.specs 中的口味/配料。 */
    const specs = [...new Set((Array.isArray(record.item.specs) ? record.item.specs : []).filter(Boolean))];
    const hasFees = toCents(record.fees.packaging) > 0 || toCents(record.fees.deliveryOriginal) > 0;
    const discountParts = [
      { label: '商品优惠', value: record.discounts.item },
      { label: '配送费优惠', value: record.discounts.delivery },
      { label: '优惠', value: record.discounts.coupon }
    ].filter(part => toCents(part.value) > 0);
    const breakdownRows = [`<div class="receipt-row"><span>商品原价</span><span>¥${formatMoney(record.item.originalPrice)}</span></div>`];
    if (toCents(record.fees.packaging) > 0) {
      breakdownRows.push(`<div class="receipt-row"><span>打包费</span><span>¥${formatMoney(record.fees.packaging)}</span></div>`);
    }
    if (toCents(record.fees.deliveryOriginal) > 0) {
      breakdownRows.push(`<div class="receipt-row"><span>配送费</span><span>¥${formatMoney(record.fees.deliveryOriginal)}</span></div>`);
    }
    if (hasFees) {
      breakdownRows.push(`<div class="receipt-row is-sub"><span>总价</span><span>¥${formatMoney(record.totals.original)}</span></div>`);
    }
    for (const part of discountParts) {
      breakdownRows.push(`<div class="receipt-row discount"><span>${esc(part.label)}</span><span>−¥${formatMoney(part.value)}</span></div>`);
    }
    if (discountParts.length > 1) {
      breakdownRows.push(`<div class="receipt-row is-sub discount"><span>总优惠</span><span>−¥${formatMoney(record.totals.discount)}</span></div>`);
    }
    if (!hasFees && !discountParts.length) {
      breakdownRows.push(`<div class="receipt-row is-sub"><span>总价 / 实付</span><span>¥${formatMoney(record.totals.paid)}</span></div>`);
    }
    const dateText = parts ? `${parts.year}-${parts.month}-${parts.day} ${parts.hour}:${parts.minute}` : '待补充';
    const platformText = [record.platform, record.fulfillment].filter(Boolean).join(' · ') || '未识别';
    const isGeneratedId = /^ai-/.test(record.id);
    const needsDetails = !result.duplicate && (!record.item.name || !record.orderedAt);
    const confirmButton = el.confirmBtn;
    el.resultError.hidden = true;
    confirmButton.disabled = result.duplicate;
    confirmButton.textContent = result.duplicate ? '已存在，无需入账' : '确认入账';
    el.resultContent.innerHTML = `
      <div class="vision-result-top">
        <div class="vision-result-main">
          <span class="vision-ai-tag">核对订单信息</span>
          <h3>${esc(record.item.name || '待补充咖啡名称')}${record.item.size ? `<span>${esc(record.item.size)}</span>` : ''}</h3>
          <p>${esc(record.brand)}${record.shop ? ' · ' + esc(record.shop) : ''}</p>
        </div>
        <div class="vision-result-price"><span>实付</span><strong>¥${formatMoney(record.totals.paid)}</strong></div>
      </div>
      ${specs.length ? `<div class="vision-result-chips">${specs.map(spec => `<span class="receipt-chip">${esc(spec)}</span>`).join('')}</div>` : ''}
      <div class="vision-result-grid">
        <div><span>下单时间</span><strong>${esc(dateText)}</strong></div>
        <div><span>${isGeneratedId ? '记录编号' : '订单号'}</span><strong>${esc(record.id)}</strong></div>
        <div><span>平台 / 配送</span><strong>${esc(platformText)}</strong></div>
        <div><span>总价 / 优惠</span><strong>¥${formatMoney(record.totals.original)} / −¥${formatMoney(record.totals.discount)}</strong></div>
      </div>
      ${needsDetails ? `
        <div class="form-grid vision-repair">
          ${record.item.name ? '' : '<label class="field"><span>咖啡名称</span><input id="visionResultName" type="text" maxlength="60" autocomplete="off" required></label>'}
          ${record.orderedAt ? '' : '<label class="field"><span>下单时间（北京时间）</span><input id="visionResultOrderedAt" type="datetime-local" required></label>'}
        </div>` : ''}
      <details class="vision-breakdown">
        <summary>查看金额明细</summary>
        ${breakdownRows.join('')}
      </details>
      ${result.simplified ? '<p class="vision-warn">费用明细不完整，已按总价与实付金额整理为简化记录，请核对后再入账。</p>' : ''}
      ${result.duplicate ? `<p class="vision-warn vision-warn-error">订单号 ${esc(record.id)} 已经在账本里，这张截图可能重复了，无需再次入账。</p>` : ''}
      <p class="vision-warn vision-warn-error" id="visionDuplicateWarn" role="alert" hidden></p>
      <p class="vision-source">模型：${esc(result.model || '未记录')}${result.elapsedMs ? ` · 用时 ${(result.elapsedMs / 1000).toFixed(1)} 秒` : ''} · 识别结果尚未保存，确认后才会写入账本</p>`;
    updateVisionDuplicateNotice(result);
    updateVisionConfirmButton(result);
  }

  function handleResultInput(event) {
    const target = event && event.target;
    if (!target || (target.id !== 'visionResultName' && target.id !== 'visionResultOrderedAt')) return;
    if (!state.result) return;
    const errorEl = $('visionResultError');
    if (errorEl && !errorEl.hidden) {
      errorEl.hidden = true;
      errorEl.textContent = '';
    }
    state.result.duplicateAcknowledged = false;
    if (Array.isArray(state.result.possibleDuplicates) && state.result.possibleDuplicates.length) {
      updateVisionConfirmButton(state.result);
    }
  }

  function confirmVisionRecord() {
    if (storeReadOnly()) {
      toast(READONLY_TOAST);
      return false;
    }
    const result = state.result;
    if (!result || result.duplicate) return false;
    const nameInput = $('visionResultName');
    const dateInput = $('visionResultOrderedAt');
    const name = nameInput ? sanitizeText(nameInput.value, 60) : result.record.item.name;
    const orderedAt = dateInput ? normalizeVisionOrderedAt(dateInput.value) : result.record.orderedAt;
    const error = el.resultError;
    if (!name || !orderedAt) {
      error.textContent = name ? '请按截图填写完整的下单日期和时间。' : '请按截图填写咖啡名称。';
      error.hidden = false;
      const focusTarget = name ? dateInput : nameInput;
      if (focusTarget && typeof focusTarget.focus === 'function') focusTarget.focus();
      return false;
    }
    error.hidden = true;
    const record = normalizeRecord({ ...result.record, orderedAt, item: { ...result.record.item, name } }, 'ai');
    if (!isValidRecord(record)) {
      toast('识别结果校验未通过，请重新识别');
      return false;
    }
    const existingRecords = storeRecords();
    if (existingRecords.some(existing => existing && existing.id === result.record.id) || storeHasRecordId(result.record.id)) {
      result.duplicate = true;
      result.possibleDuplicates = [];
      result.duplicateAcknowledged = false;
      updateVisionDuplicateNotice(result);
      updateVisionConfirmButton(result);
      toast('这张订单已经在账本里了');
      return false;
    }
    const possibleDuplicates = findPossibleDuplicateRecords(record, existingRecords);
    if (possibleDuplicates.length) {
      result.possibleDuplicates = possibleDuplicates;
      if (!result.duplicateAcknowledged) {
        result.duplicateAcknowledged = true;
        updateVisionDuplicateNotice(result);
        updateVisionConfirmButton(result);
        toast('发现相似记录，请核对下方提示，确认不是同一单后再点一次');
        return false;
      }
    } else {
      result.possibleDuplicates = [];
    }
    let outcome;
    try {
      outcome = store.addRecord(record);
    } catch (storeError) {
      console.error('[一杯志] 识图入账失败：', storeError);
      toast(SAVE_FAILED_TOAST);
      return false;
    }
    if (!outcome || !outcome.ok) {
      if (outcome && outcome.readOnly) {
        toast(READONLY_TOAST);
        return false;
      }
      if (outcome && outcome.reason === 'duplicate-id') {
        result.duplicate = true;
        result.possibleDuplicates = [];
        result.duplicateAcknowledged = false;
        updateVisionDuplicateNotice(result);
        updateVisionConfirmButton(result);
        toast('这张订单已经在账本里了');
        return false;
      }
      toast((outcome && outcome.error) || SAVE_FAILED_TOAST);
      return false;
    }
    const savedRecord = outcome.record && typeof outcome.record === 'object' ? outcome.record : record;
    closeVisionDialog();
    invokeCallback('onSaved', onSaved, savedRecord);
    toast(outcome.saved ? '已识图入账' : '已识图入账，但浏览器本地存储不可用，关闭页面后不会保留');
    return true;
  }

  /* ---------- 打开 / 关闭 / 回调 ---------- */

  function openVisionDialog() {
    if (destroyed) return false;
    abortVisionRequest();
    resetVisionUpload();
    updateAiConfigState();
    /* 默认收起接口设置与高级设置，打开即看到大图上传框；仅报错时再展开。 */
    el.configDetails.open = false;
    el.advanced.open = false;
    openModal(el.dialog);
    if (focusTimer !== null) {
      window.clearTimeout(focusTimer);
      focusTimer = null;
    }
    focusTimer = window.setTimeout(() => {
      focusTimer = null;
      if (destroyed || !el.dialog.open) return;
      const panel = el.dialog.querySelector('.vision-panel');
      if (panel) panel.scrollTop = 0;
      if (typeof el.dropzone.focus === 'function') el.dropzone.focus({ preventScroll: true });
    }, FOCUS_DELAY_MS);
    return true;
  }

  function closeVisionDialog() {
    abortVisionRequest();
    closeModal(el.dialog);
  }

  function handleBack() {
    clearVisionError();
    state.result = null;
    setVisionStep('upload');
    updateVisionRecognizeButton();
  }

  /* “手动记一杯”：先关闭识图弹窗（中止请求），再由 app 打开空白手动表单。 */
  function handleManualEntry() {
    closeVisionDialog();
    invokeCallback('onManualEntry', onManualEntry);
  }

  /* “补全识别结果”：把模型返回的原始 parsedDraft 交给 app（entry-form.openFromVisionDraft）。 */
  function handleDraftFallback() {
    const draft = state.parsedDraft;
    if (!draft || typeof draft !== 'object') return;
    state.parsedDraft = null;
    closeVisionDialog();
    invokeCallback('onDraftFallback', onDraftFallback, draft);
  }

  /* ---------- 事件处理 ---------- */

  function handleRemoveClick() {
    if (state.loading) return;
    resetVisionUpload();
    if (typeof el.dropzone.focus === 'function') el.dropzone.focus();
  }

  function handleFileInputChange() {
    const file = el.fileInput.files && el.fileInput.files[0];
    el.fileInput.value = '';
    if (state.loading) {
      toast('正在识图，请先取消或等待完成后再更换图片');
      return;
    }
    if (file) handleVisionFile(file);
  }

  function handleDropzoneDragEnter(event) {
    event.preventDefault();
    if (!el.uploadStep.hidden && !state.loading) el.dropzone.classList.add('is-dragover');
  }

  function handleDropzoneDragOver(event) {
    event.preventDefault();
    if (!el.uploadStep.hidden && !state.loading) el.dropzone.classList.add('is-dragover');
  }

  function handleDropzoneDragLeave() {
    el.dropzone.classList.remove('is-dragover');
  }

  function handleDialogDragOver(event) {
    if (!el.uploadStep.hidden) event.preventDefault();
  }

  function handleDialogDrop(event) {
    if (el.uploadStep.hidden) return;
    event.preventDefault();
    el.dropzone.classList.remove('is-dragover');
    if (state.loading) {
      toast('正在识图，请先取消或等待完成后再更换图片');
      return;
    }
    const file = event.dataTransfer && event.dataTransfer.files && event.dataTransfer.files[0];
    if (file) handleVisionFile(file);
  }

  function handleDialogPaste(event) {
    if (el.uploadStep.hidden) return;
    const items = event.clipboardData && event.clipboardData.items ? [...event.clipboardData.items] : [];
    const imageItem = items.find(item => item && item.type && item.type.startsWith('image/'));
    if (!imageItem) return;
    event.preventDefault();
    if (state.loading) {
      toast('正在识图，请先取消或等待完成后再更换图片');
      return;
    }
    const file = imageItem.getAsFile();
    if (!file) return;
    handleVisionFile(file);
  }

  function handleDialogClick(event) {
    if (event.target === el.dialog) closeVisionDialog();
  }

  function handleDialogClose() {
    abortVisionRequest();
    if (!document.querySelector('dialog[open]')) document.documentElement.classList.remove('modal-open');
  }

  /* ---------- 绑定 ---------- */

  function bind() {
    if (bound || destroyed) return;
    bound = true;
    bindEvent(el.closeBtn, 'click', closeVisionDialog);
    bindEvent(el.manualBtn, 'click', handleManualEntry);
    bindEvent(el.recognizeBtn, 'click', startVisionRecognition);
    bindEvent(el.cancelBtn, 'click', cancelVisionRecognition);
    bindEvent(el.confirmBtn, 'click', confirmVisionRecord);
    bindEvent(el.backBtn, 'click', handleBack);
    bindEvent(el.manualFallback, 'click', handleDraftFallback);
    if (el.switchFreeModel) bindEvent(el.switchFreeModel, 'click', handleSwitchFreeModelClick);
    bindEvent(el.resultContent, 'input', handleResultInput);

    bindEvent(el.dropzone, 'click', () => el.fileInput.click());
    bindEvent(el.replaceBtn, 'click', () => el.fileInput.click());
    bindEvent(el.removeBtn, 'click', handleRemoveClick);
    bindEvent(el.fileInput, 'change', handleFileInputChange);
    bindEvent(el.dropzone, 'dragenter', handleDropzoneDragEnter);
    bindEvent(el.dropzone, 'dragover', handleDropzoneDragOver);
    bindEvent(el.dropzone, 'dragleave', handleDropzoneDragLeave);
    bindEvent(el.dialog, 'dragover', handleDialogDragOver);
    bindEvent(el.dialog, 'drop', handleDialogDrop);
    bindEvent(el.dialog, 'paste', handleDialogPaste);
    bindEvent(el.dialog, 'click', handleDialogClick);
    bindEvent(el.dialog, 'close', handleDialogClose);

    bindEvent(el.provider, 'change', handleProviderChange);
    bindEvent(el.endpoint, 'input', handleEndpointInput);
    bindEvent(el.model, 'input', updateAiConfigState);
    bindEvent(el.key, 'input', handleKeyInput);
    bindEvent(el.remember, 'change', handleRememberChange);
    bindEvent(el.keyToggle, 'click', handleKeyToggle);
  }

  function destroy() {
    if (destroyed) return;
    destroyed = true;
    abortVisionRequest();
    for (const [target, type, handler] of listeners.splice(0)) {
      if (target && typeof target.removeEventListener === 'function') target.removeEventListener(type, handler);
    }
    bound = false;
    if (focusTimer !== null) {
      window.clearTimeout(focusTimer);
      focusTimer = null;
    }
    if (el.dialog.open) closeModal(el.dialog);
    if (!document.querySelector('dialog[open]')) document.documentElement.classList.remove('modal-open');
  }

  /* 初始化：像旧版启动时一样把已保存的 AI 配置填入表单，并绑定一次事件。 */
  applyAiConfigToForm(api.loadAiConfig(aiStorage));
  bind();

  return {
    open: openVisionDialog,
    close: closeVisionDialog,
    bind,
    cancel: cancelVisionRecognition,
    destroy
  };
}

export default createVisionDialog;
