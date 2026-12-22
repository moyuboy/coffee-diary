/* 首页大杯视图：一杯一相（按最新记录的温度/品类/北京时间时段换杯子）+ 杯底有字（翻面看今日咖啡签）。
   只负责 #heroVisual 的渲染与交互；偏好读写走 services/preferences.js（也可由组合根注入）。
   事件委托只在工厂创建时绑定一次，render()/refresh() 重绘 innerHTML 后点击/键盘仍有效。 */
import { esc, formatMoney, getDateParts, getTodayDateKey, pad3 } from '../domain/format.js';
import {
  CUP_BREW_LABELS, CUP_TEMPERATURE_LABELS, CUP_TIME_LABELS,
  deriveCupLook, pickDailyQuote
} from '../domain/appearance.js';
import {
  loadPreferences, savePreferences as persistSavePreferences, updatePreferences as persistUpdatePreferences
} from '../services/preferences.js';

/* 旧版默认奶油杯（热拿铁）：cupVisual 关闭或温度未知时原样使用，保证与旧页面一致。 */
export const HERO_CUP_SVG = `
    <svg class="cup-svg" viewBox="0 0 420 360" role="img" aria-label="一杯热拿铁插画">
      <defs>
        <linearGradient id="heroCupBody" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" stop-color="#F8EBDA"/>
          <stop offset=".45" stop-color="#E5CBA9"/>
          <stop offset="1" stop-color="#B88D61"/>
        </linearGradient>
        <radialGradient id="heroCoffee" cx=".4" cy=".3" r=".8">
          <stop offset="0" stop-color="#D59A5F"/>
          <stop offset=".55" stop-color="#A96836"/>
          <stop offset="1" stop-color="#77411F"/>
        </radialGradient>
        <clipPath id="heroCoffeeClip"><ellipse cx="210" cy="149" rx="101" ry="25"/></clipPath>
      </defs>
      <g class="steam" fill="none" stroke="#F6EDDF" stroke-width="4" stroke-linecap="round">
        <path d="M174 96 C160 78 186 66 172 46" opacity=".4"/>
        <path d="M212 88 C196 68 226 54 210 32" opacity=".3"/>
        <path d="M250 98 C236 80 262 66 248 48" opacity=".36"/>
      </g>
      <g fill="#F0A66B">
        <path d="M334 82 l4 10 10 4 -10 4 -4 10 -4 -10 -10 -4 10 -4z" opacity=".86"/>
        <circle cx="82" cy="112" r="3" opacity=".5"/>
        <circle cx="116" cy="72" r="2" opacity=".35"/>
      </g>
      <ellipse cx="214" cy="314" rx="148" ry="22" fill="#000" opacity=".28"/>
      <ellipse cx="210" cy="292" rx="148" ry="28" fill="#CDB596"/>
      <ellipse cx="210" cy="285" rx="146" ry="27" fill="#F2E2CB"/>
      <ellipse cx="210" cy="282" rx="112" ry="19" fill="#E4CEB0"/>
      <path d="M304 162 C364 152 382 212 320 230" fill="none" stroke="#C79F75" stroke-width="26" stroke-linecap="round"/>
      <path d="M308 164 C354 157 369 204 322 219" fill="none" stroke="#EFE0CA" stroke-width="7" stroke-linecap="round" opacity=".55"/>
      <path d="M96 148 C101 214 127 268 210 274 C293 268 319 214 324 148 Z" fill="url(#heroCupBody)"/>
      <path d="M120 168 C125 210 141 244 164 260" fill="none" stroke="#FFF8ED" stroke-width="8" stroke-linecap="round" opacity=".32"/>
      <path d="M312 175 C304 215 287 247 264 262" fill="none" stroke="#8E6745" stroke-width="7" stroke-linecap="round" opacity=".14"/>
      <ellipse cx="210" cy="148" rx="115" ry="32" fill="#FBF1E1"/>
      <ellipse cx="210" cy="149" rx="106" ry="27" fill="#E2C9A8"/>
      <ellipse cx="210" cy="149" rx="101" ry="25" fill="url(#heroCoffee)"/>
      <g clip-path="url(#heroCoffeeClip)">
        <g fill="none" stroke="#F9EBD6" stroke-linecap="round">
          <path d="M210 131 C207 139 207 160 210 170" stroke-width="3.2"/>
          <path d="M209 137 C190 132 168 134 154 139 C170 143 189 146 207 144" stroke-width="6.5"/>
          <path d="M210 147 C187 143 162 146 148 152 C166 154 190 156 209 154" stroke-width="7.5"/>
          <path d="M211 157 C193 154 171 157 158 163 C176 165 195 167 211 164" stroke-width="6.5"/>
          <path d="M212 137 C231 132 252 134 266 139 C250 143 232 146 213 144" stroke-width="6.5"/>
          <path d="M212 147 C235 143 258 146 272 152 C254 154 231 156 213 154" stroke-width="7.5"/>
          <path d="M213 157 C231 154 252 157 265 163 C248 165 230 167 213 164" stroke-width="6.5"/>
        </g>
        <ellipse cx="181" cy="143" rx="14" ry="4" fill="#F9EBD6" opacity=".55"/>
      </g>
      <path d="M96 147 C99 129 146 115 210 115 C274 115 320 129 324 148" fill="none" stroke="#FFF9F0" stroke-width="2.5" opacity=".75"/>
      <ellipse cx="210" cy="149" rx="102" ry="26" fill="none" stroke="#5D341C" stroke-width="1.5" opacity=".32"/>
    </svg>`;

