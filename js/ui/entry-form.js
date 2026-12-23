/* 手动记录 / 编辑表单控制器。
 *
 * 用法（app.js 组合根）：
 *   const entryForm = createEntryForm({
 *     storage,                       // services/storage.js 的实例（需要 upsertRecord / getRecord / isReadOnly）
 *     onSaved(result) { ... },       // 保存成功后：重置筛选、调用各视图重新渲染
 *     notify: showToast              // 可选，默认 dom.js 的 showToast；测试可注入
 *   });
 *   // 工厂默认已在表单上绑定一次 submit、关闭/取消按钮与金额输入监听（autoBind:false 可关闭）
 *   addBtn.addEventListener('click', () => entryForm.open());
 *   editBtn.addEventListener('click', () => entryForm.open(storage.getRecord(id)));
 *   visionFallback.addEventListener('click', () => entryForm.openFromVisionDraft(draft));
 *
 * 规则：
 *   - 新记录默认：大杯、热、当前北京时间；编辑预填：原值，金额取 totals.paid / totals.original；
 *   - 编辑保存走 domain 的 buildEditedRecord：只改名字等基础信息时金额明细、数量、平台、配送、状态、
 *     来源等元数据保持不变；真的改了金额才按 domain 规则重算，并在表单里用 fAmountHint 提前提示；
 *   - 识图“补全识别结果”草稿：createVisionDraftEntry → 以新增手动记录方式保存（无 id、source 为 manual）；
 *   - 本机账本损坏只读（storage.isReadOnly() / loadIssue）时拒绝打开并提示，不弹表单；
 *   - 不直接访问 localStorage，不直接调用 GitHub / 模型接口；只读写 #entryDialog 内固定 id 的表单字段。
 */
import { showToast, openModal, closeModal } from './dom.js';
import { normalizeTemperature, roundMoney } from '../domain/format.js';
import {
  validateEntryValues, validateRecord, createManualRecord, buildEditedRecord,
  createVisionDraftEntry, entryAmountChangeKind, getEntryAmountHint, getEntryAmountPrefill,
  toDateTimeInputValue, nowDateTimeInputValue
} from '../domain/records.js';

/* 旧版 ensureLocalWritable 的提示文案（只读保护时所有打开/保存入口共用）。 */
export const READONLY_TOAST = '本机账本需要先恢复或重置，暂时不能修改。请先导出原始数据，再点「确认重置本机数据」。';
export const RECORD_INVALID_TOAST = '这条记录的数据不完整，请检查金额后再保存';
export const SAVE_FAILED_TOAST = '保存失败，请稍后重试';
export const DRAFT_OPEN_DELAY_MS = 80;

export const ENTRY_COPY = Object.freeze({
  newTitle: '记一杯咖啡',
  newSub: '手动记录一杯咖啡，带 * 为必填。',
  newSave: '保存',
  editTitle: '编辑这一杯',
  editSub: '修改带 * 的必填项后保存。',
  editSave: '保存',
  draftTitle: '补充识别结果',
  draftSub: '模型返回的信息不完整，请核对并补充后保存。',
  draftSave: '保存'
});

/* 保存成功 / 本地存储不可用时的 toast 文案（保持旧版逐字一致）。 */
export function entrySavedMessage({ saved, existing, amountChangeKind } = {}) {
  if (!saved) return '已记下，但浏览器本地存储不可用，关闭页面后不会保留';
  if (existing) {
    if (amountChangeKind === 'simplify') return '已更新这一杯；金额已按简化方式重算，原费用明细已清零';
    if (amountChangeKind === 'update') return '已更新这一杯；金额已按新金额更新';
    return '已更新这一杯';
  }
  return '已记下这一杯';
}

/**
 * @param {object} options
 * @param {object} options.storage 账本存储服务（需含 upsertRecord；可选 getRecord / isReadOnly）
 * @param {(result: object) => void} [options.onSaved] 保存并关闭弹窗后的回调（app 在此重置筛选、重新渲染）
 * @param {(message: string) => void} [options.notify=dom.showToast] toast 提示注入
 * @param {Document} [options.documentRef=document] 可注入 document（测试用）
 * @param {HTMLDialogElement} [options.entryDialog] 可注入弹窗元素（缺省取 #entryDialog）
 * @param {HTMLFormElement} [options.entryForm] 可注入表单元素（缺省取 #entryForm）
 * @param {boolean} [options.autoBind=true] 是否自动绑定表单事件（submit / 关闭取消按钮 / 金额输入）
 * @param {number} [options.draftOpenDelayMs=80] 识图草稿关闭识图弹窗后再打开表单的延迟
 */
