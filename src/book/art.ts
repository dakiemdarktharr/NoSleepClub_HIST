// The paper pop-ups. Every piece is an original vector drawing: an outline that is really cut (holes included)
// and the ink printed on its face. 100 drawing units are one unit in the scene; y points up from the page.
export const INKS = { ink: '#243b32', paper: '#ede5d3', light: '#f8f3e8', red: '#8e3e34', brass: '#9c8852', ochre: '#dcab4e', ochreLight: '#eccb82', brick: '#a94c3a', brickDark: '#7d3329', leaf: '#4f7257', leafDark: '#35543f', leafLight: '#7d9a6f', slate: '#4b5f63', white: '#fbf8ef' } as const;
const C = INKS;
export type Cut = { id?: string; z: number; x?: number; y?: number; s?: number; d: string; art: string; edge?: string; thick?: number; ride?: 1 | -1; dragon?: boolean };
/** A flat panel through the building's depth: roofs and side walls. Corners are [x, y, z] in drawing units. */
export type Panel = { panel: [number, number, number][]; color: string };
export type Piece = Cut | Panel;
export type Popup = Piece[];

const n = (v: number) => +v.toFixed(1);
const box = (x: number, y: number, w: number, h: number) => `M${n(x)} ${n(y)}h${n(w)}v${n(h)}h${n(-w)}z`;
/** A round-headed opening standing on y, w wide and h tall. */
const arch = (cx: number, y: number, w: number, h: number) => `M${n(cx - w / 2)} ${n(y)}v${n(h - w / 2)}a${n(w / 2)} ${n(w / 2)} 0 0 0 ${n(w)} 0v${n(w / 2 - h)}z`;
const disc = (cx: number, cy: number, r: number) => `M${n(cx - r)} ${n(cy)}a${n(r)} ${n(r)} 0 1 0 ${n(2 * r)} 0a${n(r)} ${n(r)} 0 1 0 ${n(-2 * r)} 0z`;
const fill = (d: string, color: string, extra = '') => `<path d="${d}" fill="${color}" ${extra}/>`;
const line = (d: string, color: string = C.ink, width = 2, extra = '') => `<path d="${d}" fill="none" stroke="${color}" stroke-width="${width}" stroke-linecap="round" stroke-linejoin="round" ${extra}/>`;
const range = (count: number) => Array.from({ length: count }, (_, i) => i);
const spread = (count: number, from: number, to: number) => range(count).map(i => from + (to - from) * (count === 1 ? .5 : i / (count - 1)));