/* 手工调色：每种温度一套杯身/杯碟材质，每种品类一套咖啡液颜色。 */
const CUP_PALETTES = {
  hot: {
    body: ['#F9EDDC', '#E8CFAF', '#BC9166'],
    rim: '#FBF1E1', inner: '#E2C9A8',
    handle: '#C79F75', handleHi: '#EFE0CA', handleHiOpacity: '.55',
    saucer: ['#CDB596', '#F2E2CB', '#E4CEB0'],
    highlight: '#FFF8ED', highlightOpacity: '.32', shade: '#8E6745',
    shadowOpacity: '.28', rimStroke: '#5D341C', rimStrokeOpacity: '.32',
    coffee: {
      milk: ['#D59A5F', '#A96836', '#77411F'],
      black: ['#6B442C', '#382014', '#160C07'],
      amber: ['#E9A553', '#C2702D', '#8C461C'],
      other: ['#C58A58', '#965A32', '#5E341C']
    }
  },
  ice: {
    body: ['#F6FCFF', '#DAEDF6', '#A3C8DB'],
    rim: '#FAFDFF', inner: '#D3E7F1',
    handle: '#A6C9DA', handleHi: '#FFFFFF', handleHiOpacity: '.72',
    saucer: ['#B9D2DF', '#EDF6FA', '#D2E3EB'],
    highlight: '#FFFFFF', highlightOpacity: '.62', shade: '#5F8FA8',
    shadowOpacity: '.24', rimStroke: '#6C9FB6', rimStrokeOpacity: '.4',
    coffee: {
      milk: ['#EAC59B', '#CF9C6E', '#9F6E4B'],
      black: ['#6E4A33', '#3C2417', '#1A0F0A'],
      amber: ['#F3B660', '#D68035', '#9E4B1E'],
      other: ['#D7A274', '#A66D44', '#6C4025']
    }
  },
  room: {
    body: ['#FBE3C2', '#E9BE8B', '#C08B5A'],
    rim: '#FFF3DF', inner: '#EAD3B6',
    handle: '#C9955F', handleHi: '#FBE7CC', handleHiOpacity: '.6',
    saucer: ['#C7A786', '#F4E6D2', '#E2CDB0'],
    highlight: '#FFF6E6', highlightOpacity: '.38', shade: '#8E5E36',
    shadowOpacity: '.26', rimStroke: '#7A5230', rimStrokeOpacity: '.34',
    coffee: {
      milk: ['#DFAF7C', '#B97F4D', '#875028'],
      black: ['#74503A', '#442A1C', '#1E120C'],
      amber: ['#EDAF5F', '#CB7A34', '#934B1F'],
      other: ['#D29A68', '#A36A40', '#6B3F23']
    }
  }
};

