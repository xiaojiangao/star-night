import { zipStored } from './xlsx-fixture.mjs';

function escapeXml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function textShape(id, name, placeholder, text) {
  return `<p:sp><p:nvSpPr><p:cNvPr id="${id}" name="${escapeXml(name)}"/><p:cNvSpPr/><p:nvPr>${placeholder ? `<p:ph type="${placeholder}"/>` : ''}</p:nvPr></p:nvSpPr><p:txBody><a:bodyPr/><a:lstStyle/><a:p><a:r><a:t>${escapeXml(text)}</a:t></a:r></a:p></p:txBody></p:sp>`;
}

function tableShape(table) {
  const rows = table.map((row) => (
    `<a:tr>${row.map((cell) => (
      `<a:tc><a:txBody><a:bodyPr/><a:lstStyle/><a:p><a:r><a:t>${escapeXml(cell)}</a:t></a:r></a:p></a:txBody></a:tc>`
    )).join('')}</a:tr>`
  )).join('');
  return `<p:graphicFrame><p:nvGraphicFramePr><p:cNvPr id="10" name="Table"/></p:nvGraphicFramePr><a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/table"><a:tbl><a:tblGrid/>${rows}</a:tbl></a:graphicData></a:graphic></p:graphicFrame>`;
}

function pictureShape() {
  return '<p:pic><p:nvPicPr><p:cNvPr id="20" name="Picture"/><p:cNvPicPr/><p:nvPr/></p:nvPicPr><p:blipFill><a:blip/></p:blipFill><p:spPr/></p:pic>';
}

function chartShape() {
  return '<p:graphicFrame><p:nvGraphicFramePr><p:cNvPr id="21" name="Chart"/></p:nvGraphicFramePr><a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/chart"><c:chart/></a:graphicData></a:graphic></p:graphicFrame>';
}

function slideXml(slide) {
  const hidden = slide.hidden ? ' show="0"' : '';
  return `<p:sld xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"${hidden}><p:cSld><p:spTree><p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr/>${slide.title ? textShape(2, 'Title', 'title', slide.title) : ''}${slide.body ? textShape(3, 'Body', 'body', slide.body) : ''}${slide.table ? tableShape(slide.table) : ''}${slide.image ? pictureShape() : ''}${slide.chart ? chartShape() : ''}</p:spTree></p:cSld></p:sld>`;
}

function notesXml(text) {
  return `<p:notes xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><p:cSld><p:spTree><p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr/>${textShape(2, 'Notes', 'body', text)}</p:spTree></p:cSld></p:notes>`;
}

export function makePptx({ slides }) {
  const presentation = `<p:presentation xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><p:sldIdLst>${slides.map((_, index) => `<p:sldId id="${256 + index}" r:id="rId${index + 1}"/>`).join('')}</p:sldIdLst></p:presentation>`;
  const rels = `<Relationships>${slides.map((_, index) => `<Relationship Id="rId${index + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="slides/slide${index + 1}.xml"/>`).join('')}</Relationships>`;
  const files = {
    'ppt/presentation.xml': presentation,
    'ppt/_rels/presentation.xml.rels': rels,
  };
  slides.forEach((slide, index) => {
    files[`ppt/slides/slide${index + 1}.xml`] = slideXml(slide);
    if (slide.notes) {
      files[`ppt/notesSlides/notesSlide${index + 1}.xml`] = notesXml(slide.notes);
      files[`ppt/slides/_rels/slide${index + 1}.xml.rels`] = `<Relationships><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/notesSlide" Target="../notesSlides/notesSlide${index + 1}.xml"/></Relationships>`;
    }
  });
  return zipStored(files);
}
