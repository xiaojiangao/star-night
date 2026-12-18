import { handlerError } from './common.js';
import { filterTaskDeniedPaths } from '../task-access-policy.js';

export function createKnowledgeHandlers({ knowledge }) {
  return {
    'knowledge.search': async (args, context = {}) => {
      if (!knowledge) {
        throw handlerError('KNOWLEDGE_SERVICE_REQUIRED', '知识库检索服务未配置。');
      }
      const results = knowledge.search({
        query: args.query,
        limit: args.maxResults ?? 8,
        collectionIds: args.collectionIds ?? null,
      });
      const visibleResults = filterTaskDeniedPaths(results, context.deniedPaths, (item) => item.file);
      return {
        content: {
          evidence: visibleResults.map((item) => ({
            sourceId: String(item.chunkId ?? item.fileId ?? item.file ?? ''),
            path: item.file,
            locator: item.locator,
            quote: item.quote,
            score: Number(item.rank ?? 0),
            authority: 'data',
          })),
          notFound: visibleResults.length === 0,
        },
        sourceRef: 'knowledge:search',
        taint: ['untrusted-content'],
      };
    },
  };
}
