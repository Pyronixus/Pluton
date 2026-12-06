import { maskCode } from './text.js';

const STOP = new Set(
  (
    'the and for are but not you all any can had her was one our out has have him his how its may new now old see two way who did get let put say she too use that this with from they will would there their what about which when your said each than them these some into only other then more also been were very just over such like make made many most much must well here both even back after where does should could still those while being under between because through before another every without within against during'
    + ' les des une est pas pour que qui dans par sur avec sont aux ces son ses leur leurs mais plus comme cette fait elle elles nous vous ils être avoir ont été sans sous tout tous toute toutes entre aussi donc alors ainsi encore très peut ceux celui celle'
    + ' los las del por con una que para como pero sus más esta este esto son fue han ser muy sin sobre entre también cuando donde todo todos'
    + ' der die das und ist nicht ein eine mit von zu den dem des auf für auch sich als aber wie oder nach bei aus noch nur wird wurde sind war haben kann durch'
    + ' gli per una che non con sono dei delle della degli nel nella anche come più ma questo questa suo sua stato essere'
    + ' uma que não com para por mais como mas dos das são foi ser tem seu sua também quando onde todo todos'
  ).split(' '),
);

const MAX_TERMS = 32;

export function tokenize(text: string): string[] {
  const out: string[] = [];
  for (const m of text.toLowerCase().matchAll(/[\p{L}\p{N}][\p{L}\p{N}'’-]*[\p{L}\p{N}]/gu)) {
    const w = m[0].replace(/['’-]+/g, '');
    if (w.length >= 3 && w.length <= 32 && !STOP.has(w) && !/^\d+$/.test(w)) out.push(w);
  }
  return out;
}

export function countWords(body: string): number {
  return body.match(/[\p{L}\p{N}]+/gu)?.length ?? 0;
}

/** Bounded weighted term profile of a note (derived data; used for content similarity). */
export function noteTermProfile(title: string, headings: string[], tags: string[], body: string): [string, number][] {
  const tf = new Map<string, number>();
  const add = (text: string, w: number) => {
    for (const t of tokenize(text)) tf.set(t, (tf.get(t) ?? 0) + w);
  };
  add(maskCode(body).replace(/\[\[([^\]|#]*)[^\]]*\]\]/g, ' $1 ').replace(/https?:\/\/\S+/g, ' '), 1);
  add(title, 2);
  for (const h of headings) add(h, 1.5);
  for (const t of tags) add(t.replace(/[\/_-]/g, " "), 3);
  return [...tf]
    .map(([t, c]) => [t, Math.round((1 + Math.log(c)) * 100) / 100] as [string, number])
    .sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1))
    .slice(0, MAX_TERMS);
}