/* ---------- Central Post Office: ochre walls, green shutters, the clock over the arch ---------- */
const shutters = (cx: number, y: number, w: number, h: number) => {
  const half = w / 2;
  return fill(box(cx - half, y, w, h), C.leafDark) + [-1, 1].map(side => {
    const x = side < 0 ? cx - half - half * .55 : cx + half * .05 + half * .5;
    return fill(box(x, y, half, h), C.leaf) + line(range(Math.floor(h / 8)).map(i => `M${n(x + 3)} ${n(y + 6 + i * 8)}h${n(half - 6)}`).join(''), C.leafDark, 1.6);
  }).join('') + line(box(cx - half * 1.55, y - 5, w * 1.55, 5), C.white, 5);
};
const wing = (side: 1 | -1): Cut => {
  const xs = spread(4, 172, 508).map(x => x * side), left = side < 0 ? -560 : 118;
  const holes = xs.map(x => arch(x, 8, 46, 92)).join('');
  return {
    z: 2, d: box(left, 0, 442, 240) + holes,
    art: fill(box(left, 0, 442, 240), C.ochre) + fill(box(left, 0, 442, 14), C.ochreLight)
      + fill(box(left, 124, 442, 9), C.white) + fill(box(left, 222, 442, 18), C.white) + line(`M${left} 218h442M${left} 120h442`, '#a87b2c', 2)
      + xs.map(x => line(arch(x, 8, 46, 92), C.white, 9) + shutters(x, 150, 34, 54)).join('')
      + spread(5, 124, 554).map(x => fill(box(x * side - 7, 14, 14, 206), C.ochreLight) + fill(box(x * side - 10, 206, 20, 9), C.white)).join(''),
  };
};
export const postOffice: Popup = [
  // The vaulted hall behind the front
  { z: .7, d: 'M-420 0V270Q-420 300 -390 306L0 372 390 306Q420 300 420 270V0z', art: fill('M-420 0V270L0 372 420 270V0z', C.brick) + line(range(17).map(i => `M${-400 + i * 50} 0V360`).join(''), C.brickDark, 3) },
  { z: 1.5, d: box(-540, 0, 1080, 214), art: fill(box(-540, 0, 1080, 214), '#5d3b1d') + range(9).map(i => fill(disc(-508 + i * 127, 62, 13), '#ffd987')).join('') },
  { panel: [[-560, 238, 200], [560, 238, 200], [420, 300, 70], [-420, 300, 70]], color: C.brick },
  { panel: [[-560, 0, 200], [-560, 238, 200], [-540, 238, 60], [-540, 0, 60]], color: '#c08f38' },
  { panel: [[560, 0, 200], [560, 238, 200], [540, 238, 60], [540, 0, 60]], color: '#c08f38' },
  wing(-1), wing(1),
  // Centre: entrance arch, cornice, clock gable
  { z: 2.45, d: 'M-124 0V292h20V330h28q10 0 14 18Q-40 398 0 402 40 398 62 348q4-18 14-18h28V292h20V0z' + arch(0, 10, 118, 186),
    art: fill(box(-124, 0, 248, 402), C.ochre) + fill(box(-124, 278, 248, 14), C.white) + fill(box(-104, 322, 208, 8), C.white) + line(arch(0, 10, 118, 186), C.white, 16) + line(arch(0, 10, 142, 210), '#a87b2c', 2)
      + line('M-62 348Q-40 398 0 402 40 398 62 348', C.white, 12) + [-1, 1].map(s => fill(box(s * 98 - 13, 0, 26, 278), C.ochreLight) + fill(box(s * 98 - 18, 262, 36, 16), C.white) + fill(box(s * 98 - 18, 0, 36, 16), C.white) + fill(disc(s * 78, 238, 13), C.leaf) + line(disc(s * 78, 238, 13), C.white, 4)).join('')
      + line('M-50 238h100M-50 250h100', '#a87b2c', 2) + fill(disc(0, 345, 36), C.white) },
  { z: 1.9, d: 'M-60 0V196a60 60 0 0 0 120 0V0z', art: fill(box(-60, 0, 120, 260), C.leafDark) + fill(arch(0, 0, 52, 110), '#ffd987') + line('M0 110V260M-60 136H60M-60 136a60 60 0 0 1 120 0M-42 178 0 136 42 178', C.leafLight, 5) },
  { id: 'clock', z: 2.62, d: disc(0, 345, 30), art: fill(disc(0, 345, 30), C.light) + line(disc(0, 345, 27), C.ink, 4) + range(12).map(i => { const a = i * Math.PI / 6; return line(`M${n(Math.sin(a) * 19)} ${n(345 + Math.cos(a) * 19)}L${n(Math.sin(a) * 23)} ${n(345 + Math.cos(a) * 23)}`, C.ink, 2.5); }).join('') },
  { z: 2.5, d: 'M-3 390V484H44Q35 467 44 450H3V390z', art: fill(box(-4, 388, 7.5, 100), C.light) + fill(box(3, 448, 44, 38), '#c23b2c') + fill('M22 458l3 7h7l-6 4 2 7-6-4-6 4 2-7-6-4h7z', '#f3cf55') },
];

