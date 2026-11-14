/**
 * Minimal PDF writer for fixtures: one Helvetica text line per page. The text
 * is ASCII so pdftotext can extract it without embedding a CJK font.
 */
export function makePdf(pages) {
  const pageTexts = pages.length ? pages : [''];
  const pageCount = pageTexts.length;
  const fontId = 3;
  const firstPageId = 4;
  const firstContentId = firstPageId + pageCount;
  const maxId = firstContentId + pageCount - 1;

  const objects = new Map();
  objects.set(1, '<< /Type /Catalog /Pages 2 0 R >>');
  objects.set(
    2,
    `<< /Type /Pages /Kids [${pageTexts.map((_, index) => `${firstPageId + index} 0 R`).join(' ')}] /Count ${pageCount} >>`,
  );
  objects.set(fontId, '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>');

  pageTexts.forEach((text, index) => {
    const pageId = firstPageId + index;
    const contentId = firstContentId + index;
    objects.set(
      pageId,
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 ${fontId} 0 R >> >> /Contents ${contentId} 0 R >>`,
    );
    const escaped = String(text).replace(/([\\()])/g, '\\$1');
    const stream = `BT /F1 12 Tf 72 720 Td (${escaped}) Tj ET`;
    objects.set(
      contentId,
      `<< /Length ${Buffer.byteLength(stream, 'latin1')} >>\nstream\n${stream}\nendstream`,
    );
  });

  let output = '%PDF-1.4\n%\xE2\xE3\xCF\xD3\n';
  const offsets = new Map();
  for (let id = 1; id <= maxId; id += 1) {
    offsets.set(id, Buffer.byteLength(output, 'latin1'));
    output += `${id} 0 obj\n${objects.get(id)}\nendobj\n`;
  }

  const xrefOffset = Buffer.byteLength(output, 'latin1');
  output += `xref\n0 ${maxId + 1}\n`;
  output += '0000000000 65535 f \n';
  for (let id = 1; id <= maxId; id += 1) {
    output += `${String(offsets.get(id)).padStart(10, '0')} 00000 n \n`;
  }
  output += `trailer\n<< /Size ${maxId + 1} /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`;
  return Buffer.from(output, 'latin1');
}
