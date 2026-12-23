/* 首页渲染（主视觉大杯之外）：统计、按日分组时间线、筛选计数、侧栏账单/标签与订单明细弹层。
 *
 * 分层约定：
 *   - 纯字符串函数（buildSeqMap / getSeqMap / filterRecordsForUi / entryMarkup / buildReceiptMarkup）
 *     不访问 DOM，也不读取任何模块级可变状态，可直接单元测试；
 *   - createRenderer({ documentRef?, uiState?, getUiState?, getRecords? }) 绑定 document 后，
 *     把结果写入 index.html 中固定的元素 id。全部业务状态（记录、排序、序号表、汇总、uiState）
 *     由调用方显式传入，不依赖旧版闭包里的 localState / uiState；
 *   - 英雄区 #heroVisual 由 ui/cup-view.js 接管，本模块只更新 #heroCups / #heroPaid 两个数字；
 *   - 订单明细里的按钮只输出 data-* 属性（data-edit-record / data-delete-record / data-copy /
 *     data-close-dialog / data-entry-id），不在模块内绑定任何事件，由 app.js 统一委托；
 *   - 所有动态文本都经过 esc()，金额用 formatMoney()。
 */
import {
  calcSummary, calcTags, sortRecords, getDateParts, getDateKey,
  formatMoney, pad2, toCents, recordMatches, getTemperatureCounts
} from '../domain/format.js';
import {
  esc, X_ICON, openModal, closeModal
} from './dom.js';

export const DEFAULT_UI_STATE = Object.freeze({ temp: 'all', query: '' });

/* 旧版 getSeqMap：任意顺序的记录先按时间/id 升序，再编号 NO.001 起。 */
export function getSeqMap(records) {
  const list = Array.isArray(records) ? records : [];
  return new Map(sortRecords(list, 'asc').map((record, index) => [record.id, index + 1]));
}

/* 旧版 buildSeqMap：传入已经 desc 排序的数组，倒着编号就是升序序号，无需再排一次序。 */
export function buildSeqMap(sortedDesc) {
  const list = Array.isArray(sortedDesc) ? sortedDesc : [];
  const seqMap = new Map();
  for (let index = list.length - 1; index >= 0; index -= 1) {
    const record = list[index];
    if (!record || record.id == null) continue;
    seqMap.set(record.id, list.length - index);
  }
  return seqMap;
}

/* 把调用方传入的 uiState 归一化；兼容可选的 dateKey（杯印月历选中的北京时间日期）。 */
export function normalizeUiState(uiState) {
  const state = uiState && typeof uiState === 'object' ? uiState : {};
  const temp = typeof state.temp === 'string' && state.temp ? state.temp : 'all';
  const query = typeof state.query === 'string' ? state.query : (state.query == null ? '' : String(state.query));
  let dateKey = '';
  if (typeof state.dateKey === 'string') dateKey = state.dateKey;
  else if (typeof state.date === 'string') dateKey = state.date;
  return { temp, query, dateKey };
}

export function isUiFiltered(uiState) {
  const state = normalizeUiState(uiState);
  return state.temp !== 'all' || state.query.trim() !== '' || state.dateKey !== '';
}

/* 时间线筛选：温度 + 搜索沿用 domain/format.js 的 recordMatches；
   若 uiState 带 dateKey（或 date），再叠加北京时间日期过滤。 */
export function filterRecordsForUi(sortedDesc, uiState) {
  const state = normalizeUiState(uiState);
  const list = Array.isArray(sortedDesc) ? sortedDesc : [];
  return list.filter(record => {
    if (!record || typeof record !== 'object') return false;
    if (state.dateKey && getDateKey(record.orderedAt) !== state.dateKey) return false;
    return recordMatches(record, state);
  });
}

/* ---------- 纯字符串构建：时间线单条记录（扁平账本行） ---------- */