/* 轻量时段手绘装饰（全部内联 SVG，无外部资源）。 */
const TIME_DECOR = {
  morning: `
      <g class="cup-decor cup-decor-morning" aria-hidden="true">
        <circle cx="58" cy="60" r="22" fill="#FFD9A0" opacity=".14"/>
        <circle cx="58" cy="60" r="12" fill="#FFE0AE" opacity=".92"/>
        <g stroke="#FFE0AE" stroke-width="2" stroke-linecap="round" opacity=".82" fill="none">
          <path d="M58 39v-7"/><path d="M58 88v-7"/><path d="M37 60h-7"/><path d="M86 60h-7"/>
          <path d="M43 45l-5-5"/><path d="M78 80l-5-5"/><path d="M73 45l5-5"/><path d="M43 80l-5 5"/>
        </g>
        <path class="cup-decor-twinkle" d="M104 86 l2.2 5.6 5.6 2.2 -5.6 2.2 -2.2 5.6 -2.2 -5.6 -5.6 -2.2 5.6 -2.2z" fill="#FFE7BD" opacity=".82"/>
        <circle cx="95" cy="42" r="2.4" fill="#FFE7BD" opacity=".6"/>
      </g>`,
  day: `
      <g class="cup-decor cup-decor-day" aria-hidden="true">
        <circle cx="58" cy="58" r="24" fill="#BFE4F5" opacity=".1"/>
        <path class="cup-decor-twinkle" d="M58 41 l3.2 10.8 10.8 3.2 -10.8 3.2 -3.2 10.8 -3.2 -10.8 -10.8 -3.2 10.8 -3.2z" fill="#DDF2FC" opacity=".9"/>
        <path d="M93 77 l2 6 6 2 -6 2 -2 6 -2 -6 -6 -2 6 -2z" fill="#CDEBFA" opacity=".72"/>
        <circle cx="38" cy="84" r="2.6" fill="#E6F6FD" opacity=".7"/>
        <circle cx="100" cy="44" r="2" fill="#CDEBFA" opacity=".6"/>
        <circle cx="356" cy="268" r="2.6" fill="#DDF2FC" opacity=".55"/>
      </g>`,
  dusk: `
      <g class="cup-decor cup-decor-dusk" aria-hidden="true">
        <circle cx="60" cy="66" r="27" fill="#FF9E5E" opacity=".15"/>
        <path d="M40 68a20 20 0 0 1 40 0z" fill="#FFB27A" opacity=".92"/>
        <path d="M33 73h54" fill="none" stroke="#FFB27A" stroke-width="2.4" stroke-linecap="round" opacity=".68"/>
        <path class="cup-decor-twinkle" d="M99 86 l2.2 5.4 5.4 2.2 -5.4 2.2 -2.2 5.4 -2.2 -5.4 -5.4 -2.2 5.4 -2.2z" fill="#FFC48F" opacity=".82"/>
        <circle cx="94" cy="44" r="2.2" fill="#FFC48F" opacity=".55"/>
      </g>`,
  night: `
      <g class="cup-decor cup-decor-night" aria-hidden="true">
        <circle cx="62" cy="62" r="27" fill="#F7E7BE" opacity=".08"/>
        <path d="M66 42a20 20 0 1 0 17 33 16 16 0 0 1 -17 -33z" fill="#F7E7BE" opacity=".92"/>
        <path class="cup-decor-twinkle" d="M102 47 l2.4 6 6 2.4 -6 2.4 -2.4 6 -2.4 -6 -6 -2.4 6 -2.4z" fill="#F7E7BE" opacity=".82"/>
        <circle cx="38" cy="88" r="2.4" fill="#F7E7BE" opacity=".6"/>
        <circle cx="96" cy="88" r="1.8" fill="#F7E7BE" opacity=".5"/>
        <circle cx="356" cy="262" r="2.2" fill="#F7E7BE" opacity=".55"/>
        <circle cx="374" cy="240" r="1.6" fill="#F7E7BE" opacity=".4"/>
      </g>`
};

function timeDecorMarkup(time) {
  return TIME_DECOR[time] || '';
}

function latteArtMarkup() {
  return `
        <g fill="none" stroke="#F9EBD6" stroke-linecap="round">
          <path d="M210 131 C207 139 207 160 210 170" stroke-width="3.2"/>
          <path d="M209 137 C190 132 168 134 154 139 C170 143 189 146 207 144" stroke-width="6.5"/>
          <path d="M210 147 C187 143 162 146 148 152 C166 154 190 156 209 154" stroke-width="7.5"/>
          <path d="M211 157 C193 154 171 157 158 163 C176 165 195 167 211 164" stroke-width="6.5"/>
          <path d="M212 137 C231 132 252 134 266 139 C250 143 232 146 213 144" stroke-width="6.5"/>
          <path d="M212 147 C235 143 258 146 272 152 C254 154 231 156 213 154" stroke-width="7.5"/>
          <path d="M213 157 C231 154 252 157 265 163 C248 165 230 167 213 164" stroke-width="6.5"/>
        </g>
        <ellipse cx="181" cy="143" rx="14" ry="4" fill="#F9EBD6" opacity=".55"/>`;
}

function cremaMarkup(temp) {
  if (temp === 'ice') {
    return `
        <ellipse cx="210" cy="149" rx="92" ry="20" fill="none" stroke="#FFE7C4" stroke-width="2.6" opacity=".28"/>
        <ellipse cx="192" cy="141" rx="22" ry="5" fill="#FFF3DF" opacity=".22"/>
        <circle cx="258" cy="154" r="2.4" fill="#FFE7C4" opacity=".3"/>`;
  }
  return `
        <ellipse cx="210" cy="149" rx="93" ry="21" fill="none" stroke="#E0A66B" stroke-width="3" opacity=".36"/>
        <ellipse cx="210" cy="148" rx="82" ry="15" fill="none" stroke="#C98450" stroke-width="1.5" opacity=".26"/>
        <ellipse cx="180" cy="143" rx="16" ry="4" fill="#E7B888" opacity=".3"/>
        <circle cx="252" cy="152" r="2.6" fill="#E0A66B" opacity=".3"/>
        <circle cx="264" cy="146" r="1.8" fill="#E0A66B" opacity=".26"/>`;
}

