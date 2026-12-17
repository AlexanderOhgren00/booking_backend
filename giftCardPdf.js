import { readFileSync } from 'node:fs';
import { byte, greeting, width } from './greeting.mjs';

// Dahn's PowerPoint logo, 600×348 RGB, flattened on #9ADCC6 and zlib compressed.
const logo = readFileSync(new URL('./mint-logo.deflate', import.meta.url)).toString('latin1');
const web = 'www.mintescaperoom.se';
const email = 'info@mintescaperoom.se';

export function validity(date) {
  const local = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Stockholm' }).format(date);
  const [year, month, day] = local.split('-').map(Number);
  const last = new Date(Date.UTC(year + 1, month, 0)).getUTCDate();
  return new Date(Date.UTC(year + 1, month - 1, Math.min(day, last))).toISOString().slice(0, 10);
}

function stream(data, attrs = '') {
  return `<< /Length ${data.length} ${attrs} >>\nstream\n${data}\nendstream`;
}

// Single A4 page. All user strings are encoded as hex, never as PDF operators.
function document(commands, links) {
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Count 1 /Kids [3 0 R] >>',
    `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595.28 841.89]
      /Resources << /Font << /R 4 0 R /B 5 0 R /I 6 0 R >> /XObject << /Logo 7 0 R >> >>
      /Contents 8 0 R /Annots [${links.map((_, i) => (9 + i) + ' 0 R').join(' ')}] >>`,
    ...['Helvetica', 'Helvetica-Bold', 'Helvetica-Oblique'].map(font =>
      `<< /Type /Font /Subtype /Type1 /BaseFont /${font} /Encoding /WinAnsiEncoding >>`),
    stream(logo, '/Type /XObject /Subtype /Image /Width 600 /Height 348 /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /FlateDecode'),
    stream(commands.join('\n')), ...links
  ];
  let pdf = '%PDF-1.4\n%âãÏÓ\n';
  const offsets = objects.map((obj, i) => {
    const pos = pdf.length;
    pdf += `${i + 1} 0 obj\n${obj}\nendobj\n`;
    return String(pos).padStart(10, '0') + ' 00000 n \n';
  });
  const count = objects.length + 1;
  return Buffer.from(pdf + `xref\n0 ${count}\n0000000000 65535 f \n${offsets.join('')}trailer\n<< /Size ${count} /Root 1 0 R >>\nstartxref\n${pdf.length}\n%%EOF\n`, 'latin1');
}

export function giftCardPdf(order, reference) {
  const { lines } = greeting(order.customer.message || '');
  if (!lines) throw new Error('INVALID_GREETING');
  const ops = [], links = [];
  function text(x, top, value, size = 15, font = 'R', color = '0 g') {
    const hex = Buffer.from(Array.from(value, byte)).toString('hex');
    ops.push(`BT ${color} /${font} ${size} Tf ${x} ${842 - top} Td <${hex}> Tj ET`);
  }
  function center(top, value, size, font) {
    text((595.28 - width(value, size)) / 2, top, value, size, font);
  }
  function link(x, top, label, url) {
    const y = 842 - top, right = x + width(label, 15);
    text(x, top, label, 15, 'R', '0 .28 .56 rg');
    ops.push(`0 .28 .56 RG .7 w ${x} ${y-2} m ${right} ${y-2} l S`);
    links.push(`<< /Type /Annot /Subtype /Link /Rect [${x} ${y-4} ${right} ${y+14}] /Border [0 0 0] /A << /S /URI /URI (${url}) >> >>`);
  }
  ops.push('.604 .863 .776 rg 14 567 567 255 re f', 'q 87 0 0 50 254 756 cm /Logo Do Q');
  center(120, 'PRESENTKORT', 24, 'R');
  const extra = (lines.length - 1) * 19;
  ops.push(`.824 .937 .898 rg 31 ${680-extra} 533 ${28+extra} re f`);
  lines.forEach((line, i) => center(153 + i * 19, line, 16, 'I'));
  const amount = new Intl.NumberFormat('sv-SE', { minimumFractionDigits: order.unitMinor % 100 ? 2 : 0 })
    .format(order.unitMinor / 100).replace(/[\u00a0\u202f]/g, ' ') + ' kr';
  center(208 + extra, amount, Math.min(48, 510 / width(amount, 1)), 'R');
  text(31, 258, 'Presentkortskod  ' + reference, 14);
  const expiry = 'Giltigt till  ' + (order.validUntil || validity(order.settledAt));
  text(564 - width(expiry, 14), 258, expiry, 14);
  ops.push('q 0 G .8 w [5 4] 0 d 40 553 m 581 553 l S [] 0 d',
    '11 558 m 11 563 18 563 18 558 c 18 553 11 553 11 558 c S',
    '11 548 m 11 553 18 553 18 548 c 18 543 11 543 11 548 c S',
    '17 556 m 34 546 l 17 550 m 34 560 l S Q');
  const heading = (y, label) => text(21, y, label, 16, 'B');
  heading(322, 'Ett äventyr väntar på dig!');
  text(21, 343, 'Hos Mint Escape Room i Uppsala väntar spännande äventyr, kluriga utmaningar');
  text(21, 362, 'och upplevelser att minnas tillsammans. Samla familjen, vännerna eller');
  text(21, 381, 'kollegorna – och se om ni tillsammans lyckas lösa mysteriet!');
  heading(417, 'Så använder du ditt presentkort');
  text(21, 438, '1.    Besök ');
  link(21 + width('1.    Besök ', 15), 438, web, 'https://' + web + '/');
  text(21 + width('1.    Besök ' + web, 15), 438, '.');
  text(21, 457, '2.    Välj escape room samt dag och tid som passar er.');
  text(21, 476, '3.    Ange din presentkortskod i samband med bokningen.');
  text(21, 500, 'Du behöver inte skriva ut presentkortet för att använda det. Det räcker att du har');
  text(21, 519, 'tillgång till presentkortskoden.');
  heading(555, 'Bra att veta');
  ['Presentkortet gäller hos Mint Escape Room i Uppsala.',
    'Presentkortets giltighetstid framgår av själva presentkortet.',
    'Bokning sker i mån av lediga tider.',
    'Presentkortet är en värdehandling. Förvara koden säkert.']
    .forEach((line, i) => text(21, 576 + i * 19, '•    ' + line));
  heading(669, 'Frågor eller funderingar?');
  text(21, 690, 'Vi hjälper dig gärna!');
  [['Webb', web, 'https://' + web + '/'], ['E-post', email, 'mailto:' + email],
    ['Telefon', '070-595 47 00', 'tel:+46705954700']].forEach(([key, label, url], i) => {
    text(21, 720 + i * 19, key + ':', 15, 'B');
    link(85, 720 + i * 19, label, url);
  });
  heading(794, 'Välkommen!');
  text(21, 814, 'Mint Escape Room – Uppsala');
  return document(ops, links);
}
