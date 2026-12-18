import { createToolRegistry } from './registry.js';
import { registerExcelTools } from './excel-adapter.js';
import { registerWordTools } from './word-adapter.js';
import { registerPdfTools } from './pdf-adapter.js';
import { registerBrowserTools } from './browser-adapter.js';

export * from './contract.js';
export * from './atomic-io.js';
export * from './template-audit.js';
export * from './registry.js';
export { registerExcelTools } from './excel-adapter.js';
export { registerWordTools } from './word-adapter.js';
export { registerPdfTools } from './pdf-adapter.js';
export { registerBrowserTools } from './browser-adapter.js';

/**
 * Create a ToolRegistry pre-populated with all 13 Phase-1 office & browser capabilities.
 */
export function createOfficeBrowserToolRegistry() {
  const registry = createToolRegistry();
  registerExcelTools(registry);
  registerWordTools(registry);
  registerPdfTools(registry);
  registerBrowserTools(registry);
  return registry;
}
