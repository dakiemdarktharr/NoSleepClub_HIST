import { boat, cathedral, cloud, cyclo, dragon, INKS, lamp, lantern, lotus, palace, palm, pavilion, postOffice, scooter, tree, type Popup } from './art';
/** A group is one glued-in pop-up: x across the page, z out from the crease, both in scene units. */
export type Group = { pieces: Popup; x?: number; z?: number; s?: number };
export type Spread = { id: string; back: string; floor: string; water?: boolean; paved?: boolean; width: number; groups: (narrow: boolean) => Group[] };
const cars = (pieces: Popup): Group => ({ pieces });
export const SPREADS: Spread[] = [
  { id: 'cover', back: INKS.ink, floor: INKS.paper, width: 18.8, groups: narrow => narrow ? [
    { pieces: [cloud(3.1, 3.1, .3, .5)] },
    { pieces: cathedral, x: .1, z: .1, s: .78 }, { pieces: [tree(-3.3, 1.2, .8), tree(3.4, 1.3, .85, INKS.leafLight)] },
    { pieces: postOffice, x: -2.1, z: 2.1, s: .43 }, { pieces: palace, x: 2.25, z: 2.5, s: .42 },
    { pieces: [scooter(-.6, 5, '#e8d9bd', .8), cyclo(1.5, 4.7, .75), tree(-3.9, 4.4, .42), tree(4.1, 4.6, .36, INKS.leafLight)] },
  ] : [
    { pieces: [cloud(8.3, 4.6, .2, .95), cloud(6.9, 3.2, .3, .6)] },
    { pieces: [tree(-8.6, 1.1, 1), tree(-2.35, .9, .92, INKS.leafLight), tree(2.5, .9, .98), tree(8.7, 1.2, 1.02, INKS.leafLight), tree(-10.4, 1.6, .9, INKS.leafLight), tree(10.5, 1.5, .92)] },
    { pieces: postOffice, x: -5.35, z: .5, s: .5 }, { pieces: cathedral, x: .1, z: .4, s: .64 }, { pieces: palace, x: 5.6, z: .6, s: .49 },
    { pieces: [lamp(-2.35, 3.1, .8), lamp(2.45, 3.1, .8), scooter(-3.4, 3.9, '#e8d9bd', .8), cyclo(1.2, 4, .8), scooter(4.2, 3.7, '#5b7f8c', .75, true), tree(-8.3, 3.4, .46), tree(8.6, 3.5, .5)] },
  ] },
  { id: 'post-office', paved: true, back: INKS.red, floor: INKS.paper, width: 14, groups: narrow => [
    { pieces: [cloud(5.6, 3, .3, .9, INKS.ochreLight)] },
    { pieces: postOffice, s: narrow ? .82 : 1 },
    { pieces: [tree(-6.5, 2.9, 1.05), tree(6.6, 3, .95, INKS.leafLight), lamp(-2.1, 3.6), lamp(2.1, 3.6)] },
    { pieces: [scooter(-3.4, 4.7, '#e8d9bd', 1.05), scooter(3.7, 4.5, '#5b7f8c', 1, true), cyclo(.9, 5.1, 1)] }, 
  ] },
  { id: 'cathedral', paved: true, back: '#a9bba6', floor: INKS.paper, width: 15, groups: narrow => [
    { pieces: [cloud(4.9, 3.1, .3, 1)] },
    { pieces: [tree(-4.7, .9, 1.15, INKS.leafDark), tree(4.8, .9, 1.3), tree(-7.4, 1.6, 1.1), tree(7.5, 1.4, 1.2, INKS.leafDark)] },
    { pieces: cathedral, s: .87 },
    { pieces: [lamp(-2.9, 3.5, .9), lamp(2.9, 3.5, .9), scooter(3.9, 4.6, '#c98d5c', 1), cyclo(-3.9, 4.6, 1), tree(6.3, 3.6, .7, INKS.leafLight), tree(-6.4, 3.6, .7, INKS.leafLight)] },
  ] },
  { id: 'palace', paved: true, back: '#c99b49', floor: INKS.paper, width: 14.6, groups: narrow => [
    { pieces: [cloud(5.4, 4, .3, .9)] },
    { pieces: [tree(-7, .5, .95, INKS.leafDark), tree(7, .5, 1.2, INKS.leafDark)] },
    { pieces: palace, s: narrow ? .8 : 1 },
    cars([...palm(-4.6, 3.3, 1.05), ...palm(4.6, 3.3, 1.05), ...palm(-6.9, 3.8, 1.15), ...palm(6.9, 3.8, 1.15)]),
    { pieces: [scooter(-2.4, 5, '#e8d9bd', 1), scooter(2.6, 5.1, '#8e3e34', 1, true)] },
  ] },
  { id: 'end', back: INKS.ink, floor: INKS.paper, water: true, width: 13, groups: narrow => [
    { pieces: pavilion, x: narrow ? 0 : 3.6, z: 0, s: narrow ? .95 : 1.25 },
    { pieces: [tree(narrow ? -3.3 : -.2, .7, .9), tree(narrow ? 3.4 : 7.2, .8, 1.05, INKS.leafLight), lantern(narrow ? -3.6 : -.5, 3.4, 1.8, .7), lantern(narrow ? 3.7 : 7.3, 2.9, 2, .8), dragon(narrow ? 0 : 3.5, narrow ? 3.5 : 4, .6, narrow ? .5 : .56)] },
    { pieces: [boat(narrow ? -1.8 : 1.4, 3.1, 1.1), lotus(narrow ? 1.4 : 3.9, 3.7, .62), lotus(narrow ? 2.4 : 5, 3.4, .5), lotus(narrow ? .4 : 6.3, 3.9, .55)] },
  ] },
];
