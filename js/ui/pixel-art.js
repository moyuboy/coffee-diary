/* 像素咖啡屋 · 纯像素插画生成器（无 DOM / 存储 / 网络依赖，Node 可直接 import）
   设计是一台 90 年代掌机里的咖啡馆账本：
   - 44×30 的整数格，每格 7 SVG 单位；x 从 6 开始，所以整幅像素杯在 320×210 里水平居中；
   - 每件器物由「碟子 + 杯身 + 把手/壶嘴 + 冰/拉花/水滴 + 蒸汽」小图层叠成，最后压成水平色块 rect；
   - 没有 defs / clipPath / 渐变 / 滤镜 / 外链，所有 rect 都是整数坐标并配 shape-rendering="crispEdges"；
   - 蒸汽分成三缕独立 <g class="px-steam px-steam-N">，供主题 CSS 用 steps() 做轻微闪烁。 */

export const PIXEL_THEME_COLORS = Object.freeze({
  paper: '#F6EBD3',
  paperLight: '#FFF9E8',
  surface: '#F0DFB9',
  ink: '#2A2130',
  inkSoft: '#55444B',
  inkFaint: '#6F5C5F',
  accent: '#D24B2E',
  accentDeep: '#A5361F',
  accentSoft: '#F8DDCC',
  accentKey: '#B43F26',
  accent2: '#267D75',
  accent2Deep: '#1C5F59',
  gold: '#F1B94A',
  goldDeep: '#D99A2B',
  mint: '#BFE3D0',
  mintDeep: '#8FC9B4',
  stamp: '#C83E2B',
  stampDeep: '#982A1C',
  stampSoft: '#F7DAD0',
  white: '#FFFFFF'
});

/* 与 styles/theme-pixel.css 的 --font-pixel 保持一致；字体没下到之前先用系统等宽/宋体兜底。 */
export const PIXEL_FONT_STACK = '"PixelCafe", "Fusion Pixel 12px Proportional zh_hans", "SimSun", ui-monospace, "Cascadia Mono", "Microsoft YaHei", monospace';

const CELL = 7;
const ORIGIN_X = 6;
const ORIGIN_Y = 0;
const COLS = 44;
const ROWS = 30;
const VIEW_W = 320;
const VIEW_H = 210;

const TEMP_LABELS = Object.freeze({ hot: '热', ice: '冰', room: '常温' });
const BREW_LABELS = Object.freeze({ milk: '奶咖', black: '黑咖', amber: '琥珀特调', other: '风味咖啡' });
const TEMP_KEYS = Object.freeze(['hot', 'ice', 'room']);
const BREW_KEYS = Object.freeze(['milk', 'black', 'amber', 'other']);
const VESSEL_KEYS = Object.freeze(['mug', 'glass', 'server', 'tumbler']);
const CLASSIC_LABEL = '经典热拿铁杯插画';

/* 杯渍环：棕褐色的像素点阵椭圆，从碟子外沿往外一圈圈变淡。中心与半轴都以格为单位。 */
const RING_CENTER = Object.freeze({ col: 21.5, row: 25 });
const RING_RADII = Object.freeze([
  Object.freeze({ rx: 19.0, ry: 3.0, color: '#A97851' }),
  Object.freeze({ rx: 20.3, ry: 3.6, color: '#BE9269' }),
  Object.freeze({ rx: 21.5, ry: 4.2, color: '#D0AA83' })
]);

const LIQUID_STANDARD = Object.freeze({
  milk: Object.freeze({ base: '#B97A4A', light: '#E8BE8C', dark: '#8A5633' }),
  black: Object.freeze({ base: '#3F2A27', light: '#755342', dark: '#231718' }),
  amber: Object.freeze({ base: '#D17E2F', light: '#F3B45B', dark: '#97511D' }),
  other: Object.freeze({ base: '#9B5870', light: '#D092A6', dark: '#69384A' })
});

const LIQUID_ICE = Object.freeze({
  milk: Object.freeze({ base: '#C18A5B', light: '#F2D3AF', dark: '#98653F' }),
  black: Object.freeze({ base: '#4C3330', light: '#806050', dark: '#2C1E1C' }),
  amber: Object.freeze({ base: '#D98F44', light: '#F6C77B', dark: '#A05E29' }),
  other: Object.freeze({ base: '#A86B80', light: '#DBA8B8', dark: '#774557' })
});

