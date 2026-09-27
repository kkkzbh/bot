const HAN_RUN = /[\p{Script=Han}]+/gu;
const WORD = /[\p{L}\p{N}]+/gu;

/** Han text becomes overlapping bigrams (a lone character stays whole); other scripts split into lowercase words. */
export function tokenize(text: string): string[] {
  const tokens: string[] = [];
  for (const [run] of text.matchAll(HAN_RUN)) {
    const chars = [...run];
    if (chars.length === 1) tokens.push(run);
    for (let i = 0; i + 1 < chars.length; i++) tokens.push(chars[i]! + chars[i + 1]!);
  }
  for (const [word] of text.replace(HAN_RUN, ' ').matchAll(WORD)) tokens.push(word.toLowerCase());
  return tokens;
}

/** BM25 of each document against the query within this document set, saturated into [0, 1). */
export function bm25Scores(query: string, documents: readonly string[], k1 = 1.2, b = 0.75): number[] {
  const terms = [...new Set(tokenize(query))];
  if (!terms.length || !documents.length) return documents.map(() => 0);
  const docs = documents.map((document) => {
    const counts = new Map<string, number>();
    const tokens = tokenize(document);
    for (const token of tokens) counts.set(token, (counts.get(token) ?? 0) + 1);
    return { counts, length: tokens.length };
  });
  const average = docs.reduce((total, doc) => total + doc.length, 0) / docs.length || 1;
  const idf = new Map(terms.map((term) => {
    const containing = docs.filter((doc) => doc.counts.has(term)).length;
    return [term, Math.log(1 + (docs.length - containing + 0.5) / (containing + 0.5))];
  }));
  const scores = docs.map((doc) => terms.reduce((score, term) => {
    const frequency = doc.counts.get(term) ?? 0;
    if (!frequency) return score;
    return score + idf.get(term)! * (frequency * (k1 + 1)) / (frequency + k1 * (1 - b + b * doc.length / average));
  }, 0));
  return scores.map((score) => score / (score + 3));
}