/* ---------- Notre Dame: brick, two square towers, iron spires ---------- */
const bricks = (x: number, y: number, w: number, h: number) => line(range(Math.floor(h / 11)).map(r => `M${n(x)} ${n(y + r * 11)}h${n(w)}` + range(Math.ceil(w / 22)).map(c => `M${n(Math.min(x + w, x + c * 22 + (r % 2) * 11))} ${n(y + r * 11)}v11`).join('')).join(''), C.brickDark, 1.1, 'opacity=".55"');
const lancet = (cx: number, y: number, w: number, h: number) => fill(arch(cx, y, w, h), '#3c211c') + line(arch(cx, y, w, h), C.ochreLight, 4);
const tower = (side: 1 | -1): Cut => {
  const x = side * 152, l = x - 66;
  return {
    z: 2.15, d: `M${l} 0V352H${x - 72}V368H${x - 58}L${x - 5} 548H${x - 2}V566H${x - 12}V572H${x - 2}V588H${x + 2}V572H${x + 12}V566H${x + 2}V548H${x + 5}L${x + 58} 368H${x + 72}V352H${x + 66}V0z` + arch(x - 25, 262, 26, 70) + arch(x + 25, 262, 26, 70),
    art: fill(box(l - 8, 0, 148, 600), C.brick) + bricks(l, 0, 132, 352) + fill(`M${x - 60} 366L${x} 566 ${x + 60} 366z`, C.slate) + line(`M${x - 30} 366L${x} 560 ${x + 30} 366M${x - 44} 420H${x + 44}M${x - 28} 474H${x + 28}`, '#33474b', 3) + fill(box(x - 14, 546, 28, 50), C.ink)
      + fill(box(l - 8, 350, 150, 18), C.ochreLight) + fill(box(l, 236, 132, 9), C.ochreLight) + fill(box(l, 128, 132, 8), C.ochreLight)
      + lancet(x - 24, 156, 22, 58) + lancet(x + 24, 156, 22, 58) + lancet(x, 24, 50, 88) + [-25, 25].map(o => line(arch(x + o, 262, 26, 70), C.ochreLight, 5)).join('') + fill(box(l, 0, 9, 350), C.brickDark) + fill(box(x + 57, 0, 9, 350), C.brickDark),
  };
};
export const cathedral: Popup = [
  { z: .6, d: 'M-196 0V246L0 372 196 246V0z', art: fill('M-196 0V246L0 372 196 246V0z', C.brickDark) },
  { panel: [[-196, 246, 60], [0, 372, 60], [0, 330, 160], [-100, 270, 160]], color: C.brickDark },
  { panel: [[196, 246, 60], [0, 372, 60], [0, 330, 160], [100, 270, 160]], color: C.brick },
  { z: 1.2, d: box(-90, 0, 180, 250), art: fill(box(-90, 0, 180, 250), '#4a2620') + range(3).map(i => fill(disc(-54 + i * 54, 40, 9), '#ffd987')).join('') },
  { z: 1.75, d: `M-92 0V286L0 356 92 286V0z` + arch(0, 6, 58, 112) + arch(-62, 6, 36, 80) + arch(62, 6, 36, 80),
    art: fill('M-92 0V286L0 356 92 286V0z', C.brick) + bricks(-92, 0, 184, 290) + line('M-92 286L0 356 92 286', C.ochreLight, 12) + fill(box(-92, 128, 184, 8), C.ochreLight) + fill(box(-92, 266, 184, 7), C.ochreLight)
      + line(arch(0, 6, 58, 112), C.ochreLight, 11) + line(arch(-62, 6, 36, 80), C.ochreLight, 7) + line(arch(62, 6, 36, 80), C.ochreLight, 7)
      + fill(disc(0, 200, 45), C.ochreLight) + fill(disc(0, 200, 37), C.slate) + range(8).map(i => { const a = i * Math.PI / 4; return fill(disc(Math.cos(a) * 23, 200 + Math.sin(a) * 23, 8.5), i % 2 ? C.ochre : '#b9d0c4'); }).join('') + fill(disc(0, 200, 10), C.light) },
  { panel: [[-218, 0, 215], [-218, 352, 215], [-196, 246, 60], [-196, 0, 60]], color: C.brickDark },
  { panel: [[218, 0, 215], [218, 352, 215], [196, 246, 60], [196, 0, 60]], color: C.brickDark },
  tower(-1), tower(1),
  // The marble statue on the square
  { z: 3.5, d: 'M-34 0V14H-22V52H-15L-13 78Q-19 98-8 112-10 126 0 128 10 126 8 112 19 98 13 78L15 52H22V14H34V0z', art: fill(box(-34, 0, 68, 130), C.white) + fill(box(-22, 14, 44, 38), '#ddd6c6') + line('M-22 52h44M-34 14h68M-5 60-7 100M6 60 5 96M-8 112Q0 104 8 112', '#a9a08d', 2) },
  { z: 3.75, d: 'M-86 0Q-88 22-70 20-62 34-46 24-30 36-16 24 0 36 16 24 30 36 46 24 62 34 70 20 88 22 86 0z', art: fill(box(-90, 0, 180, 40), C.leaf) + range(13).map(i => fill(disc(-74 + i * 12.3, 11 + (i % 3) * 5, 4.5), i % 2 ? '#e9b84f' : '#d6624a')).join('') },
];

