#!/usr/bin/env node
/**
 * Generates public/resume.pdf as a valid one-page placeholder, so the download
 * button works end-to-end before the real CV is dropped in.
 *
 * Writing the PDF by hand (rather than pulling in a PDF library for a file that
 * is about to be replaced) means computing the xref byte offsets ourselves —
 * hence the offset bookkeeping below.
 *
 * To replace: just overwrite public/resume.pdf. Nothing references this script
 * at build time.
 */

import { writeFile, mkdir } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';

const OUT = fileURLToPath(new URL('../public/resume.pdf', import.meta.url));

const lines = [
  { text: 'Kottana Indra Kiran', size: 26, y: 720 },
  { text: 'Full Stack Developer & AI Engineer', size: 13, y: 694 },
  { text: 'Visakhapatnam, India  .  kottanaindrakiran@gmail.com', size: 10, y: 674 },
  { text: 'PLACEHOLDER', size: 15, y: 610 },
  { text: 'This file is a stand-in so the download button can be wired up.', size: 11, y: 588 },
  { text: 'Replace public/resume.pdf with the real CV - no code change needed.', size: 11, y: 570 },
];

const content =
  'BT\n' +
  lines
    .map((l) => `/F1 ${l.size} Tf\n1 1 1 rg\n72 ${l.y} Td\n(${l.text.replace(/([()\\])/g, '\\$1')}) Tj\n0 0 Td\n`)
    .join('ET\nBT\n') +
  'ET\n';

// Dark page to match the site, then the text on top.
const stream = `q\n0.039 0.039 0.039 rg\n0 0 612 792 re\nf\nQ\n${content}`;

const objects = [
  '<< /Type /Catalog /Pages 2 0 R >>',
  '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
  '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 5 0 R >> >> /Contents 4 0 R >>',
  `<< /Length ${Buffer.byteLength(stream)} >>\nstream\n${stream}\nendstream`,
  '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
];

let pdf = '%PDF-1.4\n';
const offsets = [];

objects.forEach((body, i) => {
  offsets.push(Buffer.byteLength(pdf));
  pdf += `${i + 1} 0 obj\n${body}\nendobj\n`;
});

const xrefStart = Buffer.byteLength(pdf);
pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
offsets.forEach((o) => {
  pdf += `${String(o).padStart(10, '0')} 00000 n \n`;
});
pdf += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefStart}\n%%EOF\n`;

await mkdir(join(OUT, '..'), { recursive: true });
await writeFile(OUT, pdf, 'latin1');
console.log(`[resume] wrote placeholder ${OUT} (${Buffer.byteLength(pdf)} bytes)`);
