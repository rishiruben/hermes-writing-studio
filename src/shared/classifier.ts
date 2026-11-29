/**
 * AIP provenance classifier (deterministic, auditable — no model in the loop).
 * Interoperable 1:1 with byoa-writing-studio/shared/classifier.ts.
 */

export type Origin = 'human' | 'correction' | 'rephrase' | 'ai';

export interface Thresholds {
  correctionCharSim: number;
  rephrasePrecision: number;
  rephraseMaxNovel: number;
}

export const DEFAULT_THRESHOLDS: Thresholds = {
  correctionCharSim: 0.8,
  rephrasePrecision: 0.45,
  rephraseMaxNovel: 8,
};

export interface Span {
  start: number;
  end: number;
  text: string;
}

export interface Classified extends Span {
  origin: Origin;
  charSim: number;
  precision: number;
  novel: number;
  basis?: string;
}

const STOPWORDS = new Set(
  (
    'a an the and or but nor so yet for of in on at to from by with without within into onto upon about above ' +
    'below over under between among through during before after since until while as than then that this these ' +
    'those there here it its it\'s is are was were be been being am do does did doing done have has had having ' +
    'i me my mine myself we us our ours you your yours he him his she her hers they them their theirs what which ' +
    'who whom whose when where why how all any both each few more most other some such no not only own same too ' +
    'very can could will would shall should may might must just also even still ever never again once if because ' +
    'though although whether either neither one ones s t don\'t didn\'t isn\'t wasn\'t aren\'t weren\'t'
  ).split(/\s+/),
);