function citrusMarkup() {
  return `
        <g class="cup-citrus" transform="translate(262 137) rotate(16)">
          <circle r="16" fill="#FFD27A" stroke="#FFF1C9" stroke-width="2.2" opacity=".96"/>
          <circle r="11.6" fill="#FFE6AE" opacity=".92"/>
          <g fill="none" stroke="#F3AC45" stroke-width="1.2" opacity=".8">
            <path d="M0 -11V11"/><path d="M-11 0H11"/><path d="M-7.8 -7.8L7.8 7.8"/><path d="M7.8 -7.8L-7.8 7.8"/>
          </g>
          <circle r="2.6" fill="#FFF7E0"/>
        </g>`;
}

function iceCubesMarkup() {
  return `
      <g class="cup-ice" aria-hidden="true">
        <g transform="rotate(-12 182 140)">
          <rect x="163" y="121" width="38" height="36" rx="8" fill="url(#__ID__ice)" stroke="#FFFFFF" stroke-opacity=".78" stroke-width="1.6"/>
          <path d="M170 128h13M170 128v11" fill="none" stroke="#FFFFFF" stroke-opacity=".85" stroke-width="2" stroke-linecap="round"/>
        </g>
        <g transform="rotate(13 216 134)">
          <rect x="197" y="115" width="39" height="37" rx="8" fill="url(#__ID__ice)" stroke="#FFFFFF" stroke-opacity=".7" stroke-width="1.6"/>
          <path d="M204 122h13M204 122v11" fill="none" stroke="#FFFFFF" stroke-opacity=".8" stroke-width="2" stroke-linecap="round"/>
        </g>
        <g transform="rotate(21 158 154)">
          <rect x="143" y="141" width="30" height="28" rx="7" fill="url(#__ID__ice)" stroke="#FFFFFF" stroke-opacity=".66" stroke-width="1.5"/>
          <path d="M149 147h9" fill="none" stroke="#FFFFFF" stroke-opacity=".72" stroke-width="1.8" stroke-linecap="round"/>
        </g>
        <g transform="rotate(-4 232 150)">
          <rect x="217" y="136" width="30" height="28" rx="7" fill="url(#__ID__ice)" stroke="#FFFFFF" stroke-opacity=".6" stroke-width="1.5"/>
        </g>
      </g>`;
}

/* 冷凝水珠：只附着在冰凉杯身外侧。 */
function condensationMarkup() {
  return `
      <g class="cup-drops" aria-hidden="true">
        <path d="M128 197c3.2 4.4 4.6 6.8 4.6 9a4.6 4.6 0 0 1-9.2 0c0-2.2 1.4-4.6 4.6-9z" fill="#F2FBFF" opacity=".62"/>
        <ellipse cx="145" cy="232" rx="3.2" ry="4.4" fill="#F2FBFF" opacity=".55"/>
        <path d="M283 203c3 4 4.2 6.3 4.2 8.4a4.2 4.2 0 0 1-8.4 0c0-2.1 1.2-4.4 4.2-8.4z" fill="#F2FBFF" opacity=".58"/>
        <ellipse cx="271" cy="240" rx="3" ry="4.2" fill="#F2FBFF" opacity=".5"/>
        <ellipse cx="117" cy="222" rx="2.6" ry="3.6" fill="#D6F0FB" opacity=".58"/>
        <ellipse cx="298" cy="191" rx="2.6" ry="3.6" fill="#D6F0FB" opacity=".55"/>
        <ellipse cx="159" cy="253" rx="2.4" ry="3.2" fill="#FFFFFF" opacity=".42"/>
        <circle cx="134" cy="216" r="1.8" fill="#FFFFFF" opacity=".62"/>
      </g>`;
}