/* 杯身/杯套的颜色带跟随品类：奶咖青瓷、黑咖砖红、琥珀金、其他薄荷。 */
const BANDS = Object.freeze({
  milk: Object.freeze({ base: '#267D75', dark: '#1C5F59', dot: '#FFF1D6' }),
  black: Object.freeze({ base: '#C2472E', dark: '#9C3728', dot: '#F7D57C' }),
  amber: Object.freeze({ base: '#E8AD3F', dark: '#C28A25', dot: '#2A2130' }),
  other: Object.freeze({ base: '#BFE3D0', dark: '#8FC9B4', dot: '#1C5F59' })
});

/* 所有图层都是 [row, col, '色符+格数 ...']；色符对应下方 palette 的键，'.' 表示留空（让下层透出来）。 */
const SAUCER = [
  [24, 9, 'K26'],
  [25, 7, 'K1 H5 W19 P4 K1'],
  [26, 6, 'K1 H5 W21 P4 K1'],
  [27, 7, 'K1 O5 P19 O4 K1'],
  [28, 10, 'K24'],
  [29, 13, 'S18']
];

const MUG = [
  [7, 13, 'K18'],
  [8, 11, 'K2 H15 W3 K2'],
  [9, 10, 'K1 H1 l3 L11 d6 W1 K1'],
  [10, 9, 'K1 H2 l3 L11 d6 W1 P1 K1'],
  [11, 9, 'K1 H2 l2 L12 d6 W1 P1 K1'],
  [12, 9, 'K1 H2 W1 l2 L12 d4 W1 P2 K1'],
  [13, 9, 'K1 H2 W19 P3 K1'],
  [14, 9, 'K1 H2 W19 P3 K1'],
  [15, 9, 'K1 H2 W19 P3 K1'],
  [16, 9, 'K1 H1 B21 P2 K1'],
  [17, 9, 'K1 H1 B2 D1 B3 D1 B3 D1 B3 D1 B3 D1 B2 P2 K1'],
  [18, 9, 'K1 H1 B21 P2 K1'],
  [19, 9, 'K1 H1 b21 P2 K1'],
  [20, 9, 'K1 H2 W19 P3 K1'],
  [21, 9, 'K1 H2 W19 P3 K1'],
  [22, 9, 'K1 H2 W18 P4 K1'],
  [23, 10, 'K1 H1 W19 P2 K1'],
  [24, 11, 'K1 H1 W17 P2 K1'],
  [25, 12, 'K1 H1 W15 P2 K1'],
  [26, 14, 'K17']
];

const MUG_HANDLE = [
  [12, 35, 'K7'],
  [13, 35, 'K1 H1 W4 K1'],
  [14, 35, 'K1 H1 .3 P1 K1'],
  [15, 35, 'K1 H1 .3 P1 K1'],
  [16, 35, 'K1 H1 .3 P1 K1'],
  [17, 35, 'K1 H1 .3 P1 K1'],
  [18, 35, 'K1 H1 .3 P1 K1'],
  [19, 35, 'K1 H1 W4 K1'],
  [20, 35, 'K7']
];

const GLASS = [
  [8, 14, 'K16'],
  [9, 11, 'K1 G5 C12 c3 K1'],
  [10, 10, 'K1 G4 C16 c2 K1'],
  [11, 10, 'K1 G1 C1 l3 L13 d2 c2 K1'],
  [12, 10, 'K1 G1 C1 l2 L13 d3 c2 K1'],
  [13, 10, 'K1 G1 C1 l2 L12 d4 c2 K1'],
  [14, 10, 'K1 G1 C1 l2 L12 d4 c2 K1'],
  [15, 10, 'K1 G1 C1 l2 L12 d4 c2 K1'],
  [16, 10, 'K1 G1 C1 l1 L13 d4 c2 K1'],
  [17, 10, 'K1 G1 C1 l1 L13 d4 c2 K1'],
  [18, 10, 'K1 G1 C1 l1 L13 d4 c2 K1'],
  [19, 10, 'K1 G1 C1 l1 L13 d4 c2 K1'],
  [20, 10, 'K1 G1 C1 l1 L13 d4 c2 K1'],
  [21, 10, 'K1 G1 C1 l1 L12 d5 c2 K1'],
  [22, 10, 'K1 G1 C1 l1 L12 d5 c2 K1'],
  [23, 10, 'K1 G1 C1 l1 L11 d6 c2 K1'],
  [24, 11, 'K1 G1 C1 l1 L11 d4 c2 K1'],
  [25, 12, 'K1 G1 C1 l1 L9 d4 c2 K1'],
  [26, 13, 'K18']
];

