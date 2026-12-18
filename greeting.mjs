// Helvetica and Helvetica-Oblique advance widths in 1/1000 em, WinAnsi 32–255.
const widths = [
  278, 278, 355, 556, 556, 889, 667, 191, 333, 333, 389, 584, 278, 333, 278, 278,
  556, 556, 556, 556, 556, 556, 556, 556, 556, 556, 278, 278, 584, 584, 584, 556,
  1015, 667, 667, 722, 722, 667, 611, 778, 722, 278, 500, 667, 556, 833, 722, 778,
  667, 778, 722, 667, 611, 722, 667, 944, 667, 667, 611, 278, 278, 278, 469, 556,
  333, 556, 556, 500, 556, 556, 278, 556, 556, 222, 222, 500, 222, 833, 556, 556,
  556, 556, 333, 500, 278, 556, 500, 722, 500, 500, 500, 334, 260, 334, 584, 761,
  556, 761, 222, 556, 333, 1000, 556, 556, 333, 1000, 667, 333, 1000, 761, 611, 761,
  761, 222, 222, 333, 333, 350, 556, 1000, 333, 1000, 500, 333, 944, 761, 500, 667,
  278, 333, 556, 556, 556, 556, 260, 556, 333, 737, 370, 556, 584, 333, 737, 333,
  400, 584, 333, 333, 333, 556, 537, 278, 333, 333, 365, 556, 834, 834, 834, 611,
  667, 667, 667, 667, 667, 667, 1000, 722, 667, 667, 667, 667, 278, 278, 278, 278,
  722, 722, 778, 778, 778, 778, 778, 584, 778, 722, 722, 722, 722, 667, 667, 611,
  556, 556, 556, 556, 556, 556, 889, 500, 556, 556, 556, 556, 278, 278, 278, 278,
  556, 556, 556, 556, 556, 556, 556, 584, 611, 556, 556, 556, 556, 500, 556, 500,
];
const punctuation = '€\0‚ƒ„…†‡ˆ‰Š‹Œ\0Ž\0\0‘’“”•–—˜™š›œ\0žŸ';
export function byte(char) {
  const code = char.codePointAt(0);
  if ((code >= 32 && code <= 126) || (code >= 160 && code <= 255 && code !== 173)) return code;
  const index = punctuation.indexOf(char);
  return code && index >= 0 ? 128 + index : -1;
}

export function width(text, size) {
  return Array.from(text).reduce((sum, c) => sum + widths[byte(c) - 32], 0) * size / 1000;
}

// Keep this module identical in the checkout and PDF renderer.
export function greeting(value) {
  const text = value.normalize('NFC').replace(/\r\n?/g, '\n').trim();
  if (!text) return { lines: ['Ett äventyr väntar på dig.'] };
  if (Array.from(text).some(c => c !== '\n' && byte(c) < 0)) return { error: 'characters' };
  const lines = [];
  for (const paragraph of text.split('\n')) {
    let line = '';
    for (const word of paragraph.trim().split(/ +/)) {
      if (width(word, 16) > 510) return { error: 'length' };
      const next = line ? line + ' ' + word : word;
      if (width(next, 16) > 510) {
        lines.push(line);
        line = word;
      } else line = next;
    }
    lines.push(line);
  }
  return lines.length <= 2 ? { lines } : { error: 'length' };
}