/* 按 look 生成动态手绘杯 SVG。未知温度在调用侧已被拦下回退默认杯，这里再兜底一次。 */
export function buildCupSvg(look, uid = 1) {
  if (!look || !CUP_PALETTES[look.temperature]) return HERO_CUP_SVG;
  const temp = look.temperature;
  const brew = CUP_BREW_LABELS[look.brew] ? look.brew : 'other';
  const time = TIME_DECOR[look.time] ? look.time : 'day';
  const palette = CUP_PALETTES[temp];
  const coffee = palette.coffee[brew] || palette.coffee.other;
  const id = `cup${uid}`;
  const isIce = temp === 'ice';
  const isHot = temp === 'hot';
  const hasLatteArt = brew === 'milk' && !isIce;
  const hasCitrus = brew === 'amber';
  const tempWord = CUP_TEMPERATURE_LABELS[temp] || '';
  const ariaLabel = `一杯${tempWord}${CUP_BREW_LABELS[brew]}，${CUP_TIME_LABELS[time]}`;

  const steam = isHot ? `
      <g class="steam" fill="none" stroke="#F6EDDF" stroke-width="4" stroke-linecap="round">
        <path d="M174 96 C160 78 186 66 172 46" opacity=".4"/>
        <path d="M212 88 C196 68 226 54 210 32" opacity=".3"/>
        <path d="M250 98 C236 80 262 66 248 48" opacity=".36"/>
      </g>` : '';

  const topping = hasLatteArt
    ? `<g clip-path="url(#${id}clip)">${latteArtMarkup()}</g>`
    : (brew === 'amber'
      ? `<g clip-path="url(#${id}clip)">${cremaMarkup(temp)}</g>`
      : `<g clip-path="url(#${id}clip)">${cremaMarkup(temp)}</g>`);

  const garnish = hasCitrus ? citrusMarkup() : '';
  const iceDefs = isIce
    ? `<linearGradient id="${id}ice" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" stop-color="#FFFFFF" stop-opacity=".95"/>
          <stop offset=".5" stop-color="#E4F6FF" stop-opacity=".66"/>
          <stop offset="1" stop-color="#9FD5F2" stop-opacity=".48"/>
        </linearGradient>`
    : '';
  const cubes = isIce ? iceCubesMarkup().replace(/__ID__/g, id) : '';
  const drops = isIce ? condensationMarkup() : '';
  const rimHi = isIce ? '#FFFFFF' : '#FFF9F0';

  return `
    <svg class="cup-svg cup-svg-dynamic cup-svg-${temp} cup-brew-${brew} cup-time-${time}" data-cup-temp="${temp}" data-cup-brew="${brew}" data-cup-time="${time}" viewBox="0 0 420 360" role="img" aria-label="${esc(ariaLabel)}">
      <defs>
        <linearGradient id="${id}body" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" stop-color="${palette.body[0]}"/>
          <stop offset=".45" stop-color="${palette.body[1]}"/>
          <stop offset="1" stop-color="${palette.body[2]}"/>
        </linearGradient>
        <radialGradient id="${id}coffee" cx=".4" cy=".3" r=".8">
          <stop offset="0" stop-color="${coffee[0]}"/>
          <stop offset=".55" stop-color="${coffee[1]}"/>
          <stop offset="1" stop-color="${coffee[2]}"/>
        </radialGradient>
        <clipPath id="${id}clip"><ellipse cx="210" cy="149" rx="101" ry="25"/></clipPath>
        ${iceDefs}
      </defs>${steam}${timeDecorMarkup(time)}
      <ellipse cx="214" cy="314" rx="148" ry="22" fill="#000" opacity="${palette.shadowOpacity}"/>
      <ellipse cx="210" cy="292" rx="148" ry="28" fill="${palette.saucer[0]}"/>
      <ellipse cx="210" cy="285" rx="146" ry="27" fill="${palette.saucer[1]}"/>
      <ellipse cx="210" cy="282" rx="112" ry="19" fill="${palette.saucer[2]}"/>
      <path d="M304 162 C364 152 382 212 320 230" fill="none" stroke="${palette.handle}" stroke-width="26" stroke-linecap="round"/>
      <path d="M308 164 C354 157 369 204 322 219" fill="none" stroke="${palette.handleHi}" stroke-width="7" stroke-linecap="round" opacity="${palette.handleHiOpacity}"/>
      <path d="M96 148 C101 214 127 268 210 274 C293 268 319 214 324 148 Z" fill="url(#${id}body)"/>
      <path d="M120 168 C125 210 141 244 164 260" fill="none" stroke="${palette.highlight}" stroke-width="${isIce ? 10 : 8}" stroke-linecap="round" opacity="${palette.highlightOpacity}"/>
      <path d="M312 175 C304 215 287 247 264 262" fill="none" stroke="${palette.shade}" stroke-width="7" stroke-linecap="round" opacity=".14"/>
      ${drops}
      <ellipse cx="210" cy="148" rx="115" ry="32" fill="${palette.rim}"/>
      <ellipse cx="210" cy="149" rx="106" ry="27" fill="${palette.inner}"/>
      <ellipse cx="210" cy="149" rx="101" ry="25" fill="url(#${id}coffee)"/>
      ${topping}
      ${cubes}
      ${garnish}
      <path d="M96 147 C99 129 146 115 210 115 C274 115 320 129 324 148" fill="none" stroke="${rimHi}" stroke-width="2.5" opacity="${isIce ? '.9' : '.75'}"/>
      <ellipse cx="210" cy="149" rx="102" ry="26" fill="none" stroke="${palette.rimStroke}" stroke-width="1.5" opacity="${palette.rimStrokeOpacity}"/>
    </svg>`;
}

const EMPTY_HTML = `
        <div class="cup-card cup-card-empty">
          <h2>第一杯，等你记下。</h2>
          <p>点击右上角「记一杯」，开始这本咖啡账。</p>
        </div>`;

