/**
 * Word (.docx) template-preserving tool adapter.
 * Strictly follows Preserve-by-Cloning:
 *   - `doc.inspect_template`: reads ZIP/XML directly via `pizzip`
 *   - `doc.read_sections`: read-only semantic extraction via `mammoth`
 *   - `doc.replace_placeholders`: in-place XML replacement via `docxtemplater` + `pizzip`
 *   - `doc.create_report`: creates structured `.docx` via `docx` when no template is given
 */

import fs from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { parseDocx } from '../docx.js';
import { ERROR_CODES, RISK_LEVELS, errResult, okResult } from './contract.js';
import { createFileBackup, resolveWorkspacePath, writeFileAtomic } from './atomic-io.js';
import { findLeftoverPlaceholders } from './template-audit.js';

async function loadOptional(name, capability, installHint) {
  try {
    const mod = await import(name);
    return { mod: mod.default || mod, raw: mod };
  } catch {
    return {
      error: errResult({
        capability,
        code: ERROR_CODES.E_MISSING_DEPENDENCY,
        message: `未安装 ${name}，请先运行 ${installHint}`,
      }),
    };
  }
}

function stripXmlTags(xml) {
  return String(xml || '').replace(/<[^>]+>/g, '');
}

/**
 * Dependency-free, bounded DOCX text extraction for production ToolRuntime.
 * This is read-only and does not claim to preserve or edit document layout.
 */
export async function readDocxSections(input = {}, ctx = {}) {
  const file = typeof input.path === 'string' ? input.path : input.file;
  if (typeof file !== 'string' || !file.trim()) {
    throw Object.assign(new Error('Word 文件路径不能为空。'), { code: ERROR_CODES.E_INVALID_INPUT });
  }
  if (typeof ctx.workspaceRoot !== 'string' || !ctx.workspaceRoot) {
    throw new Error('DOCX reader requires a project workspace root.');
  }
  const { absPath, relPath } = resolveWorkspacePath(ctx.workspaceRoot, file);
  const buffer = await fs.readFile(absPath, { signal: ctx.signal });
  const parsed = parseDocx(buffer, { maxTableRows: 100, maxTableCols: 50 });
  const maxChars = Math.min(Math.max(1, Number(input.maxChars) || 12000), 100000);
  const sourceBlocks = parsed.blocks ?? [];
  const sections = [];
  let remaining = maxChars;
  let truncated = sourceBlocks.length > 1000;
  for (const block of sourceBlocks.slice(0, 1000)) {
    if (remaining <= 0) { truncated = true; break; }
    const text = String(block.text ?? '');
    if (!text) continue;
    const excerpt = text.slice(0, remaining);
    sections.push({
      id: String(block.anchor ?? `section:${sections.length + 1}`),
      kind: String(block.block_kind ?? 'paragraph'),
      text: excerpt,
    });
    remaining -= excerpt.length;
    if (excerpt.length < text.length) { truncated = true; break; }
  }
  const charCount = sections.reduce((total, section) => total + section.text.length, 0);
  return {
    path: relPath,
    sections,
    charCount,
    warnings: (parsed.warnings ?? []).slice(0, 200),
    truncated,
    contentHash: `sha256:${createHash('sha256').update(buffer).digest('hex')}`,
  };
}