export function entryMarkup(record, dateParts, seq) {
  if (!record || !record.item) return '';
  const parts = dateParts || getDateParts(record.orderedAt);
  if (!parts) return '';
  const item = record.item;
  const totals = record.totals || {};
  const brand = record.brand || '自记咖啡';
  const shop = record.shop ? String(record.shop) : '';
  const platform = record.platform ? String(record.platform) : '';
  const sizeText = item.size ? String(item.size).trim() : '';
  const rawTemp = item.temperature ? String(item.temperature).trim() : '';
  const tempText = rawTemp === '热' || rawTemp === '冰' || rawTemp === '常温' ? rawTemp : '';

  const temperatureLabels = new Set(['热', '冰', '常温']);
  const seenSpecs = new Set();
  const cleanSpecs = [];
  for (const rawSpec of (Array.isArray(item.specs) ? item.specs : [])) {
    const spec = String(rawSpec == null ? '' : rawSpec).trim();
    if (!spec || temperatureLabels.has(spec) || spec === tempText || (sizeText && spec === sizeText)) continue;
    if (seenSpecs.has(spec)) continue;
    seenSpecs.add(spec);
    cleanSpecs.push(spec);
  }
  const specsText = cleanSpecs.join(' · ');
  const hasDiscount = toCents(totals.original) > toCents(totals.paid);
  return `
      <article class="entry">
        <button class="entry-card" type="button" data-entry-id="${esc(record.id)}" aria-label="查看 ${esc(record.brand)} ${esc(item.name)} 的订单明细">
          <span class="entry-main">
            <span class="entry-line-top">
              <span class="entry-brandline"><span class="entry-brand">${esc(brand)}</span>${shop ? ` · ${esc(shop)}` : ''}</span>
              <span class="entry-price"><strong class="entry-price-value">¥${formatMoney(totals.paid)}</strong>${hasDiscount ? `<s class="entry-original">¥${formatMoney(totals.original)}</s>` : ''}</span>
            </span>
            <span class="entry-line-title"><span class="entry-title">${esc(item.name)}</span>${sizeText ? `<span class="entry-size-text">${esc(sizeText)}</span>` : ''}${tempText ? `<span class="entry-size-text">· ${esc(tempText)}</span>` : ''}</span>
            <span class="entry-line-foot">${specsText ? `<span class="entry-specs">${esc(specsText)}</span>` : ''}<span class="entry-time-text">${esc(parts.hour)}:${esc(parts.minute)}${platform ? ' · ' + esc(platform) : ''}</span></span>
          </span>
          <svg class="entry-chevron" viewBox="0 0 16 16" aria-hidden="true"><path d="M6 3.5 10.5 8 6 12.5" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/></svg>
        </button>
      </article>`;
}

/* ---------- 纯字符串构建：订单明细弹层（小票） ---------- */