const SEAL_HTML = `
          <span class="seal" aria-hidden="true">
            <svg viewBox="0 0 120 120">
              <defs><path id="sealCircle" d="M60,60 m-43,0 a43,43 0 1,1 86,0 a43,43 0 1,1 -86,0"/></defs>
              <circle cx="60" cy="60" r="57" fill="none" stroke="currentColor" stroke-width="1" stroke-dasharray="2 5"/>
              <text class="seal-text"><textPath href="#sealCircle" startOffset="0">FRESHLY LOGGED · COFFEE DIARY · </textPath></text>
              <path d="M60 49c-6 3-8 9-4 14 4 5 11 4 14 0 3-4 0-9-4-11-2-1-4-2-6-3z" fill="none" stroke="currentColor" stroke-width="1.4"/>
              <path d="M58 51c2 5 4 10 4 16" fill="none" stroke="currentColor" stroke-width="1.2"/>
            </svg>
          </span>`;

const QUOTE_BEAN_SVG = '<svg class="cup-quote-bean" viewBox="0 0 24 24" fill="none" aria-hidden="true"><path d="M19 5c-6-3-14 2-14 9 0 3 2 5 5 5 7 0 12-8 9-14z" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round"/><path d="M8 18c1-5 5-9 10-11" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"/></svg>';

const HINT_UNSEEN = '点杯子看今日签';
const HINT_SEEN = '再看今日咖啡签';
const WEEKDAYS = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];
const DATE_KEY_RE = /^(\d{4})-(\d{2})-(\d{2})$/;

/* 把北京日期键格式化成签文卡上的日期；无效键返回空串。 */
export function formatQuoteDate(dateKey) {
  const match = DATE_KEY_RE.exec(String(dateKey == null ? '' : dateKey).trim());
  if (!match) return '';
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const date = new Date(Date.UTC(year, month - 1, day));
  if (Number.isNaN(date.getTime())) return '';
  const weekday = WEEKDAYS[date.getUTCDay()];
  return `${year}年${month}月${day}日 ${weekday}`;
}

function resolveSeq(record, list, seqMap) {
  let seq;
  if (seqMap && typeof seqMap.get === 'function') seq = Number(seqMap.get(record.id));
  else if (seqMap && typeof seqMap === 'object') seq = Number(seqMap[record.id]);
  if (!Number.isFinite(seq) || seq <= 0) seq = list.length;
  return Math.max(1, Math.floor(seq));
}

/**
 * 创建首页大杯视图。
 * @param {object} options
 * @param {HTMLElement|string} options.container  #heroVisual 元素或其 id
 * @param {() => object} [options.getPreferences] 读取偏好（默认 services/preferences.loadPreferences）
 * @param {(prefs: object) => any} [options.savePreferences] 保存偏好（可选；缺省用 services 的 updatePreferences）
 * @param {(patch: object) => any} [options.updatePreferences] 局部更新偏好（可选，优先于 savePreferences）
 * @param {Date|number|string|(() => Date)} [options.now] 可注入的时钟（测试用）
 * @param {(ms: number) => any} [options.vibrate] 可注入的轻震反馈（缺省 navigator.vibrate）
 * @param {(dateKey: string) => void} [options.onQuoteSeen] 今日签首次翻开后的回调
 * @returns {{ render(sortedDesc?: object[], seqMap?: Map|object): void, refresh(): void, destroy(): void, getLook(): object|null }}
 */