/* ---------- Independence Palace: white concrete, bamboo-joint screens ---------- */
const bamboo = (x: number, y: number, h: number) => fill(`M${x - 5} ${y}h10l-2 ${h / 3 - 3}h3v6h-3l1 ${h / 3 - 6}h2v6h-3l2 ${h / 3 - 3}h-10l2 ${3 - h / 3}h-3v-6h3l-1 ${6 - h / 3}h-2v-6h3z`, C.white);
export const palace: Popup = [
  { z: .7, d: `M-250 0V286H-150V338H-128V330H128V338H150V286H250V0z`, art: fill(box(-250, 0, 500, 340), '#e5decb') + fill(box(-150, 292, 300, 34), C.slate) + line(range(13).map(i => `M${-138 + i * 23} 292v34`).join(''), C.white, 6) + fill(box(-250, 278, 500, 10), C.white) },
  { z: .75, d: 'M-3 326V416H50Q41 397 50 378H3V326z', art: fill(box(-4, 324, 7.5, 94), C.ink) + fill(box(3, 376, 50, 42), '#c23b2c') + fill('M24 386l3 7h8l-6 5 2 7-7-4-7 4 2-7-6-5h8z', '#f3cf55') },
  { z: 1.2, d: box(-560, 0, 1120, 214), art: fill(box(-560, 0, 1120, 214), '#46594f') + range(22).map(i => fill(box(-546 + i * 51, 96, 30, 52), i % 5 === 2 ? '#ffd987' : '#5f766a')).join('') },
  { panel: [[-575, 236, 200], [575, 236, 200], [560, 236, 70], [-560, 236, 70]], color: '#f1ead9' },
  { panel: [[-575, 0, 200], [-575, 236, 200], [-560, 236, 70], [-560, 0, 70]], color: '#cfc6b0' },
  { panel: [[575, 0, 200], [575, 236, 200], [560, 236, 70], [560, 0, 70]], color: '#cfc6b0' },
  // One pierced sheet: arcade, screens, terrace
  { z: 2, d: box(-575, 0, 1150, 236) + range(10).map(i => box(-558 + i * 113.5, 6, 94, 62)).join('') + range(9).flatMap(b => b === 4 ? [] : range(5).map(i => box(-557 + b * 125 + i * 22, 92, 13, 78))).join('') + range(10).map(i => box(-558 + i * 113.5, 190, 94, 30)).join(''),
    art: fill(box(-575, 0, 1150, 236), '#f1ead9') + fill(box(-575, 74, 1150, 11), C.white) + fill(box(-575, 176, 1150, 9), C.white) + fill(box(-575, 226, 1150, 10), C.white) + line('M-575 72H575M-575 174H575M-575 224H575', '#b9ae95', 2.5)
      + range(9).flatMap(b => b === 4 ? [] : range(6).map(i => bamboo(-561.5 + b * 125 + i * 22, 90, 82))).join('') },
  { z: 2.5, d: `M-92 0V178H-104V190H104V178H92V0H72V70H-72V0z` + box(-60, 92, 120, 70), art: fill(box(-104, 0, 208, 190), C.white) + fill(box(-72, 74, 144, 8), '#cfc6b0') + line(box(-60, 92, 120, 70), '#b9ae95', 4) + line('M-104 178H104', '#b9ae95', 3) },
  { z: 2.2, d: box(-66, 88, 132, 78), art: fill(box(-66, 88, 132, 78), C.red) + line(range(6).map(i => `M${-44 + i * 18} 88v78`).join(''), '#c98d5c', 4) },
];