const SERVER = [
  [8, 14, 'K16'],
  [9, 12, 'K1 G4 C11 c3 K1'],
  [10, 13, 'K1 G2 C11 c3 K1'],
  [11, 13, 'K1 G1 C1 l2 L8 d2 c2 K1'],
  [12, 13, 'K1 G1 C1 l1 L9 d2 c2 K1'],
  [13, 13, 'K1 G1 C1 l1 L9 d2 c2 K1'],
  [14, 12, 'K1 G1 C1 l1 L10 d3 c2 K1'],
  [15, 11, 'K1 G1 C1 l1 L11 d4 c2 K1'],
  [16, 10, 'K1 G1 C1 l1 L12 d5 c2 K1'],
  [17, 9, 'K1 G1 C1 l1 L13 d6 c2 K1'],
  [18, 9, 'K1 G1 C1 l1 L13 d6 c2 K1'],
  [19, 9, 'K1 G1 C1 l1 L13 d6 c2 K1'],
  [20, 9, 'K1 G1 C1 l1 L13 d6 c2 K1'],
  [21, 9, 'K1 G1 C1 l1 L13 d6 c2 K1'],
  [22, 9, 'K1 G1 C1 l1 L13 d6 c2 K1'],
  [23, 9, 'K1 G1 C1 l1 L12 d7 c2 K1'],
  [24, 10, 'K1 G1 C1 l1 L11 d6 c2 K1'],
  [25, 12, 'K1 G1 C1 l1 L9 d4 c2 K1'],
  [26, 13, 'K18']
];

/* 分享壶壶嘴：从左侧阶梯式探出，再收回颈口。 */
const SERVER_SPOUT = [
  [8, 11, 'K3'],
  [9, 8, 'K1 G3'],
  [10, 7, 'K1 G5'],
  [11, 9, 'K1 G3'],
  [12, 10, 'K3']
];

/* 分享壶把手：8×8 格的方形套环，正好扣在壶身最宽处（第 16~23 行）。 */
const SERVER_HANDLE = [
  [16, 34, 'K8'],
  [17, 34, 'K1 G1 .4 C1 K1'],
  [18, 34, 'K1 G1 .4 C1 K1'],
  [19, 34, 'K1 G1 .4 C1 K1'],
  [20, 34, 'K1 G1 .4 C1 K1'],
  [21, 34, 'K1 G1 .4 C1 K1'],
  [22, 34, 'K1 G1 .4 C1 K1'],
  [23, 34, 'K8']
];

const TUMBLER = [
  [3, 19, 'K6'],
  [4, 19, 'K1 x4 K1'],
  [5, 19, 'K1 X4 K1'],
  [6, 12, 'K1 U2 k1 X12 k1 U2 K1'],
  [7, 10, 'K1 U4 k15 X3 K1'],
  [8, 10, 'K1 k2 X18 k2 K1'],
  [9, 11, 'K1 X20 K1'],
  [10, 12, 'K1 G1 C16 c1 K1'],
  [11, 12, 'K1 G1 C1 l2 L9 d3 c2 K1'],
  [12, 12, 'K1 G1 C1 l1 L10 d3 c2 K1'],
  [13, 12, 'K1 G1 C1 l1 L10 d3 c2 K1'],
  [14, 12, 'K1 G1 C1 l1 L10 d3 c2 K1'],
  [15, 12, 'K1 G1 C1 l1 L9 d4 c2 K1'],
  [16, 11, 'K1 E20 K1'],
  [17, 11, 'K1 R19 E1 K1'],
  [18, 11, 'K1 r1 R18 E1 K1'],
  [19, 11, 'K1 r1 R18 E1 K1'],
  [20, 11, 'K1 r1 R18 E1 K1'],
  [21, 11, 'K1 r1 R18 E1 K1'],
  [22, 11, 'K1 r1 R18 E1 K1'],
  [23, 11, 'K1 r1 R18 E1 K1'],
  [24, 11, 'K1 E20 K1'],
  [25, 12, 'K1 C18 K1'],
  [26, 13, 'K18']
];

