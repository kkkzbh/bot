/**
 * Casual IM punctuation for Chinese chat messages, as people type on phones:
 * no closing full stop, sentence breaks and short-clause commas become spaces.
 * Ellipses, question and exclamation marks carry tone and are kept.
 */
const SHORT_CLAUSE_LENGTH = 8;
const CLAUSE_BOUNDARY = /[\s，。！？；、…,.!?;~～]/u;

function casualizeLine(line: string): string {
  let text = line.trimEnd();
  // A lone trailing full stop reads as cold; "。。" style trails are deliberate.
  if (/[^。]。$/u.test(text)) text = text.slice(0, -1);
  text = text.replace(/。(?=[^\s。」』”）)])/gu, ' ');

  let result = '';
  let clauseLength = 0;
  for (let index = 0; index < text.length; index += 1) {
    const char = text[index]!;
    if (char === '，' && index < text.length - 1 && clauseLength <= SHORT_CLAUSE_LENGTH) {
      result += ' ';
      clauseLength = 0;
      continue;
    }
    result += char;
    clauseLength = CLAUSE_BOUNDARY.test(char) ? 0 : clauseLength + 1;
  }
  return result.replace(/ {2,}/g, ' ');
}

export function casualizeChatPunctuation(text: string): string {
  return text.split('\n').map(casualizeLine).join('\n');
}