/* ---------- Street life ---------- */
const crown = 'M-14 0Q-10 60-14 96-62 92-74 128-112 142-98 182-118 224-76 238-66 282-20 272 10 304 42 272 88 276 86 234 120 214 100 176 108 136 66 126 50 92 14 98 10 60 14 0z';
export const tree = (x: number, z: number, s = 1, shade: string = C.leaf): Cut => ({ x, z, s, d: crown, art: fill(box(-120, 86, 240, 220), shade) + fill('M-14 0Q-10 60-14 104L-40 140-6 116 0 168 8 116 40 146 14 100Q10 60 14 0z', '#6b4a32') + line('M-70 176q18 16 38 4M20 226q20 16 42 0M-36 236q14 12 30 2M36 164q20 14 40-2M-88 206q8 8 18 6', C.leafDark, 5, 'opacity=".7"') });
const frond = (a: number, l: number) => { const x = Math.cos(a) * l, y = 236 + Math.sin(a) * l; return `M-3 232Q${n(x * .5 - 8)} ${n(y * .55 + 236 * .45 + 26)} ${n(x)} ${n(y - 18)} ${n(x * .55)} ${n(236 + Math.sin(a) * l * .4 + 6)} 5 226z`; };
const fronds = [2.95, 2.5, 2, 1.55, 1.1, .62, .18].map((a, i) => frond(a, i % 2 ? 78 : 92)).join('');
export const palm = (x: number, z: number, s = 1): Popup => [
  { x, z, s, d: 'M-8 0Q-3 120-5 234H6Q4 120 9 0z', art: fill(box(-12, 0, 26, 240), '#8a6a48') + line(range(14).map(i => `M-12 ${14 + i * 16}h26`).join(''), '#5f452d', 2.4) },
  ...[2.95, 2.5, 2, 1.55, 1.1, .62, .18].map((a, i): Cut => ({ x, z: z + .03 + (i % 3) * .05, s, thick: .02, d: frond(a, i % 2 ? 78 : 92), art: fill(fronds, i % 2 ? C.leaf : C.leafDark) })),
];
// A rider in a conical hat on a scooter
export const scooter = (x: number, z: number, shirt: string, s = 1, flip = false): Cut => {
  const art = fill(disc(-34, 14, 14), C.ink) + fill(disc(36, 14, 14), C.ink) + fill(disc(-34, 14, 6), C.light) + fill(disc(36, 14, 6), C.light)
    + fill('M-48 26Q-40 44-14 40L10 40 24 28 36 60 44 58 34 20H-20z', C.red) + fill('M-12 40-16 82Q-8 92 4 84L10 62 30 60 30 54 6 54 4 40z', shirt) + fill('M-8 40 14 38 18 20 26 20 22 44-6 50z', C.ink) + fill(disc(-6, 94, 9), '#d9a77c') + fill('M-30 92-5 114 20 92z', C.ochreLight) + line('M-30 92-5 114 20 92z', '#a87b2c', 2);
  const d = 'M-34 0A14 14 0 0 0-48 14Q-50 24-48 28-42 42-18 42L-16 80Q-15 88-14 92H-30L-5 114 20 92H3L6 82 11 64 34 62 46 60 40 28Q50 24 50 14A14 14 0 0 0 36 0Q22 0 22 14H-20Q-20 0-34 0z';
  return { x, z, s, ride: flip ? -1 : 1, d: flip ? mirror(d) : d, art: flip ? `<g transform="scale(-1 1)">${art}</g>` : art };
};
// The cyclo: passenger in front, driver behind
export const cyclo = (x: number, z: number, s = 1): Cut => ({ x, z, s, ride: 1, d: 'M-60 0A20 20 0 0 0-80 20Q-79 38-62 40L-46 74-52 84-56 88H-72L-48 112-22 88H-38L-34 76-24 60-10 62 0 90Q30 104 62 88L70 40Q82 36 82 18A18 18 0 0 0 46 14L-34 22-40 20A20 20 0 0 0-60 0z',
  art: fill(disc(-60, 20, 20), C.ink) + fill(disc(-60, 20, 14), C.paper) + fill(disc(64, 18, 18), C.ink) + fill(disc(64, 18, 12), C.paper) + line('M-60 20-24 58 0 26-40 18M-60 20-44 70', C.red, 5) + fill('M-52 88-56 60-36 44-30 48-40 64-34 84z', '#5b7f8c') + fill(disc(-46, 90, 8), '#d9a77c') + fill('M-72 88-48 112-22 88z', C.ochreLight)
    + fill('M-12 26 6 88Q30 104 62 88L72 34 50 20z', C.leafDark) + line('M4 88Q30 100 62 88', C.brass, 6) + fill(disc(34, 74, 8), '#d9a77c') + fill('M20 62H46L56 36H22z', '#e8d9bd') });