export function buildReceiptMarkup(record, seq) {
  if (!record || !record.item) return '';
  const item = record.item;
  const fees = record.fees || {};
  const discounts = record.discounts || {};
  const totals = record.totals || {};
  const dateParts = getDateParts(record.orderedAt);
  const isManual = record.source === 'manual';
  const isAi = record.source === 'ai';
  const isLocal = isManual || isAi;

  const specList = [...new Set(
    [item.size, item.temperature, ...(Array.isArray(item.specs) ? item.specs : [])]
      .map(value => String(value == null ? '' : value).trim())
      .filter(Boolean)
  )];
  const brandlineParts = [record.brand, record.shop, item.size]
    .map(value => String(value == null ? '' : value).trim())
    .filter(Boolean);

  const meta = [];
  const orderedText = dateParts
    ? `${dateParts.year}-${dateParts.month}-${dateParts.day} ${dateParts.hour}:${dateParts.minute}`
    : '';
  if (orderedText) meta.push(['下单时间', orderedText]);
  if (record.platform) meta.push(['平台', String(record.platform)]);
  if (record.fulfillment) meta.push(['配送方式', String(record.fulfillment)]);
  if (record.status) meta.push(['状态', String(record.status)]);
  const deliveryText = record.deliveryNote ? String(record.deliveryNote).trim() : '';
  if (deliveryText) {
    const hmDigits = dateParts ? `${dateParts.hour}${dateParts.minute}` : '';
    const orderDigits = orderedText.replace(/\D/g, '');
    const deliveryDigits = deliveryText.replace(/\D/g, '');
    const sameAsOrdered = Boolean(orderedText) && (
      deliveryText === orderedText ||
      (dateParts && deliveryText === `${dateParts.hour}:${dateParts.minute}`) ||
      (hmDigits && deliveryDigits === hmDigits) ||
      (deliveryDigits.length >= 8 && orderDigits.endsWith(deliveryDigits))
    );
    if (!sameAsOrdered) meta.push(['送达时间', deliveryText]);
  }
  if (isManual) meta.push(['记录方式', '手动记录']);
  else if (isAi) meta.push(['记录方式', '识图入账']);

  const hasFees = toCents(fees.packaging) > 0 || toCents(fees.deliveryOriginal) > 0;
  let feeRows = `<div class="receipt-row"><span>商品原价</span><span>¥${formatMoney(item.originalPrice)}</span></div>`;
  if (toCents(fees.packaging) > 0) {
    feeRows += `<div class="receipt-row"><span>打包费</span><span>¥${formatMoney(fees.packaging)}</span></div>`;
  }
  if (toCents(fees.deliveryOriginal) > 0) {
    feeRows += `<div class="receipt-row"><span>配送费</span><span>¥${formatMoney(fees.deliveryOriginal)}</span></div>`;
  }
  if (hasFees) {
    feeRows += `<div class="receipt-row is-sub"><span>总价</span><span>¥${formatMoney(totals.original)}</span></div>`;
  }

  const discountParts = [
    { label: '商品优惠', value: discounts.item },
    { label: '配送费优惠', value: discounts.delivery },
    {
      label: toCents(discounts.item) === 0 && toCents(discounts.delivery) === 0 ? '优惠' : '红包 / 抵用券',
      value: discounts.coupon
    }
  ].filter(part => toCents(part.value) > 0);
  let discountRows = '';
  for (const part of discountParts) {
    discountRows += `<div class="receipt-row discount"><span>${esc(part.label)}</span><span>−¥${formatMoney(part.value)}</span></div>`;
  }
  if (discountParts.length > 1) {
    discountRows += `<div class="receipt-row is-sub discount"><span>总优惠</span><span>−¥${formatMoney(totals.discount)}</span></div>`;
  }

  const splitParts = [];
  if (hasFees) {
    splitParts.push(`商品 ¥${formatMoney(item.paidPrice)}`);
    splitParts.push(`配送 ¥${formatMoney(fees.deliveryPaid)}`);
  }
  if (toCents(fees.packaging) > 0) splitParts.push(`打包 ¥${formatMoney(fees.packaging)}`);
  const splitHtml = splitParts.length ? `<small>其中：${esc(splitParts.join(' · '))}</small>` : '';

  const recordNoLabel = isManual || String(record.id || '').startsWith('manual-') ? '记录编号' : '订单号';
  const privacyText = isManual
    ? '记录仅保存在本机'
    : isAi
      ? '识图记录仅保存在本机，已省略地址与电话'
      : '记录仅保存在本机';

  const actionsHtml = isLocal
    ? `<div class="receipt-actions">
           <button type="button" class="btn-ghost btn-small receipt-delete-btn" data-delete-record="${esc(record.id)}">删除</button>
           <button type="button" class="btn-solid btn-small" data-edit-record="${esc(record.id)}">编辑</button>
         </div>`
    : '';

  return `
      <div class="receipt-head">
        <div>
          <h2 id="dialogTitle">${esc(item.name)}</h2>
          <p class="receipt-brandline">${esc(brandlineParts.join(' · '))}</p>
        </div>
        <button class="dialog-close" type="button" data-close-dialog aria-label="关闭订单明细">${X_ICON}</button>
      </div>
      ${meta.length ? `<div class="receipt-meta">${meta.map(([key, value], index) => `<div${meta.length % 2 === 1 && index === meta.length - 1 ? ' class="meta-wide"' : ''}><span>${esc(key)}</span><strong>${esc(value)}</strong></div>`).join('')}</div>` : ''}
      ${specList.length ? `<div class="receipt-specs"><span class="receipt-label">规格</span><span class="receipt-spec-text">${esc(specList.join(' · '))}</span></div>` : ''}
      <section class="receipt-block" aria-label="费用明细">
        <h3>费用明细</h3>
        ${feeRows}
      </section>
      ${discountParts.length ? `<section class="receipt-block" aria-label="优惠明细"><h3>优惠</h3>${discountRows}</section>` : ''}
      <div class="receipt-total">
        <div><span>实付合计</span>${splitHtml}</div>
        <strong>¥${formatMoney(totals.paid)}</strong>
      </div>
      <dl class="receipt-foot">
        <div>
          <dt>${recordNoLabel}</dt>
          <dd><span class="order-no">${esc(record.id)}</span><button class="copy-btn" type="button" data-copy="${esc(record.id)}" aria-label="复制编号">复制</button></dd>
        </div>
        ${record.remark ? `<div><dt>备注</dt><dd class="receipt-remark">${esc(record.remark)}</dd></div>` : ''}
      </dl>
      <p class="receipt-privacy">${esc(privacyText)}</p>
      ${actionsHtml}`;
}