export function registerWordTools(registry) {
  registry.register({
    capability: 'doc.inspect_template',
    riskLevel: RISK_LEVELS.L0,
    description: '检查 .docx 模板中的占位符、页眉页脚、表格数量与基础样式信息',
    async run(input, ctx) {
      const capability = 'doc.inspect_template';
      const { mod: PizZip, error } = await loadOptional('pizzip', capability, 'npm install pizzip docxtemplater');
      if (error) return error;

      const { absPath } = resolveWorkspacePath(ctx.workspaceRoot, input.file);
      const buf = await fs.readFile(absPath);
      const zip = new PizZip(buf);

      const docXml = zip.file('word/document.xml')?.asText() || '';
      const plain = stripXmlTags(docXml);
      const placeholders = findLeftoverPlaceholders(plain).map((t) =>
        t.replace(/^\{\{\s*|\s*\}\}$/g, ''),
      );
      const hasHeaderFooter = zip.file(/^word\/(header|footer)\d*\.xml$/).length > 0;
      const tableCount = (docXml.match(/<w:tbl[\s>]/g) || []).length;
      const stylesXml = zip.file('word/styles.xml')?.asText() || '';
      const styleIds = [...new Set([...stylesXml.matchAll(/w:styleId="([^"]+)"/g)].map((m) => m[1]))].slice(0, 60);

      return okResult({
        capability,
        data: {
          placeholders,
          hasHeaderFooter,
          tableCount,
          styles: styleIds,
        },
      });
    },
  });

  registry.register({
    capability: 'doc.read_sections',
    riskLevel: RISK_LEVELS.L0,
    description: '只读提取 Word 文档正文文本（不用于回写排版）',
    async run(input, ctx) {
      const capability = 'doc.read_sections';
      const { mod: mammoth, error } = await loadOptional('mammoth', capability, 'npm install mammoth');
      if (error) return error;

      const { absPath } = resolveWorkspacePath(ctx.workspaceRoot, input.file);
      const buf = await fs.readFile(absPath);
      const result = await mammoth.extractRawText({ buffer: buf });
      const maxChars = Math.min(Number(input.maxChars) || 12000, 100000);
      const text = String(result.value || '').slice(0, maxChars);

      const sections = text
        .split(/\n{2,}/)
        .map((block, idx) => ({ id: `section:${idx + 1}`, text: block.trim() }))
        .filter((s) => s.text.length > 0);

      return okResult({
        capability,
        warnings: (result.messages || []).map((m) => m.message).filter(Boolean),
        data: { sections, charCount: text.length },
      });
    },
  });

  registry.register({
    capability: 'doc.replace_placeholders',
    riskLevel: RISK_LEVELS.L1,
    description: '在 .docx 模板原 XML 上保真替换占位符并检查残留变量',
    async run(input, ctx) {
      const capability = 'doc.replace_placeholders';
      const pz = await loadOptional('pizzip', capability, 'npm install pizzip docxtemplater');
      if (pz.error) return pz.error;
      const dt = await loadOptional('docxtemplater', capability, 'npm install pizzip docxtemplater');
      if (dt.error) return dt.error;

      const PizZip = pz.mod;
      const Docxtemplater = dt.mod;

      const tpl = resolveWorkspacePath(ctx.workspaceRoot, input.templateFile);
      const out = resolveWorkspacePath(ctx.workspaceRoot, input.outputFile || input.templateFile);

      const content = await fs.readFile(tpl.absPath);
      const zip = new PizZip(content);
      const doc = new Docxtemplater(zip, {
        paragraphLoop: true,
        linebreaks: true,
        delimiters: { start: '{{', end: '}}' },
      });

      const values = input.values && typeof input.values === 'object' ? input.values : {};
      doc.render(values);

      const renderedZip = doc.getZip();
      const outDocXml = renderedZip.file('word/document.xml')?.asText() || '';
      const leftoverTokens = findLeftoverPlaceholders(stripXmlTags(outDocXml));
      const missingKeys = Object.keys(values).filter((k) => values[k] === undefined || values[k] === null);

      const backup = ctx.backupFn
        ? await ctx.backupFn(out.absPath)
        : await createFileBackup(out.absPath, ctx.backupDir);

      const buf = renderedZip.generate({ type: 'nodebuffer' });
      await writeFileAtomic(out.absPath, buf);

      const verifyHints = [
        leftoverTokens.length === 0
          ? '未检测到残留 {{...}} 占位符'
          : `检测到未替换残留占位符：${leftoverTokens.join(', ')}`,
      ];

      return okResult({
        capability,
        backupId: backup?.backupId,
        preserveRisk: leftoverTokens.length > 0 ? 'medium' : 'low',
        verifyHints,
        changedFiles: [
          {
            path: out.relPath,
            summary: `按模板 ${tpl.relPath} 保真替换 ${Object.keys(values).length} 个变量`,
            locator: 'document.xml',
          },
        ],
        data: {
          replacedKeys: Object.keys(values),
          missingKeys,
          leftoverTokens,
        },
      });
    },
  });

  registry.register({
    capability: 'doc.create_report',
    riskLevel: RISK_LEVELS.L1,
    description: '无模板时根据结构化块创建新的 .docx 报告',
    async run(input, ctx) {
      const capability = 'doc.create_report';
      const { raw: docx, error } = await loadOptional('docx', capability, 'npm install docx');
      if (error) return error;

      const { absPath, relPath } = resolveWorkspacePath(ctx.workspaceRoot, input.outputFile);
      const children = [];

      if (input.title) {
        children.push(
          new docx.Paragraph({
            text: String(input.title),
            heading: docx.HeadingLevel.TITLE,
          }),
        );
      }

      const blocks = Array.isArray(input.blocks) ? input.blocks : [];
      for (const block of blocks) {
        if (block.type === 'heading') {
          children.push(
            new docx.Paragraph({
              text: String(block.text || ''),
              heading: docx.HeadingLevel.HEADING_2,
            }),
          );
        } else {
          children.push(new docx.Paragraph({ text: String(block.text || '') }));
        }
      }

      const doc = new docx.Document({ sections: [{ children }] });
      const buf = await docx.Packer.toBuffer(doc);

      const backup = ctx.backupFn
        ? await ctx.backupFn(absPath)
        : await createFileBackup(absPath, ctx.backupDir);

      await writeFileAtomic(absPath, buf);

      return okResult({
        capability,
        backupId: backup?.backupId,
        changedFiles: [{ path: relPath, summary: `生成 Word 报告（${blocks.length} 个内容块）` }],
        data: { blockCount: blocks.length },
      });
    },
  });
}