export function createEntryForm(options = {}) {
  const opts = options && typeof options === 'object' ? options : {};
  const doc = opts.documentRef || (typeof document !== 'undefined' ? document : null);
  if (!doc || typeof doc.getElementById !== 'function') {
    throw new TypeError('createEntryForm：需要可用的 document（可通过 documentRef 注入）');
  }
  const storage = opts.storage || null;
  if (!storage || typeof storage.upsertRecord !== 'function') {
    throw new TypeError('createEntryForm：需要注入 storage 服务（含 upsertRecord）');
  }
  const notify = typeof opts.notify === 'function'
    ? opts.notify
    : (typeof showToast === 'function' ? showToast : () => {});
  const onSaved = typeof opts.onSaved === 'function' ? opts.onSaved : null;
  const entryDialog = opts.entryDialog || doc.getElementById('entryDialog');
  const entryForm = opts.entryForm || doc.getElementById('entryForm');
  if (!entryDialog || !entryForm) {
    throw new TypeError('createEntryForm：找不到 #entryDialog 或 #entryForm');
  }
  const delayDefault = Number.isFinite(opts.draftOpenDelayMs) ? Math.max(0, opts.draftOpenDelayMs) : DRAFT_OPEN_DELAY_MS;
  const autoBind = opts.autoBind !== false;

  const byId = id => doc.getElementById(id) || null;
  const listeners = [];
  let editState = null; // { existingId, originalTemperature, initialFormTemp }
  let draftTimer = null;
  let focusTimer = null;

  function bind(target, type, handler) {
    if (!target || typeof target.addEventListener !== 'function') return;
    target.addEventListener(type, handler);
    listeners.push([target, type, handler]);
  }

  /* ---------- 存储读取（只读） ---------- */

  function isLocked() {
    if (typeof storage.isReadOnly === 'function') return !!storage.isReadOnly();
    return !!storage.loadIssue;
  }

  function findRecord(id) {
    if (!id) return null;
    if (typeof storage.getRecord === 'function') {
      const found = storage.getRecord(id);
      return found && typeof found === 'object' ? found : null;
    }
    if (typeof storage.getRecords === 'function') {
      const list = storage.getRecords();
      return Array.isArray(list) ? (list.find(record => record && record.id === id) || null) : null;
    }
    return null;
  }

  /* ---------- 表单字段读写 ---------- */

  function setFieldValue(id, value) {
    const el = byId(id);
    if (el) el.value = value == null ? '' : String(value);
  }

  function getFieldValue(id) {
    const el = byId(id);
    return el && el.value != null ? String(el.value) : '';
  }

  function setText(id, value) {
    const el = byId(id);
    if (el) el.textContent = String(value);
  }

  /* fSize 是 select 下拉框：若旧记录自定义杯型不在现有 option 里，动态补一个 option 再选中，避免变空。 */
  function setSizeFieldValue(value) {
    const sizeSelect = byId('fSize');
    if (!sizeSelect) return;
    const text = value == null ? '' : String(value);
    let options = [];
    if (typeof sizeSelect.querySelectorAll === 'function') {
      options = Array.from(sizeSelect.querySelectorAll('option'));
    } else if (sizeSelect.options && typeof sizeSelect.options.length === 'number') {
      options = Array.from(sizeSelect.options);
    }
    const exists = options.some(option => String(option.value == null ? '' : option.value) === text);
    if (!exists && text) {
      let option = null;
      if (typeof doc.createElement === 'function') {
        option = doc.createElement('option');
      } else {
        option = { value: text, textContent: text, selected: false };
      }
      option.value = text;
      if ('textContent' in option) option.textContent = text;
      if (typeof sizeSelect.appendChild === 'function') sizeSelect.appendChild(option);
      else if (typeof sizeSelect.append === 'function') sizeSelect.append(option);
      else if (typeof sizeSelect.add === 'function') sizeSelect.add(option);
    }
    sizeSelect.value = text;
    for (const option of options) {
      option.selected = String(option.value == null ? '' : option.value) === text;
    }
    if (text && String(sizeSelect.value) !== text) sizeSelect.value = text;
  }

  function getTemperatureRadios() {
    if (typeof entryForm.querySelectorAll !== 'function') return [];
    return Array.from(entryForm.querySelectorAll('input[name="temperature"]'));
  }

  function readValues() {
    const checked = getTemperatureRadios().find(radio => radio.checked);
    return {
      name: getFieldValue('fName'),
      brand: getFieldValue('fBrand'),
      shop: getFieldValue('fShop'),
      orderedAt: getFieldValue('fTime'),
      size: getFieldValue('fSize'),
      temperature: checked && checked.value != null ? String(checked.value) : '',
      specs: getFieldValue('fSpecs'),
      paid: getFieldValue('fPaid'),
      original: getFieldValue('fOriginal'),
      remark: getFieldValue('fNote')
    };
  }

  /* ---------- 校验错误展示（保持旧版字段映射与焦点行为） ---------- */

  function clearFormErrors() {
    if (typeof entryForm.querySelectorAll !== 'function') return;
    Array.from(entryForm.querySelectorAll('.field-error')).forEach(el => { el.textContent = ''; });
    Array.from(entryForm.querySelectorAll('[aria-invalid="true"]')).forEach(el => { el.removeAttribute('aria-invalid'); });
  }

  function showFormErrors(errors) {
    const inputIds = { name: 'fName', orderedAt: 'fTime', paid: 'fPaid', original: 'fOriginal' };
    let firstInput = null;
    for (const [key, message] of Object.entries(errors || {})) {
      const errorEl = typeof entryForm.querySelector === 'function'
        ? entryForm.querySelector(`.field-error[data-error-for="${key}"]`)
        : null;
      if (errorEl) errorEl.textContent = message;
      const input = inputIds[key] ? byId(inputIds[key]) : null;
      if (input) {
        input.setAttribute('aria-invalid', 'true');
        if (!firstInput) firstInput = input;
      } else if (!firstInput && key === 'temperature' && typeof entryForm.querySelector === 'function') {
        firstInput = entryForm.querySelector('input[name="temperature"]');
      }
    }
    if (firstInput && typeof firstInput.focus === 'function') firstInput.focus();
  }

  /* ---------- 金额改动提示 ---------- */

  function updateEntryAmountHint() {
    const hint = byId('fAmountHint');
    if (!hint) return '';
    const existing = editState && editState.existingId ? findRecord(editState.existingId) : null;
    let message = '';
    if (existing) {
      const paidText = getFieldValue('fPaid').trim();
      const originalText = getFieldValue('fOriginal').trim();
      const paid = paidText === '' ? NaN : Number(paidText);
      /* 原价留空按未改原价理解（用原 totals.original 比较），不误导用户会清零明细。 */
      const original = originalText === '' ? (existing.totals ? existing.totals.original : paid) : Number(originalText);
      if (Number.isFinite(paid) && Number.isFinite(original)) {
        message = getEntryAmountHint(existing, paid, original) || '';
      }
    }
    hint.textContent = message;
    hint.hidden = !message;
    return message;
  }

  /* ---------- 打开 / 关闭 ---------- */

  /**
   * 打开手动记录/编辑表单。
   * @param {object|string|null} [recordOrId=null] 记录对象（编辑预填）、记录 id（编辑）或 null（新增）
   * @param {{ mode?: 'normal'|'draft' }} [openOptions] mode:'draft' 时把第一个参数当识图草稿，
   *        经 createVisionDraftEntry 转成表单草稿并按「新增」保存
   * @returns {boolean} 是否真正打开（只读保护或参数无效时返回 false）
   */
  function open(recordOrId = null, openOptions = {}) {
    const openOpts = openOptions && typeof openOptions === 'object' ? openOptions : {};
    const mode = openOpts.mode === 'draft' ? 'draft' : 'normal';
    if (isLocked()) {
      notify(READONLY_TOAST);
      return false;
    }

    let source = recordOrId;
    if (mode === 'draft') {
      if (!source || typeof source !== 'object') return false;
      source = createVisionDraftEntry(source);
    } else {
      if (typeof source === 'string') {
        source = findRecord(source);
        if (!source) return false;
      }
      if (source != null && (typeof source !== 'object' || !source.item)) source = null;
    }

    if (typeof entryForm.reset === 'function') entryForm.reset();
    clearFormErrors();

    const editingId = mode !== 'draft' && source && source.id ? String(source.id) : '';
    editState = editingId
      ? { existingId: editingId, originalTemperature: '', initialFormTemp: '' }
      : null;
    setFieldValue('formRecordId', editingId);

    const copy = mode === 'draft'
      ? { title: ENTRY_COPY.draftTitle, sub: ENTRY_COPY.draftSub, save: ENTRY_COPY.draftSave }
      : (source
          ? { title: ENTRY_COPY.editTitle, sub: ENTRY_COPY.editSub, save: ENTRY_COPY.editSave }
          : { title: ENTRY_COPY.newTitle, sub: ENTRY_COPY.newSub, save: ENTRY_COPY.newSave });
    setText('entryDialogTitle', copy.title);
    setText('entryFormSub', copy.sub);
    setText('saveEntryBtn', copy.save);

    if (source) {
      const item = source.item || {};
      const specs = Array.isArray(item.specs) ? item.specs : [];
      setFieldValue('fName', item.name == null ? '' : item.name);
      setFieldValue('fBrand', source.brand === '自记咖啡' ? '' : (source.brand == null ? '' : source.brand));
      setFieldValue('fShop', source.shop == null ? '' : source.shop);
      setFieldValue('fTime', toDateTimeInputValue(source.orderedAt));
      setSizeFieldValue(item.size == null ? '' : item.size);
      setFieldValue('fSpecs', specs.join('、'));
      const amountPrefill = getEntryAmountPrefill(source);
      setFieldValue('fPaid', amountPrefill.paid);
      setFieldValue('fOriginal', amountPrefill.original);
      setFieldValue('fNote', source.remark == null ? '' : source.remark);
      const radios = getTemperatureRadios();
      const currentTemperature = normalizeTemperature(item.temperature);
      const knownTemperature = ['热', '冰', '常温'].includes(currentTemperature) ? currentTemperature : '';
      const targetTemp = mode === 'draft' && !knownTemperature ? '热' : knownTemperature;
      let matched = false;
      radios.forEach(radio => {
        radio.checked = radio.value === targetTemp;
        if (radio.checked) matched = true;
      });
      if (!matched && radios.length) radios[0].checked = true;
      if (editState) {
        editState.originalTemperature = item.temperature == null ? '' : item.temperature;
        const checked = radios.find(radio => radio.checked);
        editState.initialFormTemp = checked && checked.value != null ? String(checked.value) : '';
      }
    } else {
      setSizeFieldValue('大杯');
      setFieldValue('fTime', nowDateTimeInputValue());
      const radios = getTemperatureRadios();
      let matchedHot = false;
      radios.forEach(radio => {
        radio.checked = radio.value === '热';
        if (radio.checked) matchedHot = true;
      });
      if (!matchedHot && radios.length) radios[0].checked = true;
    }

    updateEntryAmountHint();
    openModal(entryDialog);
    const scroller = (typeof entryDialog.querySelector === 'function' ? entryDialog.querySelector('.entry-form') : null) || entryForm;
    if (scroller) scroller.scrollTop = 0;
    if (focusTimer !== null) {
      if (typeof clearTimeout === 'function') clearTimeout(focusTimer);
      focusTimer = null;
    }
    focusTimer = setTimeout(() => {
      focusTimer = null;
      if (!entryDialog.open) return;
      /* 手机/平板等粗指针设备不自动弹软键盘遮住表单；桌面鼠标设备保留自动聚焦。 */
      const coarse = typeof window !== 'undefined' && typeof window.matchMedia === 'function'
        && window.matchMedia('(pointer: coarse)').matches;
      if (coarse) return;
      const nameInput = byId('fName');
      if (nameInput && typeof nameInput.focus === 'function') nameInput.focus({ preventScroll: true });
    }, 40);
    return true;
  }

  /**
   * 识图结果不完整 → 关闭识图弹窗 → 延迟 80ms 后在手动表单里“补全识别结果”。
   * 与旧版一致：延迟后若识图弹窗又被打开则放弃；只读保护时拒绝并提示。
   * @param {object} draft 模型返回的原始草稿（交给 createVisionDraftEntry）
   * @param {{ delayMs?: number, isBlocked?: () => boolean }} [draftOptions] 测试可缩短延迟或注入拦截
   * @returns {Promise<boolean>} 是否打开成功
   */
  function openFromVisionDraft(draft, draftOptions = {}) {
    const draftOpts = draftOptions && typeof draftOptions === 'object' ? draftOptions : {};
    if (!draft || typeof draft !== 'object') return Promise.resolve(false);
    if (isLocked()) {
      notify(READONLY_TOAST);
      return Promise.resolve(false);
    }
    /* 旧版在打开补全表单前先关闭识图弹窗；若弹窗自己的 close 事件负责清理状态，这里也会触发。 */
    const visionDialog = byId('visionDialog');
    if (visionDialog) closeModal(visionDialog);
    const delay = Number.isFinite(draftOpts.delayMs) ? Math.max(0, Number(draftOpts.delayMs)) : delayDefault;
    const isBlocked = typeof draftOpts.isBlocked === 'function'
      ? draftOpts.isBlocked
      : () => {
          const currentVision = byId('visionDialog');
          return !!(currentVision && currentVision.open);
        };
    return new Promise(resolve => {
      if (draftTimer !== null) {
        clearTimeout(draftTimer);
        draftTimer = null;
      }
      const run = () => {
        draftTimer = null;
        if (isBlocked()) { resolve(false); return; }
        if (isLocked()) { notify(READONLY_TOAST); resolve(false); return; }
        /* open(mode:'draft') 内部经 createVisionDraftEntry 转成表单草稿，并按“新增”保存。 */
        resolve(open(draft, { mode: 'draft' }));
      };
      if (delay > 0) draftTimer = setTimeout(run, delay);
      else run();
    });
  }

  function close() {
    closeModal(entryDialog);
  }

  /* ---------- 提交保存 ---------- */

  function submit(event) {
    if (event && typeof event.preventDefault === 'function') event.preventDefault();
    if (isLocked()) {
      notify(READONLY_TOAST);
      return { ok: false, readOnly: true };
    }
    clearFormErrors();
    const values = readValues();
    const errors = validateEntryValues(values);
    if (Object.keys(errors).length) {
      showFormErrors(errors);
      return { ok: false, errors };
    }

    const editingId = editState && editState.existingId ? editState.existingId : '';
    const existing = editingId ? findRecord(editingId) : null;
    const paid = roundMoney(Number(values.paid));
    const original = values.original.trim() === ''
      ? (existing && existing.totals && existing.totals.original != null ? existing.totals.original : paid)
      : roundMoney(Number(values.original));
    const amountChangeKind = existing ? entryAmountChangeKind(existing, paid, original) : '';

    let record;
    try {
      record = existing ? buildEditedRecord(existing, values) : createManualRecord(values);
    } catch (error) {
      console.error('[一杯志] 记录构建失败：', error);
      notify(RECORD_INVALID_TOAST);
      return { ok: false, errors: { record: RECORD_INVALID_TOAST } };
    }
    const recordErrors = validateRecord(record);
    if (recordErrors.length) {
      console.error('[一杯志] 记录校验失败：', recordErrors);
      notify(RECORD_INVALID_TOAST);
      return { ok: false, errors: { record: RECORD_INVALID_TOAST }, recordErrors };
    }

    let result;
    try {
      result = storage.upsertRecord(record);
    } catch (error) {
      console.error('[一杯志] 保存记录失败：', error);
      notify(SAVE_FAILED_TOAST);
      return { ok: false, error: SAVE_FAILED_TOAST };
    }
    if (!result || !result.ok) {
      const readOnly = !!(result && result.readOnly);
      const message = readOnly ? READONLY_TOAST : ((result && result.error) || SAVE_FAILED_TOAST);
      notify(message);
      return { ok: false, readOnly, error: message };
    }

    const payload = {
      ok: true,
      record: result.record || record,
      created: !!result.created,
      saved: !!result.saved,
      existing: existing || null,
      edited: !!existing,
      amountChangeKind,
      message: entrySavedMessage({ saved: !!result.saved, existing, amountChangeKind })
    };
    close();
    try {
      if (onSaved) onSaved(payload);
    } finally {
      notify(payload.message);
    }
    return payload;
  }

  function handleSubmit(event) {
    return submit(event);
  }

  function handleCloseClick() {
    close();
  }

  function destroy() {
    for (const [target, type, handler] of listeners.splice(0)) {
      if (target && typeof target.removeEventListener === 'function') target.removeEventListener(type, handler);
    }
    if (draftTimer !== null) { clearTimeout(draftTimer); draftTimer = null; }
    if (focusTimer !== null) { clearTimeout(focusTimer); focusTimer = null; }
  }

  if (autoBind) {
    bind(entryForm, 'submit', handleSubmit);
    bind(byId('closeEntryDialog'), 'click', handleCloseClick);
    bind(byId('cancelEntryBtn'), 'click', handleCloseClick);
    const paidInput = byId('fPaid');
    const originalInput = byId('fOriginal');
    bind(paidInput, 'input', updateEntryAmountHint);
    bind(originalInput, 'input', updateEntryAmountHint);
  }

  return {
    open,
    openFromVisionDraft,
    close,
    submit,
    updateEntryAmountHint,
    destroy,
    isOpen: () => !!entryDialog.open
  };
}

export default createEntryForm;
