import { createKnowledgeHandlers } from './knowledge.js';
import { createProjectHandlers } from './project.js';
import { createWorkspaceHandlers } from './workspace.js';

export function createReadOnlyHandlers(options) {
  return {
    ...createWorkspaceHandlers(options),
    ...createKnowledgeHandlers(options),
    ...createProjectHandlers(options),
  };
}