/* 随行杯杯套上的像素咖啡豆：奶白描在砖红杯套上。 */
const TUMBLER_BEAN = [
  [17, 21, 'W3'],
  [18, 20, 'W5'],
  [19, 19, 'W4 k1 W2'],
  [20, 19, 'W3 k1 W3'],
  [21, 19, 'W2 k1 W4'],
  [22, 20, 'k1 W4'],
  [23, 21, 'W3']
];

const MUG_DEW = [[15, 12, 'i2'], [19, 12, 'i2'], [22, 12, 'i2']];
const GLASS_DEW = [[17, 12, 'i1'], [22, 30, 'i1']];

const ICE_CUBES = Object.freeze({
  mug: [
    [9, 14, 'J1 H2 I1 J1'], [10, 14, 'J1 I3 J1'], [11, 14, 'J1 I2 i1 J1'], [12, 14, 'J5'],
    [9, 24, 'J1 I2 H1 J1'], [10, 24, 'J1 H1 I2 J1'], [11, 24, 'J1 I1 i2 J1'], [12, 24, 'J5']
  ],
  glass: [
    [12, 14, 'J1 H2 I1 J1'], [13, 14, 'J1 I3 J1'], [14, 14, 'J1 I2 i1 J1'], [15, 14, 'J5'],
    [12, 25, 'J1 I2 H1 J1'], [13, 25, 'J1 H1 I2 J1'], [14, 25, 'J1 I1 i2 J1'], [15, 25, 'J5']
  ],
  server: [
    [17, 13, 'J1 H2 I1 J1'], [18, 13, 'J1 I3 J1'], [19, 13, 'J1 I2 i1 J1'], [20, 13, 'J5'],
    [17, 25, 'J1 I2 H1 J1'], [18, 25, 'J1 H1 I2 J1'], [19, 25, 'J1 I1 i2 J1'], [20, 25, 'J5']
  ],
  tumbler: [
    [11, 16, 'J1 H2 I1 J1'], [12, 16, 'J1 I3 J1'], [13, 16, 'J1 I2 i1 J1'], [14, 16, 'J5'],
    [11, 23, 'J1 I2 H1 J1'], [12, 23, 'J1 H1 I2 J1'], [13, 23, 'J1 I1 i2 J1'], [14, 23, 'J5']
  ]
});

/* 热奶咖的像素拉花：六格宽的小爱心，叠在液面上。 */
const LATTE_HEARTS = Object.freeze({
  mug: [[9, 18, 'N3'], [9, 23, 'N3'], [10, 18, 'N8'], [11, 19, 'N6'], [12, 20, 'N4']],
  glass: [[12, 18, 'N3'], [12, 23, 'N3'], [13, 18, 'N8'], [14, 19, 'N6'], [15, 20, 'N4']],
  server: [[18, 18, 'N3'], [18, 23, 'N3'], [19, 18, 'N8'], [20, 19, 'N6'], [21, 20, 'N4']],
  tumbler: [[11, 18, 'N3'], [11, 23, 'N3'], [12, 18, 'N8'], [13, 19, 'N6'], [14, 20, 'N4']]
});

/* 三缕蒸汽：金、浅紫、金；每缕都是 2 格宽的之字形像素条，彼此错开高度。 */
const STEAM_WISPS = Object.freeze([
  [[1, 15, 'Y2'], [2, 14, 'Y2'], [3, 14, 'Y2'], [4, 15, 'Y2'], [5, 16, 'Y2'], [6, 16, 'Y2']],
  [[0, 21, 'V2'], [1, 21, 'V2'], [2, 20, 'V2'], [3, 20, 'V2'], [4, 21, 'V2'], [5, 21, 'V2'], [6, 21, 'V2']],
  [[1, 27, 'Y2'], [2, 28, 'Y2'], [3, 28, 'Y2'], [4, 27, 'Y2'], [5, 26, 'Y2'], [6, 26, 'Y2']]
]);

/* 两枚小小的四芒星，左右各一，像掌机 sprite 的闪光提示。 */
const SPARKLES = [
  [2, 5, 'Z1'], [3, 4, 'Z1'], [3, 6, 'Z1'], [4, 5, 'Z1'],
  [5, 38, 'Z1'], [6, 37, 'Z1'], [6, 39, 'Z1'], [7, 38, 'Z1']
];