/* ---------- 视图工厂：绑定 document 并写入固定元素 ---------- */

/**
 * @param {object} [options]
 * @param {Document} [options.documentRef=document] 可注入 document（测试用）
 * @param {object} [options.uiState] 可选的默认 uiState（调用时仍可显式传入覆盖）
 * @param {() => object} [options.getUiState] 可选的 uiState 读取器（调用时未显式传 uiState 时使用）
 * @param {() => Array} [options.getRecords] 可选的记录读取器（openOrderDialog 未传 records 时使用）
 */
export function createRenderer(options = {}) {
  const opts = options && typeof options === 'object' ? options : {};
  const doc = opts.documentRef || (typeof document !== 'undefined' ? document : null);
  if (!doc || typeof doc.getElementById !== 'function') {
    throw new TypeError('createRenderer：需要可用的 document（可通过 documentRef 注入）');
  }
  const defaultUiState = opts.uiState && typeof opts.uiState === 'object' ? opts.uiState : null;
  const getUiStateOption = typeof opts.getUiState === 'function' ? opts.getUiState : null;
  const getRecordsOption = typeof opts.getRecords === 'function' ? opts.getRecords : null;

  const byId = id => doc.getElementById(id) || null;
  function setText(id, value) {
    const el = byId(id);
    if (el) el.textContent = String(value);
  }

  // 列表重绘不整页朗读：移除 #timeline 的 aria-live，改由 #recordCount 播报条数摘要。
  const timelineElement = byId('timeline');
  if (timelineElement && typeof timelineElement.removeAttribute === 'function') {
    timelineElement.removeAttribute('aria-live');
  }
  const recordCountElement = byId('recordCount');
  if (recordCountElement && typeof recordCountElement.setAttribute === 'function') {
    recordCountElement.setAttribute('aria-live', 'polite');
  }

  function resolveUiState(uiState) {
    if (uiState && typeof uiState === 'object') return normalizeUiState(uiState);
    if (getUiStateOption) {
      try { return normalizeUiState(getUiStateOption()); } catch (error) { /* 回退到默认状态 */ }
    }
    return normalizeUiState(defaultUiState || DEFAULT_UI_STATE);
  }

  function renderStats(summary) {
    const data = summary && typeof summary === 'object' ? summary : calcSummary([]);
    setText('statCups', pad2(data.cups || 0));
    setText('statPaid', formatMoney(data.paid));
    setText('statAvg', formatMoney(data.avg));
    setText('statSaved', formatMoney(data.saved));
    setText('heroCups', String(data.cups || 0));
    setText('heroPaid', formatMoney(data.paid));
  }

  function renderHeaderMeta(sortedDesc) {
    const headerDate = byId('headerDate');
    if (!headerDate) return;
    const latest = Array.isArray(sortedDesc) ? sortedDesc[0] : null;
    const parts = latest ? getDateParts(latest.orderedAt) : null;
    headerDate.textContent = parts ? `最近一杯 ${Number(parts.month)} 月 ${Number(parts.day)} 日` : '还没有记录';
  }

  function updateFiltersUI(records, uiState) {
    const counts = getTemperatureCounts(records);
    const state = resolveUiState(uiState);
    setText('countAll', counts.all);
    setText('countHot', counts.热);
    setText('countIce', counts.冰);
    setText('countRoomTemp', counts.常温);
    setText('countOther', counts.其他);
    const tempFilters = byId('tempFilters');
    if (tempFilters && typeof tempFilters.querySelectorAll === 'function') {
      Array.from(tempFilters.querySelectorAll('.chip')).forEach(chip => {
        const temp = chip.dataset && chip.dataset.temp !== undefined
          ? chip.dataset.temp
          : (typeof chip.getAttribute === 'function' ? chip.getAttribute('data-temp') : '');
        chip.setAttribute('aria-pressed', String(temp === state.temp));
      });
    }
    return counts;
  }

  function renderTimeline(sortedDesc, seqMap, uiState) {
    const list = Array.isArray(sortedDesc) ? sortedDesc : [];
    const state = resolveUiState(uiState);
    const filtered = filterRecordsForUi(list, state);
    const total = list.length;
    const filteredFlag = isUiFiltered(state);
    setText('recordCount', filteredFlag
      ? `显示 ${filtered.length} / ${total} 条记录`
      : `共 ${total} 条记录`);

    const timeline = byId('timeline');
    const emptyState = byId('emptyState');
    if (!filtered.length) {
      if (timeline) timeline.innerHTML = '';
      if (emptyState) emptyState.hidden = false;
      return { filtered, filteredCount: 0, total, isFiltered: filteredFlag };
    }
    if (emptyState) emptyState.hidden = true;
    if (!timeline) return { filtered, filteredCount: filtered.length, total, isFiltered: filteredFlag };

    const map = seqMap || buildSeqMap(list);
    const dayTotals = new Map();
    for (const record of filtered) {
      const parts = getDateParts(record.orderedAt);
      if (!parts) continue;
      const dayKey = `${parts.year}-${parts.month}-${parts.day}`;
      let bucket = dayTotals.get(dayKey);
      if (!bucket) {
        bucket = { cups: 0, paidCents: 0 };
        dayTotals.set(dayKey, bucket);
      }
      const qty = Number(record.item && record.item.quantity);
      bucket.cups += Number.isFinite(qty) ? qty : 0;
      bucket.paidCents += toCents(record.totals && record.totals.paid);
    }

    let html = '';
    let lastMonth = '';
    let lastDay = '';
    for (const record of filtered) {
      const dateParts = getDateParts(record.orderedAt);
      if (!dateParts) continue;
      const monthKey = `${dateParts.year}-${dateParts.month}`;
      const dayKey = `${monthKey}-${dateParts.day}`;
      if (monthKey !== lastMonth) {
        html += `<div class="month-label">${esc(dateParts.year)} 年 ${Number(dateParts.month)} 月</div>`;
        lastMonth = monthKey;
      }
      if (dayKey !== lastDay) {
        const bucket = dayTotals.get(dayKey) || { cups: 0, paidCents: 0 };
        html += `<div class="day-group-head"><span class="day-group-date">${Number(dateParts.month)} 月 ${Number(dateParts.day)} 日 · ${esc(dateParts.weekday)}</span><span class="day-group-summary">${bucket.cups} 杯 · ¥${formatMoney(bucket.paidCents / 100)}</span></div>`;
        lastDay = dayKey;
      }
      html += entryMarkup(record, dateParts, map.get(record.id) || 1);
    }
    timeline.innerHTML = html;
    return { filtered, filteredCount: filtered.length, total, isFiltered: filteredFlag };
  }

  function renderSide(records, summary) {
    const data = summary && typeof summary === 'object' ? summary : {};
    const originalCents = toCents(data.original);
    const paidCents = toCents(data.paid);
    const savedCents = toCents(data.saved);
    const degree = originalCents > 0
      ? Math.max(0, Math.min(360, Math.round((paidCents / originalCents) * 360)))
      : 0;
    const ring = byId('billRing');
    if (ring && ring.style && typeof ring.style.setProperty === 'function') {
      ring.style.setProperty('--paid-deg', `${degree}deg`);
    }
    setText('billPaid', '¥' + formatMoney(data.paid));
    setText('billPaidRing', '¥' + formatMoney(data.paid));
    setText('legendPaid', '¥' + formatMoney(data.paid));
    setText('legendSaved', '¥' + formatMoney(data.saved));
    setText('legendTotal', '¥' + formatMoney(data.original));
    setText('billSaving', originalCents > 0
      ? '平均每杯 ¥' + formatMoney(data.avg) + (savedCents > 0 ? ` · 优惠占 ${Math.round((savedCents / originalCents) * 100)}%` : '')
      : '还没有优惠记录');

    const tags = calcTags(Array.isArray(records) ? records : []);
    const tagCloud = byId('tagCloud');
    if (tagCloud) {
      tagCloud.innerHTML = tags.length
        ? tags.map((tag, index) =>
            `<span class="tag-chip${index === 0 ? ' tag-chip-top' : ''}">${esc(tag.label)} <b>${esc(tag.count)}</b></span>`
          ).join('')
        : '<p class="side-empty">记下一杯后，这里会出现你的口味关键词。</p>';
    }
    return { degree, tags };
  }

  /* 一次重绘非英雄区（旧版 renderAll 去掉 renderHero）：返回中间结果供 app 联动刷新其他视图。 */
  function renderAll(records, uiState) {
    const list = Array.isArray(records) ? records : [];
    const state = resolveUiState(uiState);
    const sortedDesc = sortRecords(list, 'desc');
    const seqMap = buildSeqMap(sortedDesc);
    const summary = calcSummary(list);
    renderStats(summary);
    renderHeaderMeta(sortedDesc);
    updateFiltersUI(list, state);
    const timelineInfo = renderTimeline(sortedDesc, seqMap, state);
    renderSide(list, summary);
    return { records: list, sortedDesc, seqMap, summary, ...timelineInfo };
  }

  function renderOrder(id, records) {
    let list = Array.isArray(records) ? records : null;
    if (!list && getRecordsOption) {
      try {
        const fetched = getRecordsOption();
        if (Array.isArray(fetched)) list = fetched;
      } catch (error) { /* 没有可用的记录来源 */ }
    }
    if (!Array.isArray(list)) return false;
    const record = list.find(item => item && item.id === id);
    if (!record) return false;
    const dialog = byId('orderDialog');
    const panel = byId('dialogPanel');
    if (!dialog || !panel) return false;
    const seqMap = getSeqMap(list);
    panel.innerHTML = buildReceiptMarkup(record, seqMap.get(record.id) || 1);
    openModal(dialog);
    panel.scrollTop = 0;
    return true;
  }

  function closeOrderDialog() {
    const dialog = byId('orderDialog');
    if (dialog) closeModal(dialog);
  }

  return {
    renderStats,
    renderHeaderMeta,
    renderTimeline,
    updateFiltersUI,
    renderSide,
    renderAll,
    buildReceiptMarkup: (record, seq) => buildReceiptMarkup(record, seq),
    openOrderDialog: renderOrder,
    closeOrderDialog
  };
}

export default createRenderer;
