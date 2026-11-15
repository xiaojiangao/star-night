import { handlerError } from './common.js';

export function createKnowledgeHandlers({ knowledge }) {
  return {
    'knowledge.search': async (args) => {
      if (!knowledge) {
        throw handlerError('KNOWLEDGE_SERVICE_REQUIRED', '知识库检索服务未配置。');
      }
      const results = knowledge.search({
        query: args.query,
        limit: args.maxResults ?? 8,
        collectionIds: args.collectionIds ?? null,
      });
      return {
        content: {
          evidence: results.map((item) => ({
            sourceId: String(item.chunkId ?? item.fileId ?? item.file ?? ''),
            path: item.file,
            locator: item.locator,
            quote: item.quote,
            score: Number(item.rank ?? 0),
            authority: 'data',
          })),
          notFound: results.length === 0,
        },
        sourceRef: 'knowledge:search',
        taint: ['untrusted-content'],
      };
    },
  };
}
