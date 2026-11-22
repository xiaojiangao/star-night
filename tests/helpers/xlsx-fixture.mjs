function escapeXml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

export function zipStored(files, { encryptedNames = [] } = {}) {
  const localParts = [];
  const centralParts = [];
  let offset = 0;
  for (const [name, content] of Object.entries(files)) {
    const nameBuffer = Buffer.from(name, 'utf8');
    const data = Buffer.isBuffer(content) ? content : Buffer.from(content, 'utf8');
    const flags = encryptedNames.includes(name) ? 1 : 0;
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(flags, 6);
    local.writeUInt16LE(0, 8);
    local.writeUInt32LE(0, 14);
    local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(nameBuffer.length, 26);
    local.writeUInt16LE(0, 28);
    localParts.push(local, nameBuffer, data);

    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(flags, 8);
    central.writeUInt16LE(0, 10);
    central.writeUInt32LE(0, 16);
    central.writeUInt32LE(data.length, 20);
    central.writeUInt32LE(data.length, 24);
    central.writeUInt16LE(nameBuffer.length, 28);
    central.writeUInt16LE(0, 30);
    central.writeUInt16LE(0, 32);
    central.writeUInt32LE(offset, 42);
    centralParts.push(central, nameBuffer);
    offset += local.length + nameBuffer.length + data.length;
  }
  const centralBuffer = Buffer.concat(centralParts);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(Object.keys(files).length, 8);
  end.writeUInt16LE(Object.keys(files).length, 10);
  end.writeUInt32LE(centralBuffer.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...localParts, centralBuffer, end]);
}

/**
 * Build a minimal XLSX. Each sheet supplies its own `<sheetData>` XML so tests
 * can exercise shared strings, formulas, merged cells and empty sheets.
 */
export function makeXlsx({
  sheets,
  sharedStrings = [],
  extraFiles = {},
}) {
  const workbook = `<workbook><sheets>${
    sheets.map((sheet, index) => {
      const state = sheet.state && sheet.state !== 'visible' ? ` state="${escapeXml(sheet.state)}"` : '';
      return `<sheet name="${escapeXml(sheet.name)}" sheetId="${index + 1}"${state} r:id="rId${index + 1}"/>`;
    }).join('')
  }</sheets></workbook>`;
  const rels = `<Relationships>${
    sheets.map((sheet, index) => (
      `<Relationship Id="rId${index + 1}" Target="worksheets/sheet${index + 1}.xml"/>`
    )).join('')
  }</Relationships>`;
  const shared = `<sst>${
    sharedStrings.map((text) => `<si><t>${escapeXml(text)}</t></si>`).join('')
  }</sst>`;
  const files = {
    'xl/workbook.xml': workbook,
    'xl/_rels/workbook.xml.rels': rels,
    'xl/sharedStrings.xml': shared,
    ...extraFiles,
  };
  sheets.forEach((sheet, index) => {
    const merges = (sheet.merges ?? []).length
      ? `<mergeCells>${
        sheet.merges.map((ref) => `<mergeCell ref="${escapeXml(ref)}"/>`).join('')
      }</mergeCells>`
      : '';
    files[`xl/worksheets/sheet${index + 1}.xml`] = `<worksheet><sheetData>${sheet.rows ?? ''}</sheetData>${merges}</worksheet>`;
  });
  return zipStored(files);
}