export function tokenize(text: string): string[] {
  return (text.toLowerCase().match(/[\p{L}\p{N}]+(?:['’][\p{L}]+)*/gu) ?? []).map((t) => t.replace(/’/g, "'"));
}

export function stem(word: string): string {
  let w = word.replace(/'s$/, '');
  if (w.length > 5 && w.endsWith('ing')) w = w.slice(0, -3);
  else if (w.length > 4 && (w.endsWith('ied') || w.endsWith('ies'))) w = w.slice(0, -3) + 'y';
  else if (w.length > 4 && w.endsWith('ed')) w = w.slice(0, -2);
  else if (w.length > 4 && w.endsWith('ly')) w = w.slice(0, -2);
  else if (w.length > 3 && w.endsWith('s') && !w.endsWith('ss') && !w.endsWith('us')) w = w.slice(0, -1);
  if (w.length > 3 && w[w.length - 1] === w[w.length - 2] && !/[slz]/.test(w[w.length - 1])) w = w.slice(0, -1);
  if (w.length > 3 && w.endsWith('e')) w = w.slice(0, -1);
  return w;
}

export function contentWords(text: string): Set<string> {
  const out = new Set<string>();
  for (const t of tokenize(text)) if (!STOPWORDS.has(t) && t.length > 1) out.add(stem(t));
  return out;
}

export function normalize(text: string): string {
  return text.toLowerCase().replace(/[’‘]/g, "'").replace(/[“”]/g, '"').replace(/\s+/g, ' ').trim();
}

export function charSimilarity(a: string, b: string, floor = 0): number {
  if (a === b) return 1;
  const la = a.length;
  const lb = b.length;
  if (!la || !lb) return 0;
  if (Math.min(la, lb) / Math.max(la, lb) < floor) return 0;
  let prev = new Array<number>(lb + 1);
  let cur = new Array<number>(lb + 1);
  for (let j = 0; j <= lb; j++) prev[j] = j;
  for (let i = 1; i <= la; i++) {
    cur[0] = i;
    const ca = a.charCodeAt(i - 1);
    for (let j = 1; j <= lb; j++) {
      const cost = ca === b.charCodeAt(j - 1) ? 0 : 1;
      cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + cost);
    }
    [prev, cur] = [cur, prev];
  }
  return 1 - prev[lb] / Math.max(la, lb);
}

export function splitSentences(text: string): Span[] {
  const spans: Span[] = [];
  const re = /[.!?…]+["'”’)\]]*(?=\s|$)|\n/g;
  let start = 0;
  let m: RegExpExecArray | null;
  const push = (s: number, e: number) => {
    while (s < e && /\s/.test(text[s])) s++;
    while (e > s && /\s/.test(text[e - 1])) e--;
    if (e > s) spans.push({ start: s, end: e, text: text.slice(s, e) });
  };
  while ((m = re.exec(text))) {
    const end = m.index + m[0].length;
    push(start, end);
    start = end;
  }
  push(start, text.length);
  return spans;
}

interface CorpusEntry {
  text: string;
  norm: string;
  content: Set<string>;
}

export class SentenceCorpus {
  entries: CorpusEntry[] = [];
  private index = new Map<string, number[]>();
  vocabulary = new Set<string>();
  private normSet = new Set<string>();

  constructor(texts: Iterable<string> = []) {
    for (const t of texts) this.add(t);
  }

  add(text: string) {
    for (const s of splitSentences(text)) {
      const norm = normalize(s.text);
      if (!norm || this.normSet.has(norm)) continue;
      this.normSet.add(norm);
      const content = contentWords(s.text);
      const id = this.entries.length;
      this.entries.push({ text: s.text, norm, content });
      for (const w of content) {
        this.vocabulary.add(w);
        const list = this.index.get(w);
        if (list) list.push(id);
        else this.index.set(w, [id]);
      }
      for (const t of tokenize(s.text)) this.vocabulary.add(stem(t));
    }
  }

  hasExact(norm: string): boolean {
    return this.normSet.has(norm);
  }

  candidates(content: Set<string>, k: number): CorpusEntry[] {
    const counts = new Map<number, number>();
    for (const w of content) for (const id of this.index.get(w) ?? []) counts.set(id, (counts.get(id) ?? 0) + 1);
    return [...counts.entries()]
      .sort((a, b) => b[1] - a[1] || a[0] - b[0])
      .slice(0, k)
      .map(([id]) => this.entries[id]);
  }

  get size() {
    return this.entries.length;
  }
}

export function classifySentence(span: Span, corpus: SentenceCorpus, th: Thresholds = DEFAULT_THRESHOLDS): Classified {
  const norm = normalize(span.text);
  const tokens = tokenize(span.text);
  const content = contentWords(span.text);
  const base = { ...span, charSim: 0, precision: 0, novel: content.size };
  if (tokens.length === 0) return { ...base, origin: 'human', precision: 1, novel: 0 };
  if (corpus.hasExact(norm)) return { ...base, origin: 'human', charSim: 1, precision: 1, novel: 0 };

  const cands = corpus.candidates(content.size ? content : new Set(tokens.map(stem)), 5);
  let best = 0;
  let basis: string | undefined;
  for (const c of cands) {
    const sim = charSimilarity(norm, c.norm, th.correctionCharSim);
    if (sim > best) {
      best = sim;
      basis = c.text;
    }
  }
  if (best >= th.correctionCharSim) {
    return { ...base, origin: 'correction', charSim: best, precision: 1, novel: 0, basis: basis?.slice(0, 160) };
  }

  if (content.size === 0) {
    const allKnown = tokens.every((t) => corpus.vocabulary.has(stem(t)));
    return { ...base, origin: allKnown ? 'rephrase' : 'ai', charSim: best, precision: allKnown ? 1 : 0, novel: 0 };
  }

  const union = new Set<string>();
  let bestRecall = 0;
  for (const c of cands.slice(0, 3)) {
    for (const w of c.content) union.add(w);
    if (c.content.size > 0) {
      let matched = 0;
      for (const w of c.content) if (content.has(w)) matched++;
      bestRecall = Math.max(bestRecall, matched / c.content.size);
    }
  }
  let overlap = 0;
  for (const w of content) if (union.has(w)) overlap++;
  const precision = overlap / content.size;
  const novel = content.size - overlap;
  const isRephrase = (precision >= th.rephrasePrecision || bestRecall >= 0.5) && novel <= th.rephraseMaxNovel;
  const origin: Origin = isRephrase ? 'rephrase' : 'ai';
  return { ...base, origin, charSim: best, precision, novel, basis: cands[0]?.text.slice(0, 160) };
}

export function classifyText(text: string, corpus: SentenceCorpus, th: Thresholds = DEFAULT_THRESHOLDS): Classified[] {
  return splitSentences(text).map((s) => classifySentence(s, corpus, th));
}

export function aiRanges(classified: Classified[]): Array<{ start: number; end: number }> {
  const out: Array<{ start: number; end: number }> = [];
  let open: { start: number; end: number } | null = null;
  for (const c of classified) {
    if (c.origin === 'ai') {
      if (open) open.end = c.end;
      else open = { start: c.start, end: c.end };
    } else if (open) {
      out.push(open);
      open = null;
    }
  }
  if (open) out.push(open);
  return out;
}

export function launderedSpans(text: string, ledger: SentenceCorpus, minSim: number, minChars: number): Span[] {
  const out: Span[] = [];
  for (const s of splitSentences(text)) {
    if (s.text.length < minChars) continue;
    const norm = normalize(s.text);
    if (ledger.hasExact(norm)) {
      out.push(s);
      continue;
    }
    for (const c of ledger.candidates(contentWords(s.text), 3)) {
      if (charSimilarity(norm, c.norm, minSim) >= minSim) {
        out.push(s);
        break;
      }
    }
  }
  return out;
}
