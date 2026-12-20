import { createToolRegistry } from './registry.js';
import { registerExcelTools } from './excel-adapter.js';
import { registerWordTools } from './word-adapter.js';
import { registerPdfTools } from './pdf-adapter.js';
import { registerPptTools } from './ppt-adapter.js';
import { registerCsvTools } from './csv-adapter.js';
import { registerFsTools } from './fs-adapter.js';
import { registerShellTools } from './shell-adapter.js';
import { registerBrowserTools } from './browser-adapter.js';
import { registerVisualVerifyTools } from './visual-verify-adapter.js';
import { registerFormulaRecalcTools } from './formula-recalc-adapter.js';
import { registerOcrTools } from './ocr-adapter.js';
import { registerPdfScreenshotTools } from './pdf-screenshot-helper.js';

export * from './contract.js';
export * from './atomic-io.js';
export * from './template-audit.js';
export * from './registry.js';
export * from './gateway-bridge.js';
export * from './steering-runner.js';
export * from './golden-office-pipeline.js';
export * from './mcp-config-store.js';
export { registerExcelTools } from './excel-adapter.js';
export { registerWordTools } from './word-adapter.js';
export { registerPdfTools } from './pdf-adapter.js';
export { registerPptTools } from './ppt-adapter.js';
export { registerCsvTools } from './csv-adapter.js';
export { registerFsTools } from './fs-adapter.js';
export { registerShellTools } from './shell-adapter.js';
export { registerBrowserTools } from './browser-adapter.js';
export { registerVisualVerifyTools, findLibreOffice } from './visual-verify-adapter.js';
export { registerFormulaRecalcTools } from './formula-recalc-adapter.js';
export { registerOcrTools } from './ocr-adapter.js';
export { registerPdfScreenshotTools } from './pdf-screenshot-helper.js';
export { normalizeMcpTool, registerMcpTools } from './mcp-client-adapter.js';

/**
 * Create a ToolRegistry pre-populated with all 31 unified StartNight capabilities:
 * Excel (4), Word (4), PDF (3 incl. OCR), Image OCR (1), PPT (1), CSV/TSV (2),
 * FS (6), Shell (1), Browser (6), Visual Verify (3).
 */
export function createOfficeBrowserToolRegistry() {
  const registry = createToolRegistry();
  registerExcelTools(registry);
  registerWordTools(registry);
  registerPdfTools(registry);
  registerOcrTools(registry);
  registerPptTools(registry);
  registerCsvTools(registry);
  registerFsTools(registry);
  registerShellTools(registry);
  registerBrowserTools(registry);
  registerVisualVerifyTools(registry);
  registerFormulaRecalcTools(registry);
  registerPdfScreenshotTools(registry);
  return registry;
}