export const lamp = (x: number, z: number, s = 1): Cut => ({ x, z, s, thick: .03, d: 'M-9 0V8H-4V150H-26V170Q-26 182-18 186-10 182-10 170V158H-4V176H4V158H10V170Q10 182 18 186 26 182 26 170V150H4V8H9V0z', art: fill(box(-30, 0, 60, 190), C.ink) + fill(disc(-18, 170, 6), '#ffd987') + fill(disc(18, 170, 6), '#ffd987') });
export const lantern = (x: number, y: number, z: number, s = 1): Cut => ({ x, y, z, s, thick: .05, d: 'M-1 0V400H1V0H12V-8Q40-22 40-46T12-84V-92H4V-124H-4V-92H-12V-84Q-40-70-40-46T-12-8V0z', art: fill(box(-1.5, 0, 3, 400), C.brass) + fill(box(-42, -90, 84, 90), C.red) + line('M0-4V-88M-14-6Q-30-46-14-86M14-6Q30-46 14-86', '#c96a50', 2.5) + fill(box(-14, -8, 28, 10), C.brass) + fill(box(-14, -94, 28, 10), C.brass) + fill(box(-4, -126, 8, 32), C.ochre) });
export const cloud = (x: number, y: number, z: number, s = 1, color: string = C.light): Cut => ({ x, y, z, s, thick: .03, d: 'M-92 0Q-118 2-114 24-108 44-82 40-74 70-38 66-14 92 20 72 50 84 64 54 98 58 104 30 108 4 86 0z', art: fill(box(-120, 0, 240, 100), color) + line('M-82 40q6-14 22-14M-38 66q0-20 20-24M64 54q-8-16-26-12', C.brass, 3, 'opacity=".6"') });
// Pavilion and boats for the last page, after the brand's river-pavilion drawing
export const pavilion: Popup = [
  { z: 1.1, d: 'M-150 0V14H-132V96H-168Q-150 104-134 124H134Q150 104 168 96H132V14H150V0z' + range(5).map(i => box(-114 + i * 48, 16, 36, 74)).join(''), art: fill(box(-170, 0, 340, 130), C.red) + fill(box(-150, 0, 300, 14), C.light) + fill('M-168 96H168L134 124H-134z', C.leafDark) + line(range(20).map(i => `M${-150 + i * 16} 97l4 27`).join(''), C.ink, 1.6) },
  { z: .8, d: 'M-86 100V160H-122Q-96 172-78 204-40 216-10 214L-4 236H4L10 214Q40 216 78 204 96 172 122 160H86V100z' + range(3).map(i => box(-66 + i * 48, 128, 36, 30)).join(''), art: fill(box(-124, 100, 248, 140), C.red) + fill('M-122 160H122L78 204Q0 224-78 204z', C.leafDark) + fill(box(-6, 208, 12, 32), C.ochre) + line(range(13).map(i => `M${-92 + i * 15} 161l3 46`).join(''), C.ink, 1.6) },
];
export const boat = (x: number, z: number, s = 1): Cut => ({ x, z, s, ride: -1, d: 'M-90 26Q-60-2 0 0 60-2 92 28 60 20 44 20V40Q20 58-24 40V20Q-60 18-90 26z', art: fill(box(-92, 0, 186, 60), '#6b4a32') + fill('M-24 18V40Q20 58 44 40V18z', C.ochreLight) + line('M-14 20v24M4 20v28M24 20v26', '#a87b2c', 2.4) });
export const lotus = (x: number, z: number, s = 1): Cut => ({ x, z, s, d: 'M-3 0V30Q-40 30-46 58-28 56-22 60-24 80-8 92-4 100 0 104 4 100 8 92 24 80 22 60 28 56 46 58 40 30 3 30V0z', art: fill(box(-4, 0, 8, 34), C.leaf) + fill(box(-48, 28, 96, 80), '#d98873') + line('M0 34V100M-8 36Q-24 60-8 90M8 36Q24 60 8 90M-14 34Q-30 44-22 60M14 34Q30 44 22 60', C.red, 2.4) });
/** The owner's hand-drawn dragon (public/art/dragon.svg), cut from brass paper. */
export const dragon = (x: number, y: number, z: number, s = 1): Cut => ({ x, y, z, s, dragon: true, d: '', art: '' });

function mirror(d: string) {
  // Absolute commands only: M L Q A V H Z. Arcs swap their sweep flag.
  return d.replace(/([MLQAVHZz])([^MLQAVHZz]*)/g, (_, c: string, rest: string) => {
    const v = (rest.match(/-?\d*\.?\d+/g) || []).map(Number);
    if (c === 'V' || /z/i.test(c)) return c + v.join(' ');
    if (c === 'H') return 'H' + -v[0];
    if (c === 'A') return `A${v[0]} ${v[1]} 0 ${v[3]} ${1 - v[4]} ${-v[5]} ${v[6]}`;
    return c + v.map((value, i) => i % 2 ? value : -value).join(' ');
  });
}