export function createCupView(options = {}) {
  const root = typeof options.container === 'string'
    ? (typeof document !== 'undefined' ? document.getElementById(options.container) : null)
    : options.container;
  if (!root || typeof root.querySelector !== 'function') {
    throw new TypeError('createCupView 需要一个有效的 container 元素');
  }

  const getPrefsOption = typeof options.getPreferences === 'function' ? options.getPreferences : null;
  const savePrefsOption = typeof options.savePreferences === 'function' ? options.savePreferences : null;
  const updatePrefsOption = typeof options.updatePreferences === 'function' ? options.updatePreferences : null;
  const onQuoteSeen = typeof options.onQuoteSeen === 'function' ? options.onQuoteSeen : null;
  const nowOption = options.now;
  const vibrateOption = typeof options.vibrate === 'function' ? options.vibrate : null;

  let uidSeed = Number.isInteger(options.instanceId) ? options.instanceId : 0;
  if (!uidSeed) {
    cupViewCounter += 1;
    uidSeed = cupViewCounter;
  }

  const state = {
    records: [],
    seqMap: null,
    look: null,
    quote: null,
    todayKey: '',
    seenToday: false,
    flipped: false,
    persistedDate: ''
  };

  function currentNow() {
    if (typeof nowOption === 'function') {
      try { return nowOption(); } catch (error) { return new Date(); }
    }
    return nowOption === undefined || nowOption === null ? new Date() : nowOption;
  }

  function readPrefs() {
    try {
      const value = getPrefsOption ? getPrefsOption() : loadPreferences();
      return value && typeof value === 'object' ? value : {};
    } catch (error) {
      return {};
    }
  }

  function haptic() {
    try {
      if (vibrateOption) { vibrateOption(8); return; }
      if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') navigator.vibrate(8);
    } catch (error) { /* 某些浏览器/权限会抛错，忽略 */ }
  }

  function writeQuoteDate(todayKey, prefs) {
    const patch = { lastQuoteDate: todayKey };
    try {
      if (updatePrefsOption) { updatePrefsOption(patch); return; }
      if (savePrefsOption) { savePrefsOption({ ...prefs, ...patch }); return; }
      if (typeof persistUpdatePreferences === 'function') { persistUpdatePreferences(patch); return; }
      if (typeof persistSavePreferences === 'function') { persistSavePreferences({ ...prefs, ...patch }); }
    } catch (error) { /* 偏好不可写不能影响看签 */ }
  }

  function markQuoteSeen() {
    const todayKey = state.todayKey;
    if (!todayKey) return;
    if (!state.seenToday) {
      state.seenToday = true;
      const dot = root.querySelector('.cup-hint-dot');
      if (dot) dot.remove();
      const textEl = root.querySelector('.cup-hint-text');
      if (textEl) textEl.textContent = HINT_SEEN;
      const hint = root.querySelector('.cup-flip-hint');
      if (hint) hint.classList.add('is-seen');
    }
    const prefs = readPrefs();
    if (prefs.lastQuoteDate === todayKey || state.persistedDate === todayKey) return;
    state.persistedDate = todayKey;
    try { if (onQuoteSeen) onQuoteSeen(todayKey); } catch (error) { /* 回调异常不影响看签 */ }
    writeQuoteDate(todayKey, prefs);
  }

  function syncFlipDom() {
    const stage = root.querySelector('.cup-stage');
    const button = root.querySelector('.cup-flip-btn');
    if (!stage || !button) return;
    const flipped = Boolean(state.flipped);
    stage.classList.toggle('is-flipped', flipped);
    button.setAttribute('aria-expanded', flipped ? 'true' : 'false');
    button.setAttribute('aria-label', flipped ? '翻回杯子，收起今日咖啡签' : '翻开今日咖啡签');
    const front = button.querySelector('.cup-face-front');
    const back = button.querySelector('.cup-face-back');
    if (front) front.setAttribute('aria-hidden', flipped ? 'true' : 'false');
    if (back) back.setAttribute('aria-hidden', flipped ? 'false' : 'true');
    const hint = root.querySelector('.cup-flip-hint');
    if (hint) hint.classList.toggle('is-seen', Boolean(state.seenToday));
    const live = root.querySelector('.cup-quote-live');
    if (live) {
      const text = flipped && state.quote ? `今日咖啡签：${state.quote.text}` : '';
      if (live.textContent !== text) live.textContent = text;
    }
  }

  function setFlipped(next) {
    if (!root.querySelector('.cup-flip-btn')) { state.flipped = false; return; }
    const target = Boolean(next);
    const was = state.flipped;
    state.flipped = target;
    syncFlipDom();
    if (target && !was) {
      haptic();
      markQuoteSeen();
    }
  }

  function buildRecordMarkup(record, list, seqMap) {
    const nowValue = currentNow();
    const todayKey = getTodayDateKey(nowValue);
    const prefs = readPrefs();
    const derived = deriveCupLook(record, nowValue);
    const cupVisualOn = prefs.cupVisual !== false;
    const isDynamic = cupVisualOn && derived.temperature !== 'unknown';
    const svg = isDynamic ? buildCupSvg(derived, uidSeed) : HERO_CUP_SVG;
    const quote = pickDailyQuote(todayKey);
    const lastSeen = typeof prefs.lastQuoteDate === 'string' ? prefs.lastQuoteDate : '';
    const seenToday = Boolean(todayKey) && (lastSeen === todayKey || state.persistedDate === todayKey);
    const mode = isDynamic ? 'dynamic' : 'classic';
    const seqText = pad3(resolveSeq(record, list, seqMap));
    const item = record.item && typeof record.item === 'object' ? record.item : {};
    const totals = record.totals && typeof record.totals === 'object' ? record.totals : {};
    const specs = [item.temperature, ...(Array.isArray(item.specs) ? item.specs : [])].filter(Boolean);
    const chips = specs.map((spec, index) =>
      `<span class="spec-pill${index === 0 ? ' spec-pill-accent' : ''}">${esc(spec)}</span>`
    ).join('');
    const dateParts = getDateParts(record.orderedAt);
    const quoteId = `cupQuote-${uidSeed}`;
    const quoteDate = formatQuoteDate(todayKey);
    const hintMarkup = seenToday
      ? `<span class="cup-hint-text">${HINT_SEEN}</span>`
      : '<i class="cup-hint-dot" aria-hidden="true"></i><span class="cup-hint-text">' + HINT_UNSEEN + '</span>';

    state.records = list;
    state.seqMap = seqMap;
    state.look = { ...derived, mode };
    state.quote = quote;
    state.todayKey = todayKey;
    state.seenToday = seenToday;

    return `
      <div class="cup-card cup-card-live" data-cup-mode="${mode}">
        <div class="cup-card-top">
          <span class="cup-badge"><i></i>最新入账</span>
          <span class="cup-no">NO. <b>${seqText}</b></span>
        </div>
        <div class="cup-stage" data-cup-mode="${mode}" data-cup-temp="${isDynamic ? derived.temperature : 'classic'}" data-cup-brew="${isDynamic ? derived.brew : 'classic'}" data-cup-time="${isDynamic ? derived.time : 'classic'}">
          <span class="stage-index" aria-hidden="true">${seqText}</span>
          <button class="cup-flip-btn" type="button" aria-label="翻开今日咖啡签" aria-expanded="false" aria-controls="${quoteId}">
            <span class="cup-flip-inner">
              <span class="cup-face cup-face-front" aria-hidden="false">
                ${svg}
                <span class="cup-flip-hint${seenToday ? ' is-seen' : ''}" aria-hidden="true">${hintMarkup}</span>
              </span>
              <span class="cup-face cup-face-back" aria-hidden="true">
                <span class="cup-quote" id="${quoteId}" data-quote-id="${esc(quote.id)}" data-quote-date="${esc(todayKey)}">
                  <span class="cup-quote-kicker">${QUOTE_BEAN_SVG}今日咖啡签</span>
                  <span class="cup-quote-date"><time datetime="${esc(todayKey)}">${esc(quoteDate)}</time> · 北京时间</span>
                  <span class="cup-quote-text">${esc(quote.text)}</span>
                  <span class="cup-quote-foot"><i class="cup-quote-stitch" aria-hidden="true"></i>轻点翻回杯子</span>
                </span>
              </span>
            </span>
          </button>
          <span class="cup-quote-live sr-only" aria-live="polite" role="status"></span>
          ${SEAL_HTML}
        </div>
        <div class="cup-card-foot">
          <div class="cup-main">
            <p class="cup-brand">${esc(record.brand)}${record.shop ? ' · ' + esc(record.shop) : ''}</p>
            <h2 class="cup-title">${esc(item.name)}${item.size ? `<span>${esc(item.size)}</span>` : ''}</h2>
          </div>
          <div class="cup-price"><span>实付</span><strong>¥${formatMoney(totals.paid)}</strong></div>
        </div>
        <div class="cup-specs">${chips}</div>
        ${dateParts ? `<p class="cup-time"><time datetime="${esc(record.orderedAt)}">下单时间 ${esc(dateParts.year)}-${esc(dateParts.month)}-${esc(dateParts.day)} ${esc(dateParts.hour)}:${esc(dateParts.minute)}</time></p>` : ''}
      </div>`;
  }

  function render(sortedDesc, seqMap) {
    const list = Array.isArray(sortedDesc) ? sortedDesc.filter(record => record && typeof record === 'object') : [];
    const latest = list[0];
    if (!latest) {
      state.records = [];
      state.seqMap = null;
      state.look = null;
      state.quote = null;
      state.todayKey = '';
      state.seenToday = false;
      state.flipped = false;
      root.innerHTML = EMPTY_HTML;
      return;
    }
    root.innerHTML = buildRecordMarkup(latest, list, seqMap || null);
    syncFlipDom();
  }

  function refresh() {
    render(state.records, state.seqMap);
  }

  function onClick(event) {
    const target = event && event.target;
    const button = target && typeof target.closest === 'function' ? target.closest('.cup-flip-btn') : null;
    if (!button || (typeof root.contains === 'function' && !root.contains(button))) return;
    setFlipped(!state.flipped);
  }

  function onKeydown(event) {
    if (!event || event.key !== 'Escape' || !state.flipped) return;
    setFlipped(false);
    const button = root.querySelector('.cup-flip-btn');
    if (button && typeof button.focus === 'function') {
      try { button.focus({ preventScroll: true }); } catch (error) { /* 忽略 */ }
    }
  }

  root.addEventListener('click', onClick);
  root.addEventListener('keydown', onKeydown);

  return {
    render,
    refresh,
    destroy() {
      root.removeEventListener('click', onClick);
      root.removeEventListener('keydown', onKeydown);
    },
    getLook() {
      return state.look ? { ...state.look } : null;
    }
  };
}

let cupViewCounter = 0;

export default createCupView;