const VESSEL_LAYERS = Object.freeze({
  mug: { body: MUG, overlays: [MUG_HANDLE], dew: MUG_DEW },
  glass: { body: GLASS, overlays: [], dew: GLASS_DEW },
  server: { body: SERVER, overlays: [SERVER_SPOUT, SERVER_HANDLE], dew: [] },
  tumbler: { body: TUMBLER, overlays: [TUMBLER_BEAN], dew: [] }
});

/* ---------- 小工具：颜色、文本与图层 ---------- */

function escapeXml(value) {
  return String(value == null ? '' : value)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

function clampInt(value, min, max, fallback) {
  const number = Math.floor(Number(value));
  if (!Number.isFinite(number)) return fallback;
  return Math.min(max, Math.max(min, number));
}

function normalizeRings(value) {
  return clampInt(value, 0, 3, 0);
}

function normalizeVessel(value) {
  return VESSEL_KEYS.includes(value) ? value : 'mug';
}

function emptyGrid() {
  return Array.from({ length: ROWS }, () => new Array(COLS).fill('.'));
}

const RUN_PATTERN = /([A-Za-z.])(\d+)/g;

/* 把一行 'K1 H2 W3' 写进网格；'.' 是留空，不覆盖下层。越界部分被裁掉，不抛错。 */
function paint(grid, layers) {
  for (const layer of layers) {
    for (const [row, col, spec] of layer) {
      if (row < 0 || row >= ROWS) continue;
      let x = col;
      RUN_PATTERN.lastIndex = 0;
      let match;
      while ((match = RUN_PATTERN.exec(spec)) !== null) {
        const ch = match[1];
        const count = Number(match[2]);
        if (ch !== '.') {
          for (let i = 0; i < count; i += 1) {
            const cc = x + i;
            if (cc >= 0 && cc < COLS) grid[row][cc] = ch;
          }
        }
        x += count;
      }
    }
  }
  return grid;
}

function cupPalette(temp, brew) {
  const colors = PIXEL_THEME_COLORS;
  const liquids = temp === 'ice' ? LIQUID_ICE : LIQUID_STANDARD;
  const liquid = liquids[brew] || liquids.other;
  const band = BANDS[brew] || BANDS.other;
  const spark = temp === 'ice' ? '#3F928B' : (temp === 'room' ? '#B07C2C' : '#D2952B');
  return {
    K: colors.ink,
    k: colors.inkSoft,
    H: colors.white,
    W: colors.paperLight,
    P: colors.surface,
    S: '#D6C3A1',
    O: '#C5E1D0',
    B: band.base,
    b: band.dark,
    D: band.dot,
    L: liquid.base,
    l: liquid.light,
    d: liquid.dark,
    J: '#4C98A4',
    I: '#E8F7FB',
    i: '#B7DFEA',
    N: '#FFF3DC',
    G: colors.white,
    C: '#E2F2EF',
    c: '#A7D4CF',
    Y: '#D89B2E',
    V: '#9078AE',
    Z: spark,
    R: '#C64A31',
    r: '#DE7F63',
    E: '#9C3728',
    U: '#8E7696',
    X: '#372B3D',
    x: '#58485F'
  };
}

/* 把网格压成 rect：同行相邻同色格合并成一条水平色块，坐标全是整数。 */
function gridToRects(grid, palette, extraClass) {
  const rects = [];
  for (let row = 0; row < ROWS; row += 1) {
    let col = 0;
    while (col < COLS) {
      const ch = grid[row][col];
      let span = 1;
      while (col + span < COLS && grid[row][col + span] === ch) span += 1;
      if (ch !== '.' && palette[ch]) {
        const x = ORIGIN_X + col * CELL;
        const y = ORIGIN_Y + row * CELL;
        const width = span * CELL;
        const cls = extraClass ? ` class="${extraClass}"` : '';
        rects.push(`<rect${cls} x="${x}" y="${y}" width="${width}" height="${CELL}" fill="${palette[ch]}"/>`);
      }
      col += span;
    }
  }
  return rects.join('');
}

/* 杯渍环：沿椭圆周长取整数格点，去重；越出 44×30 网格的格点丢弃。 */
function ringCells(index) {
  const radius = RING_RADII[index];
  if (!radius) return [];
  const cells = new Set();
  for (let degree = 0; degree < 360; degree += 8) {
    const rad = (degree * Math.PI) / 180;
    const col = Math.round(RING_CENTER.col + radius.rx * Math.cos(rad));
    const row = Math.round(RING_CENTER.row + radius.ry * Math.sin(rad));
    if (col < 0 || col >= COLS || row < 0 || row >= ROWS) continue;
    cells.add(`${row},${col}`);
  }
  return [...cells].map((key) => {
    const [row, col] = key.split(',').map(Number);
    return { row, col };
  });
}

/* 像素椭圆局部会被碟子和杯身盖住，只留下碟外的一圈点阵。 */
function ringsToRects(rings) {
  const rects = [];
  for (let index = 0; index < rings; index += 1) {
    const radius = RING_RADII[index];
    const grid = emptyGrid();
    for (const { row, col } of ringCells(index)) grid[row][col] = '#';
    rects.push(`<g class="px-ring px-ring-${index + 1}" fill="${radius.color}">`
      + gridToRects(grid, { '#': radius.color })
      + '</g>');
  }
  return rects.join('');
}

function buildSteam(temp) {
  if (temp !== 'hot') return '';
  return STEAM_WISPS.map((wisp, index) => {
    const grid = emptyGrid();
    paint(grid, [wisp]);
    return `<g class="px-steam px-steam-${index + 1}" data-px-steam="${index + 1}">`
      + gridToRects(grid, { Y: '#D89B2E', V: '#9078AE' }) + '</g>';
  }).join('');
}

/* ---------- 像素杯主入口 ---------- */

/**
 * 生成一杯像素咖啡。参数与 buildCupSvg 同形。
 * @param {object|null} look deriveCupLook 的结果（temperature: hot|ice|room，brew: milk|black|amber|other）
 * @param {number|string} [uid] 实例标识（仅写到 data-cup-instance，本 SVG 不用 defs/id）
 * @param {{rings?: number, vessel?: 'mug'|'glass'|'server'|'tumbler', mode?: 'dynamic'|'classic'}} [options]
 * @returns {string} 完整的 <svg> 字符串
 */
export function buildPixelCupSvg(look, uid = 1, options = {}) {
  const opts = options && typeof options === 'object' ? options : {};
  const rings = normalizeRings(opts.rings);
  const vessel = normalizeVessel(opts.vessel);
  const dynamicTemp = look && TEMP_KEYS.includes(look.temperature) ? look.temperature : null;
  const forcedClassic = opts.mode === 'classic' || opts.mode === null;
  const isDynamic = Boolean(dynamicTemp) && !forcedClassic && opts.mode !== 'classic';
  const temp = isDynamic ? dynamicTemp : 'classic';
  const brew = isDynamic && BREW_KEYS.includes(look.brew) ? look.brew : 'milk';
  const time = isDynamic && ['morning', 'day', 'dusk', 'night'].includes(look.time) ? look.time : 'day';
  const palette = cupPalette(isDynamic ? temp : 'hot', brew);
  const isIce = isDynamic && temp === 'ice';
  const layers = VESSEL_LAYERS[vessel];

  const staticGrid = emptyGrid();
  /* 先画静态碟子与杯身。杯渍环不由这里叠：它是独立的点阵组，先于碟子铺在下面。 */
  paint(staticGrid, [SAUCER, layers.body, ...layers.overlays]);
  if (isIce && layers.dew.length) paint(staticGrid, [layers.dew]);
  if (isIce) paint(staticGrid, [ICE_CUBES[vessel]]);
  const hasLatteHeart = brew === 'milk' && !isIce;
  if (hasLatteHeart) paint(staticGrid, [LATTE_HEARTS[vessel]]);

  const sparkGrid = emptyGrid();
  paint(sparkGrid, [SPARKLES]);

  const classes = isDynamic
    ? `cup-svg cup-svg-dynamic cup-svg-${temp} cup-brew-${brew} pixel-cup-svg`
    : 'cup-svg cup-svg-classic pixel-cup-svg';
  const ariaLabel = isDynamic ? `一杯${TEMP_LABELS[temp]}${BREW_LABELS[brew]}` : CLASSIC_LABEL;
  const instance = String(uid == null ? '' : uid).replace(/[^\w-]/g, '').slice(0, 24);
  const dataBrew = isDynamic ? brew : 'milk';
  const attrs = [
    `class="${classes}"`,
    isDynamic ? `data-cup-temp="${temp}"` : 'data-cup-temp="classic"',
    `data-cup-brew="${dataBrew}"`,
    `data-cup-time="${time}"`,
    `data-cup-vessel="${vessel}"`,
    `data-cup-ring-count="${rings}"`,
    instance ? `data-cup-instance="${escapeXml(instance)}"` : '',
    `viewBox="0 0 ${VIEW_W} ${VIEW_H}"`,
    'role="img"',
    `aria-label="${escapeXml(ariaLabel)}"`,
    'xmlns="http://www.w3.org/2000/svg"',
    'shape-rendering="crispEdges"',
    'preserveAspectRatio="xMidYMid meet"',
    'focusable="false"'
  ].filter(Boolean);

  return `<svg ${attrs.join(' ')}>`
    + '<title>' + escapeXml(ariaLabel) + '</title>'
    + `<g class="px-rings">${ringsToRects(rings)}</g>`
    + `<g class="px-shadow">${gridToRects(staticGrid, palette)}</g>`
    + `<g class="px-sparkles">${gridToRects(sparkGrid, palette)}</g>`
    + buildSteam(isDynamic ? temp : 'hot')
    + '</svg>';
}

/* ---------- 像素方章 ---------- */

export const PIXEL_STAMP_ICONS = Object.freeze(['首', '三', '七', '恒', '卅', '冰', '拾', '省', '惠', '集', '夜', '专']);

function stampGlyph(icon) {
  const text = String(icon == null ? '' : icon).trim();
  return Array.from(text).length === 1 ? text : '印';
}

/**
 * 像素方章：24×24 格（每格 3 单位）的厚边方印，内部一枚像素字体汉字。
 * 全部使用 currentColor，外层 .ach-stamp 的 color（--stamp）可整体继承。
 * @param {string} icon 印章字（十二枚之一）
 * @returns {string} 完整 <svg class="pixel-stamp-svg"> 字符串
 */
export function buildPixelStampSvg(icon) {
  const glyph = stampGlyph(icon);
  const rects = [];
  const add = (col, row, w = 1, h = 1) => {
    rects.push(`<rect x="${col * 3}" y="${row * 3}" width="${w * 3}" height="${h * 3}"/>`);
  };

  /* 外框：两格厚，四角各削去一格，形成像素圆角。 */
  for (let row = 0; row < 24; row += 1) {
    for (let col = 0; col < 24; col += 1) {
      const edge = row < 2 || row > 21 || col < 2 || col > 21;
      if (!edge) continue;
      const corner = (row < 2 || row > 21) && (col < 2 || col > 21);
      if (corner && (row === 0 || row === 23) && (col === 0 || col === 23)) continue;
      add(col, row);
    }
  }
  /* 内衬细框（一格宽，内缩四格）。 */
  for (let i = 4; i <= 19; i += 1) {
    add(i, 4); add(i, 19); add(4, i); add(19, i);
  }
  /* 四边中点的方块铆钉，连着外框又压住内衬。 */
  add(11, 2, 2, 1); add(11, 21, 2, 1); add(2, 11, 1, 2); add(21, 11, 1, 2);
  /* 四角斜点 + 字周围四枚定位点。 */
  for (const [col, row] of [[3, 3], [20, 3], [3, 20], [20, 20], [6, 6], [17, 6], [6, 17], [17, 17]]) add(col, row);

  /* 每个字在底部内衬里配置 3 枚 1 格小点，让十二枚印章各有自己的点阵签名。 */
  let hash = 0;
  for (const ch of glyph) hash = (hash * 31 + ch.codePointAt(0)) >>> 0;
  for (let i = 0; i < 3; i += 1) {
    if (((hash >> (i * 3)) & 7) === 0) continue;
    let col = 6 + ((hash + i * 9) % 5) * 2;
    if ([11, 12, 13, 14].includes(col)) col = col + 2;
    add(col, 17);
  }

  return `<svg class="pixel-stamp-svg" viewBox="0 0 72 72" role="img" aria-label="${escapeXml(glyph + '字像素方章')}" xmlns="http://www.w3.org/2000/svg" shape-rendering="crispEdges" focusable="false">`
    + `<g class="pixel-stamp-frame" fill="currentColor">${rects.join('')}</g>`
    + `<text class="pixel-stamp-text" x="36" y="36" text-anchor="middle" dominant-baseline="central" fill="currentColor" font-size="30" font-weight="400">${escapeXml(glyph)}</text>`
    + '</svg>';
}

export default { buildPixelCupSvg, buildPixelStampSvg, PIXEL_THEME_COLORS, PIXEL_FONT_STACK, PIXEL_STAMP_ICONS };
