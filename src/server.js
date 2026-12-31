#!/usr/bin/env node

import { createHash, randomUUID } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  readFileSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';
import { Worker } from 'node:worker_threads';

import { createAgentRuntime } from './core/agent-runtime.js';
import { AuditLog, exportAuditLog } from './core/audit-log.js';
import {
  CandidateDiffError,
  createCandidateDiffService,
} from './core/candidate-diff-service.js';
import {
  CandidateGenerationError,
  createModelCandidateProvider,
} from './core/candidate-diff-provider.js';
import {
  CandidateApplyError,
  createCandidateApplyService,
} from './core/candidate-apply-service.js';
import {
  ChangeProposalError,
  createChangeProposalService,
} from './core/change-proposal-service.js';
import {
  BackupError,
  createProjectBackup,
  restoreProjectBackup,
  verifyProjectBackup,
} from './core/backup-service.js';
import {
  SandboxValidationError,
  createSandboxValidationService,
} from './core/sandbox-validation-service.js';
import { verifyHandoffSignature } from './core/handoff-envelope.js';
import { replayAgentRun } from './core/agent-protocol.js';
import { detectClarification } from './core/clarification.js';
import { DocumentError, createDocumentService } from './core/document-service.js';
import { DockError, createDockingService } from './core/docking-service.js';
import { ProjectExecutionServicesRegistry } from './core/project-execution-services.js';
import { reconcileAgentToolState } from './core/agent-tool-service.js';
import {
  recoverProjectStartup,
  withStartupRecoveryLock,
} from './core/startup-recovery-service.js';
import { EditError, createEditService, operationsFromModelResponse } from './core/edit-service.js';
import { EvolutionError, createEvolutionService } from './core/evolution-service.js';
import { buildExecutionView } from './core/execution-view.js';
import { createHostIdentity } from './core/host-identity.js';
import { createRecoveryService } from './core/recovery-service.js';
import { runInTransaction } from './core/transaction.js';
import {
  ReviewAcceptanceError,
  createReviewAcceptanceService,
} from './core/review-acceptance-service.js';
import {
  existingManifest,
  isIndexable,
  removeMissingFiles,
  writeParseError,
  writeParsedFile,
  writeSkippedFile,
} from './core/indexer.js';
import { withIdempotency } from './core/idempotency.js';
import { createJobService } from './core/job-service.js';
import { createKnowledgeService } from './core/knowledge-service.js';
import { createFileDiscoveryService } from './core/file-discovery.js';
import { classifyQuestion } from './core/intent-router.js';
import { createPendingDisambiguationStore } from './core/pending-disambiguation.js';
import { canonicalPlanHash, createTaskPlan } from './core/task-planner.js';
import { executeTaskPlan, TaskExecutionError } from './core/task-executor.js';
import { buildContinuationPreview, continueTaskPlan } from './core/task-continuation.js';
import { getTaskDetail, listTasks } from './core/task-history.js';
import { polishTaskReport } from './core/task-report-model.js';
import { TaskStateError, persistPolishedReport } from './core/task-state.js';
import {
  loadProjectHistory,
  recordProjectOpen,
  removeRecentProject,
} from './core/project-history.js';
import { parseDocx } from './core/docx.js';
import { parseLegacyDoc } from './core/legacy-doc.js';
import { parseXlsx } from './core/xlsx.js';
import { parsePptx } from './core/pptx.js';
import { looksLikeZip, unsupportedOfficeBinary } from './core/binary.js';
import {
  LAN_ALLOWED_PREFIXES,
  extractLanToken,
  lanAddresses,
  loadOrCreateLanToken,
  tokenFingerprint,
  verifyLanToken,
} from './core/lan-access.js';
import { MemoryError, createMemoryService } from './core/memory-service.js';
import { createObservationRecorder } from './core/agent-tool-observation.js';
import { createEpisodeRecorder } from './core/experience-episode.js';
import { recoverPendingExperienceEpisodes } from './core/experience-episode-recovery.js';
import {
  getActiveExperienceLearningJobIds,
  resumePendingExperienceLearning,
  scheduleExperienceLearning,
} from './core/experience-learning-runner.js';
import { createExperienceService } from './core/experience-service.js';
import { createExperienceStore } from './core/experience-store.js';
import { runMultiAgent } from './core/multi-agent.js';
import { createDefaultRouter, RouterError } from './core/model-router.js';
import { OwnershipError, OwnershipService } from './core/ownership-service.js';
import { ProviderConfigError, createProviderConfigStore } from './core/provider-config.js';
import { createRoleRegistry } from './core/roles.js';
import { createMessageBus } from './core/message-bus.js';
import { createProjectStore } from './core/project-store.js';
import { createProjectWatcher } from './core/project-watcher.js';
import { search as searchKnowledge } from './core/retrieval.js';
import { resumeRun } from './core/resume-service.js';
import { listOllamaModels } from './core/provider.js';
import { createSessionService } from './core/session-service.js';
import { redactSecrets, redactStructuredSecrets } from './core/secrets.js';
import { TodoError, createTodoService } from './core/todo-service.js';
import { WorldModelError, createWorldModelService } from './core/world-model.js';
import {
  EnvironmentError,
  applyAndVerifyFix,
  environmentCapabilities,
  observePage,
  pickElement,
  rollbackFix,
} from './core/environment-service.js';
import {
  buildElementIntentPrompt,
  summarizePickedForMock,
} from './core/environment/intent-prompt.js';
import {
  FixProposalError,
  buildFixProposalPrompt,
  buildMockFixProposal,
  parseFixProposal,
} from './core/environment/fix-proposal.js';
import {
  SyncTransferError,
  completeSyncTransfer,
  putSyncChunk,
  resumeSyncTransfer,
  startSyncTransfer,
} from './core/sync-transfer.js';
import {
  SyncError,
  decryptSyncPackage,
  encryptSyncPackage,
  exportProjectSync,
  importProjectSync,
  isSyncDeviceRevoked,
  markSyncTombstone,
  revokeSyncDevice,
} from './core/sync-service.js';
import {
  ToolDeniedError,
  ToolError,
  createToolGateway,
  executionState,
} from './core/tool-gateway.js';
import { SCHEMA_VERSION } from './core/db.js';
import {
  exportProject,
  importProject,
  verifyHandoffContext,
  renderProjectMarkdown,
  verifyManifest,
} from './core/transfer-service.js';
import { getTrace, listRuns } from './core/trace.js';

const WEB_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), 'web');
const REACT_DIR = path.join(WEB_DIR, 'react');
const MAX_BODY = 5 * 1024 * 1024;
const DEFAULT_PORT = 4173;
function readAppVersion() {
  if (process.env.npm_package_version) return process.env.npm_package_version;
  try {
    const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
    return pkg.version || '0.1.0';
  } catch {
    return '0.1.0';
  }
}

const APP_VERSION = readAppVersion();

function createProviderServices({ secretBackend = null, migrateLegacy = false } = {}) {
  const providerConfig = createProviderConfigStore({ secretBackend, migrateLegacy });
  const modelRouter = createDefaultRouter({
    localOnly: false,
    profileStore: providerConfig,
    anthropicApiKey: process.env.ANTHROPIC_API_KEY || '',
    anthropicBaseUrl: process.env.ANTHROPIC_BASE_URL || '',
    anthropicAuthToken: process.env.STARTNIGHT_ANTHROPIC_AUTH_TOKEN
      || ((process.env.ANTHROPIC_BASE_URL || '').includes('deepseek')
        ? process.env.ANTHROPIC_AUTH_TOKEN || ''
        : ''),
    openaiApiKey: process.env.OPENAI_API_KEY || '',
    openaiBaseUrl: process.env.OPENAI_BASE_URL || '',
    deepseekApiKey: process.env.DEEPSEEK_API_KEY || '',
    deepseekBaseUrl: process.env.DEEPSEEK_BASE_URL || '',
  });
  return { providerConfig, modelRouter };
}

const roleRegistry = createRoleRegistry();
let projects = createProjectStore();
const pendingDisambiguations = createPendingDisambiguationStore();
let defaultProjectRoot = process.cwd();
let activeLan = null;
let serverProcessInstanceId = null;
const experienceRecoveryProjects = new Set();

function recoverProjectExperienceOnOpen(root, project) {
  if (experienceRecoveryProjects.has(project.projectId)) return null;
  const services = executionServicesRegistry.get(root, project);
  const result = recoverPendingExperienceEpisodes({
    project,
    episodeRecorder: services.episodeRecorder,
    rootWorkflowService: services.rootWorkflowService,
    schedule: (request) => {
      const learningProject = projects.acquire(root);
      try {
        return scheduleExperienceLearning({
          project: learningProject,
          releaseProject: () => projects.release(learningProject),
          provider: null,
          model: null,
          ...request,
        });
      } catch (error) {
        projects.release(learningProject);
        throw error;
      }
    },
  });
  if (result.status === 'completed') experienceRecoveryProjects.add(project.projectId);
  return result;
}

function experienceLearningSchedulerFactory({ root }) {
  return (learningRequest) => {
    if (learningRequest.resumePendingOnly) {
      const resumed = resumePendingExperienceLearning({
        acquireProject: () => projects.acquire(root),
        releaseProject: (pendingProject) => projects.release(pendingProject),
        provider: learningRequest.provider,
        model: learningRequest.model,
      });
      return { status: 'resumed', resumedCount: resumed.length };
    }
    const recoveryProject = projects.acquire(root);
    try {
      const recoveryServices = executionServicesRegistry.get(root, recoveryProject);
      recoverPendingExperienceEpisodes({
        project: recoveryProject,
        episodeRecorder: recoveryServices.episodeRecorder,
        rootWorkflowService: recoveryServices.rootWorkflowService,
        schedule: (request) => {
          const learningProject = projects.acquire(root);
          try {
            return scheduleExperienceLearning({
              project: learningProject,
              releaseProject: () => projects.release(learningProject),
              provider: learningRequest.provider,
              model: learningRequest.model,
              ...request,
            });
          } catch (error) {
            projects.release(learningProject);
            throw error;
          }
        },
      });
    } catch {
      // Episode recovery is best-effort and must not affect a completed workflow.
    } finally {
      projects.release(recoveryProject);
    }
    const learningProject = projects.acquire(root);
    let scheduled;
    try {
      scheduled = scheduleExperienceLearning({
        project: learningProject,
        releaseProject: () => projects.release(learningProject),
        ...learningRequest,
      });
    } catch (error) {
      projects.release(learningProject);
      throw error;
    }
    try {
      resumePendingExperienceLearning({
        acquireProject: () => projects.acquire(root),
        releaseProject: (pendingProject) => projects.release(pendingProject),
        provider: learningRequest.provider,
        model: learningRequest.model,
      });
    } catch {
      // Pending learning recovery must not affect the completed user workflow.
    }
    return scheduled;
  };
}

let executionServicesRegistry = new ProjectExecutionServicesRegistry({
  experienceLearningSchedulerFactory,
});

const PROVIDER_NAMES = new Set(['mock', 'ollama', 'anthropic', 'openai', 'deepseek']);

function providerNameFor(value) {
  const name = String(value || 'ollama');
  if (!PROVIDER_NAMES.has(name)) {
    throw new HttpError(400, `未知 Provider：${name}`);
  }
  return name;
}

function routeFor(body, context) {
  const profileId = body.profileId
    ? String(body.profileId)
    : (!body.provider ? context.modelRouter.listProfiles().defaultProfileId : null);
  const provider = body.provider
    ? providerNameFor(body.provider)
    : (profileId ? 'ollama' : 'ollama');
  return context.modelRouter.route({
    task: 'chat',
    provider,
    profileId,
    model: body.model,
    sensitivity: String(body.sensitivity || 'L1'),
    confirmed: body.confirmed === true,
  });
}

function resolveRole(value) {
  const role = String(value || 'query');
  try {
    roleRegistry.get(role);
  } catch (err) {
    throw new HttpError(400, err.message);
  }
  return role;
}

class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

function sendJson(res, status, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(body),
    'cache-control': 'no-store',
  });
  res.end(body);
}

function sendText(res, status, text, type = 'text/plain; charset=utf-8') {
  res.writeHead(status, {
    'content-type': type,
    'content-length': Buffer.byteLength(text),
    'cache-control': 'no-store',
  });
  res.end(text);
}

function readJson(req) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > MAX_BODY) {
        reject(new HttpError(413, '请求体超过 1MB。'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (!chunks.length) return resolve({});
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')));
      } catch {
        reject(new HttpError(400, '请求体不是合法 JSON。'));
      }
    });
    req.on('error', reject);
  });
}

function resolveRoot(input) {
  const root = path.resolve(input || defaultProjectRoot);
  if (!existsSync(root) || !statSync(root).isDirectory()) {
    throw new HttpError(400, `文件夹不存在：${root}`);
  }
  return root;
}

/**
 * Background indexing jobs live in memory; the worker owns the SQLite write
 * connection so the request thread never blocks on parsing a folder.
 */
const indexJobs = new Map();
const activeControllers = new Set();

function publicJob(job) {
  if (!job) return null;
  return {
    id: job.id,
    root: job.root,
    state: job.state,
    progress: job.progress,
    stats: job.stats,
    verification: job.verification ?? null,
    error: job.error,
    startedAt: job.startedAt,
    finishedAt: job.finishedAt,
  };
}

function parseJson(value) {
  if (value == null) return null;
  try {
    return JSON.parse(value);
  } catch {
    return null;
  }
}

function jobFromRow(row) {
  if (!row) return null;
  return {
    id: row.id,
    root: null,
    state: row.status,
    progress: parseJson(row.progress),
    stats: parseJson(row.result),
    verification: parseJson(row.verification),
    error: row.error,
    startedAt: row.started_at,
    finishedAt: row.finished_at,
    persisted: true,
  };
}

function latestIndexJob(db, projectId) {
  const row = db.prepare(`
    SELECT * FROM jobs
    WHERE project_id = ? AND kind = 'index'
    ORDER BY created_at DESC
    LIMIT 1
  `).get(projectId);
  return jobFromRow(row);
}

/**
 * A job row left in "running" after a restart has no worker behind it. Mark it
 * interrupted so the UI can offer a retry instead of showing a ghost progress.
 */
function reconcileStaleJobs(db, projectId, root) {
  if (indexJobs.get(root)?.state === 'running') return;
  try {
    createJobService({ db, projectId }).markStale({
      excludeIds: getActiveExperienceLearningJobIds(),
    });
  } catch {
    // Best-effort reconciliation.
  }
}

function closeJobDb(job) {
  if (job.projectRef) {
    projects.release(job.projectRef);
    job.projectRef = null;
  }
  job.db = null;
}

/**
 * VER-03: index jobs are verified by coverage and parse errors, not by the
 * worker reporting success. A job with too many unreadable files ends partial.
 */
function indexVerification(stats) {
  const total = Number(stats.files) || 0;
  const covered = Number(stats.indexed || 0)
    + Number(stats.skipped || 0)
    + Number(stats.errors || 0);
  const coverage = total ? covered / total : 1;
  const checks = [
    {
      name: 'coverage',
      passed: coverage >= 0.95,
      detail: `${covered}/${total} 个文件已处理（${Math.round(coverage * 100)}%）`,
    },
    {
      name: 'parse-errors',
      passed: Number(stats.errors) === 0,
      detail: `${Number(stats.errors) || 0} 个文件解析失败`,
    },
  ];
  const passed = checks.every((check) => check.passed);
  return {
    kind: 'index-coverage',
    passed,
    outcome: passed ? 'done' : 'partial',
    checks,
    evidence: {
      files: total,
      indexed: Number(stats.indexed) || 0,
      skipped: Number(stats.skipped) || 0,
      errors: Number(stats.errors) || 0,
      removed: Number(stats.removed) || 0,
      chunks: Number(stats.chunks) || 0,
      durationMs: Number(stats.durationMs) || 0,
    },
    verifiedAt: Date.now(),
  };
}

function startIndexJob(root, projectId = null) {
  const running = indexJobs.get(root);
  if (running?.state === 'running') return running;

  const job = {
    id: randomUUID(),
    root,
    state: 'running',
    progress: { index: 0, total: 0, file: null },
    stats: {
      files: 0,
      indexed: 0,
      skipped: 0,
      errors: 0,
      removed: 0,
      chunks: 0,
      durationMs: 0,
      errorDetails: [],
    },
    error: null,
    startedAt: Date.now(),
    finishedAt: null,
    projectId,
    dbId: null,
    db: null,
    projectRef: null,
    existingByRel: new Map(),
  };
  indexJobs.set(root, job);

  let manifest = [];
  if (projectId) {
    try {
      job.projectRef = projects.acquire(root);
      job.db = job.projectRef.db;
      const service = createJobService({ db: job.db, projectId });
      service.markStale({ excludeIds: getActiveExperienceLearningJobIds() });
      const created = service.create({
        kind: 'index',
        lane: 'index',
        payload: { root },
        status: 'running',
      });
      job.id = created.job.id;
      job.dbId = created.job.id;
      manifest = existingManifest(job.db, projectId);
      job.existingByRel = new Map(manifest.map((row) => [row.rel_path, row]));
    } catch {
      closeJobDb(job);
      job.dbId = null;
    }
  }

  const releaseSlot = () => {
    const release = job.releaseSlot;
    job.releaseSlot = null;
    release?.();
  };

  const failJob = (error) => {
    if (job.state !== 'running' || job.doneReceived) return;
    job.state = 'error';
    job.error = error;
    job.finishedAt = Date.now();
    try {
      if (job.db && job.dbId) {
        createJobService({ db: job.db, projectId: job.projectId })
          .fail(job.dbId, { error });
      }
    } catch {
      // Best-effort persistence.
    }
    releaseSlot();
    closeJobDb(job);
  };

  const startWorker = () => {
  const worker = new Worker(new URL('./core/index-worker.js', import.meta.url), {
    workerData: { root, manifest },
  });
  job.worker = worker;

  // DBW-02: every file write goes through the project write scheduler. Index
  // writes yield between files, so an interaction write submitted by an HTTP
  // handler jumps the queue instead of waiting for the whole batch.
  const scheduleIndexWrite = (fn) => {
    if (!job.projectRef?.writes) {
      try {
        fn();
      } catch {
        // A single file write failure must not abort the job.
      }
      return null;
    }
    return job.projectRef.writes.background(fn).catch(() => {});
  };

  worker.on('message', (message) => {
    if (message.type === 'progress') {
      job.progress = message.progress;
      job.stats.files = message.progress.total || job.stats.files;
      return;
    }

    if (message.type === 'skip') {
      job.stats.skipped += 1;
      return;
    }

    if (message.type === 'skipped') {
      scheduleIndexWrite(() => {
        job.stats.skipped += 1;
        if (!job.db || !projectId) return;
        try {
          writeSkippedFile({
            db: job.db,
            projectId,
            file: { ...message.file, collectionId: projectId, displayPath: message.file.relPath },
            error: message.error,
            existing: job.existingByRel.get(message.file.relPath),
          });
        } catch {
          // A single file write failure must not abort the job.
        }
      });
      return;
    }

    if (message.type === 'indexed') {
      scheduleIndexWrite(() => {
        try {
          if (job.db && projectId) {
            writeParsedFile({
              db: job.db,
              projectId,
              file: { ...message.file, collectionId: projectId, displayPath: message.file.relPath },
              hash: message.hash,
              chunks: message.chunks,
              codeRelations: message.codeRelations ?? null,
              warnings: Array.isArray(message.warnings) ? message.warnings : [],
              existing: job.existingByRel.get(message.file.relPath),
            });
          }
          job.stats.indexed += 1;
          job.stats.chunks += message.chunks.length;
          job.existingByRel.set(message.file.relPath, {
            rel_path: message.file.relPath,
            hash: message.hash,
            index_status: 'ready',
          });
        } catch (err) {
          job.stats.errors += 1;
          job.stats.errorDetails.push({ file: message.file.relPath, error: err.message });
          if (job.db && projectId) {
            try {
              writeParseError({
                db: job.db,
                projectId,
                file: { ...message.file, collectionId: projectId, displayPath: message.file.relPath },
                hash: message.hash,
                error: err.message,
                existing: job.existingByRel.get(message.file.relPath),
              });
            } catch {
              // Best-effort error marker.
            }
          }
        }
      });
      return;
    }

    if (message.type === 'parse-error') {
      scheduleIndexWrite(() => {
        job.stats.errors += 1;
        job.stats.errorDetails.push({ file: message.file.relPath, error: message.error });
        if (!job.db || !projectId) return;
        try {
          writeParseError({
            db: job.db,
            projectId,
            file: { ...message.file, collectionId: projectId, displayPath: message.file.relPath },
            hash: message.hash,
            error: message.error,
            existing: job.existingByRel.get(message.file.relPath),
          });
        } catch {
          // Best-effort error marker.
        }
      });
      return;
    }

    if (message.type === 'done') {
      job.doneReceived = true;
      scheduleIndexWrite(() => {
        job.stats = { ...message.stats };
        job.stats.removed = 0;
        if (job.db && projectId) {
          try {
            job.stats.removed = removeMissingFiles({
              db: job.db,
              projectId,
              seen: new Set(message.seen),
            });
          } catch {
            // Removal is best-effort; next index retries.
          }
        }
        job.progress = {
          index: job.stats.files,
          total: job.stats.files,
          file: null,
        };
        job.state = 'done';
        job.finishedAt = Date.now();
        try {
          if (job.db && job.dbId) {
            const verification = indexVerification(job.stats);
            job.verification = verification;
            createJobService({ db: job.db, projectId: job.projectId })
              .complete(job.dbId, { result: job.stats, verification });
          }
        } catch {
          // Best-effort persistence.
        }
        releaseSlot();
        closeJobDb(job);
      });
      return;
    }

    if (message.type === 'error') {
      failJob(message.error);
    }
  });

  worker.on('error', (err) => failJob(err.message));

  worker.on('exit', (code) => {
    if (job.doneReceived) return;
    failJob(`索引进程退出（code ${code}）`);
  });
  };

  // CONC-02: index lane has one slot and is not admitted while an interaction
  // is active. The worker (parsing) starts only after the slot is granted.
  if (job.projectRef?.lanes) {
    job.lanesAcquired = job.projectRef.lanes.acquire('index')
      .then((release) => {
        job.releaseSlot = release;
        if (job.state !== 'running') {
          releaseSlot();
          return;
        }
        startWorker();
      })
      .catch((err) => failJob(err.message));
  } else {
    startWorker();
  }

  return job;
}

function countsFor(db, projectId) {
  const rows = db.prepare(`
    SELECT
      f.rel_path,
      f.display_path,
      f.collection_id,
      col.name AS collection_name,
      f.ext,
      f.size,
      f.mtime,
      f.index_status,
      f.index_error,
      f.index_warnings,
      (SELECT COUNT(*) FROM chunks c WHERE c.file_id = f.id) AS chunk_count
    FROM files f
    LEFT JOIN kb_collections col ON col.id = f.collection_id
    WHERE f.project_id = ?
    ORDER BY f.rel_path
  `).all(projectId);
  const withWarnings = rows.map((file) => {
    let indexWarnings = [];
    try {
      const parsed = file.index_warnings ? JSON.parse(file.index_warnings) : [];
      indexWarnings = Array.isArray(parsed) ? parsed : [];
    } catch {
      indexWarnings = [];
    }
    return {
      ...file,
      indexWarnings,
      partial: indexWarnings.length > 0,
    };
  });
  const projectFiles = withWarnings.filter((file) => (
    !file.collection_id || file.collection_id === projectId
  ));
  const personalFiles = withWarnings.filter((file) => (
    file.collection_id && file.collection_id !== projectId
  ));
  const chunkCount = (files) => files.reduce((sum, file) => sum + Number(file.chunk_count || 0), 0);
  return {
    files: projectFiles,
    personalFiles,
    chunks: chunkCount(projectFiles),
    personalChunks: chunkCount(personalFiles),
  };
}

function ensureWatcher(context, root, projectId) {
  if (!context?.watch || !projectId) return;
  if (context.watchers.has(root)) return;
  const watcher = createProjectWatcher({
    root,
    debounceMs: context.watchDebounceMs,
    onChange: () => {
      if (indexJobs.get(root)?.state === 'running') return;
      startIndexJob(root, projectId);
    },
  });
  if (watcher) context.watchers.set(root, watcher);
}

function summary(db, projectId, root, dbPath = null) {
  reconcileStaleJobs(db, projectId, root);
  const { files, personalFiles, chunks, personalChunks } = countsFor(db, projectId);
  return {
    root,
    name: path.basename(root),
    dbPath,
    rules: existsSync(path.join(root, '.startnight', 'rules.md')),
    counts: {
      files: files.length,
      ready: files.filter((file) => file.index_status === 'ready').length,
      chunks,
      personalFiles: personalFiles.length,
      personalChunks,
    },
    indexJob: publicJob(indexJobs.get(root)),
    latestJob: latestIndexJob(db, projectId),
    files,
    personalFiles,
    runs: listRuns(db, projectId, 10),
  };
}

/**
 * If the project has no chunks yet, start indexing and tell the caller to
 * wait. If the last job already finished with nothing usable, let the query
 * proceed — it will honestly return "not found" instead of looping.
 */
function ensureIndexed({ db, projectId, root }) {
  const row = db.prepare(`
    SELECT COUNT(*) AS count
    FROM chunks c
    JOIN files f ON f.id = c.file_id
    WHERE f.project_id = ? AND (f.collection_id IS NULL OR f.collection_id = ?)
  `).get(projectId, projectId);
  if (row.count > 0) return null;

  const existing = indexJobs.get(root);
  if (existing?.state === 'running') return existing;
  if (existing?.state === 'done') return null;
  return startIndexJob(root, projectId);
}

function hashBuffer(buffer) {
  return createHash('sha256').update(buffer).digest('hex');
}

function normalizeWhitespace(value) {
  return String(value ?? '').replace(/\s+/g, ' ').trim();
}

/**
 * A selection is only usable while the file it came from is unchanged. The
 * client sends the hash/mtime captured when the selection was made; if the
 * file moved on, the ask is rejected instead of silently quoting stale text.
 */
async function quoteHaystack(document, file) {
  const ext = path.extname(String(file || '')).toLowerCase();
  if (ext === '.doc') {
    try {
      return (await parseLegacyDoc(document.buffer)).text;
    } catch {
      return '';
    }
  }
  if (ext === '.docx') {
    try {
      const parsed = parseDocx(document.buffer);
      return parsed.blocks.map((block) => {
        if (Array.isArray(block.table?.rows)) {
          return block.table.rows.map((row) => (
            (row.cells || []).map((cell) => cell.text ?? '').join(' ')
          )).join('\n');
        }
        return block.text || '';
      }).join('\n');
    } catch {
      return '';
    }
  }
  if (ext === '.xlsx') {
    try {
      const parsed = parseXlsx(document.buffer);
      return parsed.worksheets.map((sheet) => (
        (sheet.rows || []).map((row) => (
          (row.cells || []).map((cell) => cell.value ?? '').join('\t')
        )).join('\n')
      )).join('\n');
    } catch {
      return '';
    }
  }
  if (ext === '.pptx') {
    try {
      const parsed = parsePptx(document.buffer);
      return parsed.slides.map((slide) => {
        const shapeText = (slide.shapes || []).flatMap((shape) => {
          if (Array.isArray(shape.table?.rows)) {
            return shape.table.rows.map((row) => (
              (row.cells || []).map((cell) => cell.text ?? '').join(' ')
            ));
          }
          return shape.text ? [shape.text] : [];
        });
        return [
          slide.title,
          ...shapeText,
          ...(slide.notes || []).map((note) => note.text),
        ].filter(Boolean).join('\n');
      }).join('\n');
    } catch {
      return '';
    }
  }
  if (document.pages) return document.pages.map((page) => page.text).join('\n');
  return document.buffer ? document.buffer.toString('utf8') : '';
}

async function assertQuoteFresh(gateway, quote) {
  if (!quote || typeof quote !== 'object' || !quote.file) return null;
  let document;
  try {
    document = await gateway.readFile(quote.file);
  } catch {
    throw new HttpError(409, '选中内容所在文件已不可读取，请重新选择。');
  }

  if (quote.hash && document.buffer && hashBuffer(document.buffer) !== quote.hash) {
    throw new HttpError(409, '选中内容所在文件已变化，请重新选择。');
  }
  if (
    !document.buffer
    && quote.mtime != null
    && (document.mtime !== quote.mtime || document.size !== quote.size)
  ) {
    throw new HttpError(409, '选中内容所在文件已变化，请重新选择。');
  }

  if (quote.text) {
    const haystack = await quoteHaystack(document, quote.file);
    if (!normalizeWhitespace(haystack).includes(normalizeWhitespace(quote.text))) {
      throw new HttpError(409, '选中的原文已不存在或已变化，请重新选择。');
    }
  }
  return document;
}

function readRules(root) {
  const rulesPath = path.join(root, '.startnight', 'rules.md');
  if (!existsSync(rulesPath)) return '';
  try {
    return readFileSync(rulesPath, 'utf8').slice(0, 4000);
  } catch {
    return '';
  }
}

function toolErrorToHttp(err) {
  if (err instanceof ToolDeniedError) return new HttpError(400, err.message);
  if (err instanceof ToolError) {
    if (err.code === 'FILE_TOO_LARGE') return new HttpError(413, err.message);
    if (err.code === 'NOT_A_FILE' || err.code === 'BAD_PATH' || err.code === 'ABSOLUTE_PATH') {
      return new HttpError(400, err.message);
    }
    return new HttpError(422, err.message);
  }
  if (err?.code === 'ENOENT') return new HttpError(404, '文件不存在。');
  if (err?.code === 'EACCES' || err?.code === 'EPERM') {
    return new HttpError(403, '没有读取权限。');
  }
  return err;
}

async function handleStatus(url, res, context) {
  const root = resolveRoot(url.searchParams.get('root'));
  const project = projects.acquire(root);
  try {
    try {
      recoverProjectExperienceOnOpen(root, project);
    } catch (error) {
      console.warn('Project Episode recovery deferred:', error?.message ?? String(error));
    }
    ensureWatcher(context, root, project.projectId);
    const bus = createMessageBus({
      db: project.db,
      projectId: project.projectId,
    });
    bus.relayPending();
    return sendJson(res, 200, summary(project.db, project.projectId, root, project.dbPath));
  } finally {
    projects.release(project);
  }
}

async function handleIndex(url, req, res, context) {
  const body = await readJson(req);
  const root = resolveRoot(body.root ?? url.searchParams.get('root'));
  const project = projects.acquire(root);
  const projectId = project.projectId;
  try {
    // C2.4: opening a project first reconciles unfinished Apply/Save intents.
    runRecovery(root, project);
  } finally {
    projects.release(project);
  }
  ensureWatcher(context, root, projectId);
  const job = startIndexJob(root, projectId);
  return sendJson(res, 202, { job: publicJob(job) });
}

function handleIndexStatus(url, res, context) {
  const root = resolveRoot(url.searchParams.get('root'));
  const project = projects.acquire(root);
  try {
    ensureWatcher(context, root, project.projectId);
    reconcileStaleJobs(project.db, project.projectId, root);
    const job = indexJobs.get(root);
    if (job) {
      return sendJson(res, 200, { root, job: publicJob(job) });
    }
    const latest = latestIndexJob(project.db, project.projectId);
    return sendJson(res, 200, { root, job: latest ?? { state: 'idle' } });
  } finally {
    projects.release(project);
  }
}

async function handleIndexCancel(url, req, res) {
  const body = await readJson(req);
  const root = resolveRoot(body.root ?? url.searchParams.get('root'));
  const job = indexJobs.get(root);
  if (!job || job.state !== 'running') {
    return sendJson(res, 200, { job: job ? publicJob(job) : { state: 'idle' } });
  }
  job.state = 'cancelled';
  job.finishedAt = Date.now();
  job.error = null;
  try {
    if (job.db && job.dbId) {
      createJobService({ db: job.db, projectId: job.projectId })
        .cancel(job.dbId);
    }
  } catch {
    // Best-effort persistence.
  }
  try {
    await job.worker?.terminate();
  } catch {
    // Worker may have already exited between the state check and terminate().
  }
  job.worker = null;
  const release = job.releaseSlot;
  job.releaseSlot = null;
  release?.();
  closeJobDb(job);
  return sendJson(res, 200, { job: publicJob(job) });
}

function resolveClarification({ root, body, question }) {
  let assumption = body.assumption ? String(body.assumption) : null;
  let fatigue = 0;
  if (!body.clarifyAnswer) {
    const project = projects.acquire(root);
    try {
      fatigue = project.db.prepare(`
        SELECT COUNT(*) AS count FROM clarifications
        WHERE project_id = ? AND kind = 'ambiguous' AND status = 'answered'
          AND was_default = 1
      `).get(project.projectId).count;
    } finally {
      projects.release(project);
    }
  }
  const card = detectClarification({
    question,
    rules: readRules(root),
    filePath: body.file ? String(body.file) : null,
    quote: body.quote ?? null,
    confirmedHighRisk: body.confirmedHighRisk === true,
    clarifyAnswer: body.clarifyAnswer ? String(body.clarifyAnswer) : null,
    askedCount: Number(body.clarifyCount) || 0,
    fatigue,
  });
  if (card?.autoDefault) {
    return { card: null, assumption: assumption ?? card.assumption };
  }
  if (card) {
    const project = projects.acquire(root);
    try {
      // CLAR-03: while waiting for an answer, do the reversible part now —
      // retrieve the candidate evidence and show what is already available.
      if (card.kind === 'ambiguous') {
        try {
          const preview = searchKnowledge(project.db, {
            query: question,
            projectId: project.projectId,
            limit: 3,
            collectionIds: Array.isArray(body.collections) ? body.collections : null,
          });
          card.preview = {
            status: 'ready',
            evidenceCount: preview.length,
            files: [...new Set(preview.map((item) => item.file))].slice(0, 5),
          };
        } catch {
          card.preview = { status: 'unavailable', evidenceCount: 0, files: [] };
        }
      }
      project.db.prepare(`
        INSERT OR REPLACE INTO clarifications
          (id, project_id, question, card, kind, status, created_at)
        VALUES (?, ?, ?, ?, ?, 'pending', ?)
      `).run(
        card.id,
        project.projectId,
        question,
        JSON.stringify(card),
        card.kind,
        Date.now(),
      );
    } finally {
      projects.release(project);
    }
    return { card, assumption };
  }
  if (body.clarifyAnswer) {
    const project = projects.acquire(root);
    try {
      project.db.prepare(`
        UPDATE clarifications
        SET status = 'answered', answered_choice = ?, was_default = ?, answered_at = ?
        WHERE project_id = ? AND question = ? AND status = 'pending'
      `).run(
        String(body.clarifyAnswer),
        body.clarifyDefault === true ? 1 : 0,
        Date.now(),
        project.projectId,
        question,
      );
    } finally {
      projects.release(project);
    }
  }
  return { card: null, assumption };
}

function defaultAskLimit(question) {
  const text = String(question);
  if (/(?:分析|链路|架构|协作|执行流程|调用关系|调用链|调用位置|调用点|被调用|函数定义|传入参数|返回值|已实现|未实现|变更影响|影响分析|会影响|会影响哪些|依赖关系)/.test(text)) {
    return 20;
  }
  // A question that names a concrete symbol or route gets a little more room
  // for its definition and call-site evidence.
  if (/(?:`[^`]+`|\/[A-Za-z][\w./:-]*|\b[a-z]+[A-Z][A-Za-z0-9]*\b|\b[A-Z][a-z0-9]+[A-Z][A-Za-z0-9]*\b)/.test(text)) {
    return 12;
  }
  return 8;
}


async function handleChatStream(req, res, context) {
  const body = await readJson(req);
  const question = String(body.question ?? '').trim();
  if (!question) throw new HttpError(400, '问题不能为空。');
  let route;
  try { route = routeFor(body, context); }
  catch (err) {
    if (err instanceof RouterError) throw new HttpError(400, err.message);
    throw err;
  }
  const { client: provider, model } = context.modelRouter.create(route);
  const history = Array.isArray(body.history) ? body.history.slice(-10).map((turn) => ({
    role: turn?.role === 'user' ? 'user' : 'assistant',
    content: String(turn?.content ?? '').slice(0, 4000),
  })) : [];
  const historyText = history.map((turn) => `${turn.role === 'user' ? '用户' : '助手'}：${turn.content}`).join('\\n\\n');
  const prompt = {
    system: [
      '你是 StarNight 的通用 AI 助手。',
      '当前是普通对话模式：直接理解并回答用户，不要执行项目资料检索，不要声称读取了本地文件或项目。',
      '只有用户明确切换到项目/文件检索模式时，才使用项目资料检索能力。',
      '使用用户当前语言回答；表达自然、清楚、简洁。',
    ].join('\\n'),
    user: `${historyText ? `以下是最近对话：\\n${historyText}\\n\\n` : ''}用户：${question}`,
  };
  res.writeHead(200, {
    'content-type': 'text/event-stream; charset=utf-8',
    'cache-control': 'no-cache, no-transform',
    connection: 'keep-alive',
    'x-accel-buffering': 'no',
  });
  const controller = new AbortController();
  activeControllers.add(controller);
  let closed = false;
  res.on('close', () => {
    if (!res.writableEnded) { closed = true; controller.abort(); }
  });
  const send = (event, data) => {
    if (!closed && !res.writableEnded) res.write(`event: ${event}\\ndata: ${JSON.stringify(data)}\\n\\n`);
  };
  let answer = '';
  let usage = null;
  try {
    if (route.provider === 'mock') {
      answer = '当前选择的是离线 Mock 模型，它不支持自然语言对话。请切换到已配置的模型后重试。';
      send('token', { delta: answer });
    } else {
      for await (const part of provider.generateStream({ prompt, model, signal: controller.signal })) {
        if (part.delta) { answer += part.delta; send('token', { delta: part.delta }); }
        if (part.usage) usage = part.usage;
      }
    }
    if (!closed) send('done', { runId: null, chat: true, answer, citations: [], evidence: [], model, usage });
  } catch (err) {
    if (!closed && err?.name !== 'AbortError') send('error', { error: err.message || '聊天生成失败' });
  } finally {
    activeControllers.delete(controller);
    if (!res.writableEnded) res.end();
  }
}

async function handleAsk(url, req, res, context) {
  const body = await readJson(req);
  const root = resolveRoot(body.root ?? url.searchParams.get('root'));
  const question = String(body.question ?? '').trim();
  if (!question) throw new HttpError(400, '问题不能为空。');
  const sessionId = body.sessionId ? String(body.sessionId).slice(0, 200) : null;

  const clarified = resolveClarification({ root, body, question });
  if (clarified.card) {
    return sendJson(res, 200, { clarify: clarified.card, runId: null });
  }
  const assumption = clarified.assumption;

  let route;
  try {
    route = routeFor(body, context);
  } catch (err) {
    if (err instanceof RouterError) throw new HttpError(400, err.message);
    throw err;
  }
  const { client: provider, model } = context.modelRouter.create(route);

  const project = projects.acquire(root);
  try {
    const intent = classifyQuestion(question, { fileName: body.file ? String(body.file) : null });
    const pendingReply = sessionId
      ? pendingDisambiguations.match(project.projectId, sessionId, question)
      : null;
    const discoveryOnly = ['runtime-metadata', 'file-enumeration', 'file-metadata', 'file-content', 'file-open', 'file-search', 'session-recall']
      .includes(intent.kind)
      || Boolean(pendingReply && pendingReply.kind !== 'other');
    if (!discoveryOnly) {
      const indexing = ensureIndexed({
        db: project.db,
        projectId: project.projectId,
        root,
      });
      if (indexing && indexing.state === 'running') {
        return sendJson(res, 202, {
          pending: true,
          message: '项目正在建立索引，完成后会自动重试。',
          job: publicJob(indexing),
        });
      }
    }

    const gateway = createToolGateway({
      db: project.db,
      projectId: project.projectId,
      root,
    });
    const knowledge = createKnowledgeService({
      db: project.db,
      projectId: project.projectId,
      root,
      gateway,
    });
    const fileDiscovery = createFileDiscoveryService({
      db: project.db,
      projectId: project.projectId,
      root,
    });
    if (body.quote) await assertQuoteFresh(gateway, body.quote);
    const filePath = body.file ? String(body.file) : null;
    const history = Array.isArray(body.history)
      ? body.history.slice(-6).map((turn) => ({
        role: turn?.role === 'user' ? 'user' : 'assistant',
        content: String(turn?.content ?? '').slice(0, 2000),
      }))
      : [];

    const memoryService = createMemoryService({
      db: project.db,
      projectId: project.projectId,
    });
    const experienceStore = createExperienceStore({
      db: project.db,
      projectId: project.projectId,
    });
    const experienceService = createExperienceService({
      db: project.db,
      projectId: project.projectId,
      store: experienceStore,
    });
    const messageBus = createMessageBus({
      db: project.db,
      projectId: project.projectId,
    });
    messageBus.relayPending();
    const rootWorkflowService = executionServicesRegistry.get(root, project).rootWorkflowService;
    const agent = createAgentRuntime({
      db: project.db,
      projectId: project.projectId,
      knowledge,
      fileDiscovery,
      pendingStore: pendingDisambiguations,
      memoryService,
      experienceService,
      rootWorkflowService,
      experienceLearningScheduler: (learningRequest) => (
        experienceLearningSchedulerFactory({ root })(learningRequest)
      ),
      episodeRecorder: createEpisodeRecorder({
        db: project.db,
        projectId: project.projectId,
      }),
      observationRecorder: createObservationRecorder({
        db: project.db,
        projectId: project.projectId,
        root,
      }),
      messageBus,
    });

    const result = await project.lanes.run('interaction', () => agent.run({
      question,
      provider,
      model,
      limit: Number.isFinite(Number(body.limit)) ? Number(body.limit) : defaultAskLimit(question),
      filePath,
      collections: Array.isArray(body.collections) ? body.collections : null,
      assumption,
      systemRules: readRules(root),
      history,
      role: resolveRole(body.role),
      sessionId,
      scopeLabel: filePath ? `文件 ${filePath}` : `项目 ${path.basename(root)}`,
    }));
    return sendJson(res, 200, {
      ...result,
      model,
    });
  } finally {
    projects.release(project);
  }
}

async function handleAskStream(url, req, res, context) {
  const body = await readJson(req);
  const root = resolveRoot(body.root ?? url.searchParams.get('root'));
  const question = String(body.question ?? '').trim();
  if (!question) throw new HttpError(400, '问题不能为空。');
  const sessionId = body.sessionId ? String(body.sessionId).slice(0, 200) : null;

  const clarified = resolveClarification({ root, body, question });
  if (clarified.card) {
    return sendJson(res, 200, { clarify: clarified.card, runId: null });
  }
  const assumption = clarified.assumption;

  let route;
  try {
    route = routeFor(body, context);
  } catch (err) {
    if (err instanceof RouterError) throw new HttpError(400, err.message);
    throw err;
  }
  const { client: provider, model } = context.modelRouter.create(route);

  const project = projects.acquire(root);
  try {
    const intent = classifyQuestion(question, { fileName: body.file ? String(body.file) : null });
    const pendingReply = sessionId
      ? pendingDisambiguations.match(project.projectId, sessionId, question)
      : null;
    const discoveryOnly = ['runtime-metadata', 'file-enumeration', 'file-metadata', 'file-content', 'file-open', 'file-search', 'session-recall']
      .includes(intent.kind)
      || Boolean(pendingReply && pendingReply.kind !== 'other');
    if (!discoveryOnly) {
      const indexing = ensureIndexed({
        db: project.db,
        projectId: project.projectId,
        root,
      });
      if (indexing && indexing.state === 'running') {
        return sendJson(res, 202, {
          pending: true,
          message: '项目正在建立索引，完成后会自动重试。',
          job: publicJob(indexing),
        });
      }
    }

    const gateway = createToolGateway({
      db: project.db,
      projectId: project.projectId,
      root,
    });
    const knowledge = createKnowledgeService({
      db: project.db,
      projectId: project.projectId,
      root,
      gateway,
    });
    const fileDiscovery = createFileDiscoveryService({
      db: project.db,
      projectId: project.projectId,
      root,
    });
    if (body.quote) await assertQuoteFresh(gateway, body.quote);
    const memoryService = createMemoryService({
      db: project.db,
      projectId: project.projectId,
    });
    const experienceStore = createExperienceStore({
      db: project.db,
      projectId: project.projectId,
    });
    const experienceService = createExperienceService({
      db: project.db,
      projectId: project.projectId,
      store: experienceStore,
    });
    const messageBus = createMessageBus({
      db: project.db,
      projectId: project.projectId,
    });
    messageBus.relayPending();
    const rootWorkflowService = executionServicesRegistry.get(root, project).rootWorkflowService;
    const agent = createAgentRuntime({
      db: project.db,
      projectId: project.projectId,
      knowledge,
      fileDiscovery,
      pendingStore: pendingDisambiguations,
      memoryService,
      experienceService,
      rootWorkflowService,
      experienceLearningScheduler: (learningRequest) => (
        experienceLearningSchedulerFactory({ root })(learningRequest)
      ),
      episodeRecorder: createEpisodeRecorder({
        db: project.db,
        projectId: project.projectId,
      }),
      observationRecorder: createObservationRecorder({
        db: project.db,
        projectId: project.projectId,
        root,
      }),
      messageBus,
    });
    const filePath = body.file ? String(body.file) : null;
    const history = Array.isArray(body.history)
      ? body.history.slice(-6).map((turn) => ({
        role: turn?.role === 'user' ? 'user' : 'assistant',
        content: String(turn?.content ?? '').slice(0, 2000),
      }))
      : [];

    res.writeHead(200, {
      'content-type': 'text/event-stream; charset=utf-8',
      'cache-control': 'no-cache, no-transform',
      connection: 'keep-alive',
      'x-accel-buffering': 'no',
    });

    const controller = new AbortController();
    activeControllers.add(controller);
    let closed = false;
    res.on('close', () => {
      if (!res.writableEnded) {
        closed = true;
        controller.abort();
      }
    });
    const send = (event, data) => {
      if (closed || res.writableEnded) return;
      res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
    };

    const releaseInteraction = await project.lanes.acquire('interaction');
    try {
      const result = await agent.run({
        question,
        provider,
        model,
        limit: Number.isFinite(Number(body.limit)) ? Number(body.limit) : defaultAskLimit(question),
        filePath,
        collections: Array.isArray(body.collections) ? body.collections : null,
        assumption,
        systemRules: readRules(root),
        history,
        role: resolveRole(body.role),
        sessionId,
        scopeLabel: filePath ? `文件 ${filePath}` : `项目 ${path.basename(root)}`,
        stream: true,
        signal: controller.signal,
        onToken: (delta) => send('token', { delta }),
      });
      send('done', { ...result, model });
    } catch (err) {
      if (!closed) send('error', { error: err.message });
    } finally {
      activeControllers.delete(controller);
      releaseInteraction();
      if (!res.writableEnded) res.end();
    }
  } finally {
    projects.release(project);
  }
}

async function handleSearch(url, res) {
  const root = resolveRoot(url.searchParams.get('root'));
  const query = String(url.searchParams.get('q') ?? '').trim();
  if (query.length < 2) throw new HttpError(400, '搜索词至少需要 2 个字符。');
  const limit = Math.min(Math.max(Number(url.searchParams.get('limit')) || 10, 1), 30);

  const project = projects.acquire(root);
  try {
    const knowledge = createKnowledgeService({
      db: project.db,
      projectId: project.projectId,
      root,
    });
    const results = (await knowledge.searchAsync({ query, limit })).map((item) => ({
      chunkId: item.chunkId,
      file: item.file,
      locator: item.locator,
      quote: item.quote,
      rank: item.rank,
      injection: item.injection,
      provenance: item.provenance,
    }));
    return sendJson(res, 200, { root, query, results });
  } finally {
    projects.release(project);
  }
}

function handleExport(url, res) {
  const root = resolveRoot(url.searchParams.get('root'));
  const project = projects.acquire(root);
  try {
    const data = exportProject({
      db: project.db,
      projectId: project.projectId,
      root,
      includeRuns: url.searchParams.get('includeRuns') !== '0',
      includeSensitive: url.searchParams.get('includeSensitive') === '1',
    });
    const body = JSON.stringify(data, null, 2);
    const safeName = path.basename(root).replace(/[^a-zA-Z0-9._-]+/g, '-') || 'project';
    res.writeHead(200, {
      'content-type': 'application/json; charset=utf-8',
      'content-length': Buffer.byteLength(body),
      'content-disposition': `attachment; filename="startnight-${safeName}.json"`,
      'cache-control': 'no-store',
    });
    res.end(body);
  } finally {
    projects.release(project);
  }
}

function rethrowBackupError(err) {
  if (!(err instanceof BackupError)) throw err;
  const status = ['OUTPUT_EXISTS', 'TARGET_EXISTS'].includes(err.code) ? 409 : 400;
  throw new HttpError(status, err.message);
}

async function handleBackupCreate(url, req, res) {
  const body = await readJson(req);
  const root = resolveRoot(body.root ?? url.searchParams.get('root'));
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const outputDir = path.resolve(
    body.outputDir
      || path.join(os.homedir(), 'StartNight Backups', `${path.basename(root)}-${stamp}`),
  );
  const project = projects.acquire(root);
  try {
    const result = createProjectBackup({
      db: project.db,
      projectId: project.projectId,
      root,
      outputDir,
    });
    return sendJson(res, 201, result);
  } catch (err) {
    return rethrowBackupError(err);
  } finally {
    projects.release(project);
  }
}

function handleBackupVerify(url, res) {
  const backupDir = url.searchParams.get('dir') || url.searchParams.get('backupDir');
  if (!backupDir) throw new HttpError(400, '缺少备份目录。');
  try {
    return sendJson(res, 200, verifyProjectBackup({ backupDir: path.resolve(backupDir) }));
  } catch (err) {
    return rethrowBackupError(err);
  }
}

async function handleBackupRestore(url, req, res) {
  const body = await readJson(req);
  if (!body.backupDir) throw new HttpError(400, '缺少 backupDir。');
  if (!body.targetRoot) throw new HttpError(400, '缺少 targetRoot。');
  const targetRoot = path.resolve(body.targetRoot);
  const targetKey = path.resolve(targetRoot).toLowerCase();
  const active = projects.roots().some((root) => path.resolve(root).toLowerCase() === targetKey);
  if (active) {
    throw new HttpError(409, '目标项目正在使用中；请先关闭该项目或恢复到新目录。');
  }
  try {
    const result = restoreProjectBackup({
      backupDir: path.resolve(body.backupDir),
      targetRoot,
      force: body.force === true,
    });
    return sendJson(res, 200, result);
  } catch (err) {
    return rethrowBackupError(err);
  }
}

async function handleImport(url, req, res) {
  const body = await readJson(req);
  const root = resolveRoot(body.root ?? url.searchParams.get('root'));
  let packageData = body.package ?? body.data;
  if (packageData?.kind === 'startnight.sync.encrypted') {
    try {
      packageData = decryptSyncPackage(packageData, body.passphrase);
    } catch (err) {
      if (err instanceof SyncError) throw new HttpError(400, err.message);
      throw err;
    }
  }
  if (!packageData || typeof packageData !== 'object') {
    throw new HttpError(400, '缺少导入包。');
  }

  const project = projects.acquire(root);
  try {
    let ownershipResult = null;
    if (packageData.handoff) {
      const deviceId = String(body.deviceId || '');
      if (!deviceId) throw new HttpError(400, '交接包导入需要 deviceId。');
      if (
        packageData.envelope
        && !verifyHandoffSignature(packageData.envelope, packageData.handoff.ticketToken)
      ) {
        throw new HttpError(400, '交接包签名校验失败，内容可能被修改。');
      }
      try {
        ownershipResult = ownershipFor(project).acceptHandoff({
          handoff: packageData.handoff,
          deviceId,
        });
      } catch (err) {
        throw ownershipErrorToHttp(err);
      }
    }

    let result;
    try {
      result = importProject({
        db: project.db,
        projectId: project.projectId,
        root,
        packageData,
      });
    } catch (err) {
      throw new HttpError(400, err.message);
    }
    return sendJson(res, 200, {
      ok: true,
      root,
      ...result,
      handoff: ownershipResult,
      context: packageData.context
        ? verifyHandoffContext({ root, context: packageData.context })
        : null,
    });
  } finally {
    projects.release(project);
  }
}

function handleMemoryList(url, res) {
  const root = resolveRoot(url.searchParams.get('root'));
  const project = projects.acquire(root);
  try {
    const service = createMemoryService({
      db: project.db,
      projectId: project.projectId,
    });
    return sendJson(res, 200, {
      root,
      memories: service.list({
        status: url.searchParams.get('status') || 'all',
        limit: 200,
      }).map((memory) => ({
        ...memory,
        sources: service.sources(memory.id),
      })),
    });
  } finally {
    projects.release(project);
  }
}

function handleRulesRead(url, res) {
  const root = resolveRoot(url.searchParams.get('root'));
  const rulesPath = path.join(root, '.startnight', 'rules.md');
  const exists = existsSync(rulesPath);
  return sendJson(res, 200, {
    root,
    path: '.startnight/rules.md',
    exists,
    content: exists ? readFileSync(rulesPath, 'utf8') : '',
  });
}

async function handleRulesWrite(url, req, res) {
  const body = await readJson(req);
  const root = resolveRoot(body.root ?? url.searchParams.get('root'));
  const content = String(body.content ?? '');
  if (Buffer.byteLength(content) > 20 * 1024) {
    throw new HttpError(413, '项目规则超过 20KB。');
  }
  const stateDir = path.join(root, '.startnight');
  mkdirSync(stateDir, { recursive: true });
  const rulesPath = path.join(stateDir, 'rules.md');
  writeFileSync(rulesPath, content, 'utf8');
  return sendJson(res, 200, {
    ok: true,
    path: '.startnight/rules.md',
    bytes: Buffer.byteLength(content),
  });
}

async function handleMemoryWrite(url, req, res) {
  const body = await readJson(req);
  const root = resolveRoot(body.root ?? url.searchParams.get('root'));
  const project = projects.acquire(root);
  try {
    const service = createMemoryService({
      db: project.db,
      projectId: project.projectId,
    });
    const action = body.action || 'remember';
    const payload = await project.writes.interactive(() => withIdempotency({
      db: project.db,
      projectId: project.projectId,
      requestId: body.requestId ? String(body.requestId) : null,
      operation: `memory:${action}`,
    }, () => {
      if (action === 'remember' || action === 'propose') {
        const proposed = service.propose({
          content: body.content,
          type: body.type,
          scope: body.scope,
          memKey: body.memKey,
          sourceType: body.sourceType || 'user_explicit',
          sourceChunkId: body.sourceChunkId,
          sourceChunkIds: Array.isArray(body.sourceChunkIds) ? body.sourceChunkIds : [],
          sourceRunId: body.sourceRunId,
          evidenceStatus: body.evidenceStatus || 'uncertain',
          confidence: body.confidence,
          importance: body.importance,
          sensitivity: body.sensitivity,
          taint: body.taint,
          trust: body.trust,
          confirmedByUser: body.confirmedByUser === true,
        });
        const activated = body.activate !== false
          ? service.activate(proposed.memory.id, {
            supersedeExisting: Boolean(body.supersedeExisting),
          })
          : proposed.memory;
        return { ...proposed, memory: activated };
      }
      if (action === 'activate') {
        return {
          memory: service.activate(body.id, {
            supersedeExisting: Boolean(body.supersedeExisting),
          }),
        };
      }
      if (action === 'reject') {
        return { memory: service.reject(body.id) };
      }
      if (action === 'forget') {
        return { memory: service.forget(body.id) };
      }
      throw new HttpError(400, `未知记忆操作：${action}`);
    }));

    return sendJson(res, 200, payload);
  } catch (err) {
    if (err instanceof MemoryError) {
      throw new HttpError(err.code === 'SENSITIVE_REJECTED' ? 422 : 400, err.message);
    }
    throw err;
  } finally {
    projects.release(project);
  }
}

function handleMemoryExport(url, res) {
  const root = resolveRoot(url.searchParams.get('root'));
  const project = projects.acquire(root);
  try {
    const service = createMemoryService({
      db: project.db,
      projectId: project.projectId,
    });
    return sendText(res, 200, service.exportJsonl(), 'application/x-ndjson; charset=utf-8');
  } finally {
    projects.release(project);
  }
}

function handleObservability(url, res) {
  const root = resolveRoot(url.searchParams.get('root'));
  const runId = url.searchParams.get('runId');
  if (!runId) throw new HttpError(400, '缺少 runId。');

  const project = projects.acquire(root);
  try {
    const trace = getTrace(project.db, runId);
    if (!trace) throw new HttpError(404, '找不到这次运行。');

    const agentRow = project.db.prepare(`
      SELECT * FROM agent_runs
      WHERE project_id = ? AND run_id = ?
      ORDER BY created_at DESC
      LIMIT 1
    `).get(project.projectId, runId);

    const bus = createMessageBus({
      db: project.db,
      projectId: project.projectId,
    });
    bus.relayPending();
    const events = bus.replay({ runId });
    const executionView = buildExecutionView({
      db: project.db,
      projectId: project.projectId,
      runId,
      messageBus: bus,
    });

    const toolCalls = project.db.prepare(`
      SELECT id, tool, status, policy, decision, risk, error, duration_ms, created_at
      FROM tool_calls
      WHERE project_id = ? AND run_id = ?
      ORDER BY created_at ASC
    `).all(project.projectId, runId).map((row) => ({
      ...row,
      error: row.error == null ? null : redactSecrets(String(row.error)),
      executionState: executionState(row.status),
    }));

    const promptStep = trace.steps.find((step) => step.kind === 'prompt');
    const memoryIds = promptStep?.input?.memoryIds || [];
    const memories = memoryIds.length
      ? project.db.prepare(`
          SELECT id, type, scope, content, status, confidence, sensitivity
          FROM memories WHERE id IN (${memoryIds.map(() => '?').join(',')})
        `).all(...memoryIds)
      : [];

    return sendJson(res, 200, {
      root,
      run: trace.run,
      steps: trace.steps,
      citations: trace.citations,
      agentRun: agentRow
        ? {
          id: agentRow.id,
          status: agentRow.status,
          rootAgent: agentRow.root_agent,
          verifySpec: redactStructuredSecrets(parseJson(agentRow.verify_spec)),
          budget: redactStructuredSecrets(parseJson(agentRow.budget)),
          used: redactStructuredSecrets(parseJson(agentRow.used)),
          traceId: agentRow.trace_id,
        }
        : null,
      events,
      executionView: redactStructuredSecrets(executionView),
      toolCalls,
      memories: redactStructuredSecrets(memories),
      writes: project.writes?.metrics() ?? null,
      lanes: project.lanes?.metrics() ?? null,
    });
  } finally {
    projects.release(project);
  }
}

async function handleResume(url, req, res, context) {
  const body = await readJson(req);
  const root = resolveRoot(body.root ?? url.searchParams.get('root'));
  const runId = String(body.runId ?? '').trim();
  if (!runId) throw new HttpError(400, '缺少 runId。');

  let route;
  try {
    route = routeFor(body, context);
  } catch (err) {
    if (err instanceof RouterError) throw new HttpError(400, err.message);
    throw err;
  }
  const { client: provider, model } = context.modelRouter.create(route);

  const project = projects.acquire(root);
  try {
    const messageBus = createMessageBus({
      db: project.db,
      projectId: project.projectId,
    });
    const result = await resumeRun({
      db: project.db,
      projectId: project.projectId,
      runId,
      provider,
      model,
      messageBus,
    });
    return sendJson(res, 200, { ...redactStructuredSecrets(result), model });
  } catch (err) {
    throw new HttpError(409, redactSecrets(err.message));
  } finally {
    projects.release(project);
  }
}

function ownershipFor(project) {
  return new OwnershipService({
    db: project.db,
    projectId: project.projectId,
  });
}

function ownershipErrorToHttp(err) {
  if (err instanceof OwnershipError) return new HttpError(409, err.message);
  return err;
}

function handleOwnershipGet(url, res) {
  const root = resolveRoot(url.searchParams.get('root'));
  const project = projects.acquire(root);
  try {
    const ownership = ownershipFor(project);
    return sendJson(res, 200, {
      root,
      lease: ownership.current(),
      events: ownership.events(50),
      tickets: ownership.tickets(20),
    });
  } finally {
    projects.release(project);
  }
}

async function handleOwnershipWrite(url, req, res) {
  const body = await readJson(req);
  const root = resolveRoot(body.root ?? url.searchParams.get('root'));
  const project = projects.acquire(root);
  try {
    const ownership = ownershipFor(project);
    const action = String(body.action || '');
    if (action === 'acquire') {
      return sendJson(res, 200, { lease: ownership.acquire(body) });
    }
    if (action === 'renew') {
      return sendJson(res, 200, { lease: ownership.renew(body) });
    }
    if (action === 'freeze') {
      return sendJson(res, 200, { lease: ownership.freeze(body) });
    }
    if (action === 'release') {
      return sendJson(res, 200, { lease: ownership.release(body) });
    }
    if (action === 'ticket') {
      return sendJson(res, 200, { ticket: ownership.createTicket(body) });
    }
    if (action === 'accept') {
      return sendJson(res, 200, ownership.acceptTicket(body));
    }
    if (action === 'reject') {
      return sendJson(res, 200, ownership.rejectTicket(body));
    }
    throw new HttpError(400, `未知所有权操作：${action}`);
  } catch (err) {
    throw ownershipErrorToHttp(err);
  } finally {
    projects.release(project);
  }
}

async function handleHandoffExport(url, req, res) {
  const body = await readJson(req);
  const root = resolveRoot(body.root ?? url.searchParams.get('root'));
  const project = projects.acquire(root);
  try {
    const ownership = ownershipFor(project);
    const handoff = ownership.prepareHandoff({
      deviceId: String(body.deviceId || ''),
      token: body.token,
      targetDeviceId: String(body.targetDeviceId || ''),
      ttlMs: Number(body.ttlMs) || undefined,
    });
    const packageData = exportProject({
      db: project.db,
      projectId: project.projectId,
      root,
      includeRuns: body.includeRuns !== false,
      includeSensitive: body.includeSensitive === true,
      handoff,
    });
    return sendJson(res, 200, body.passphrase
      ? encryptSyncPackage(packageData, body.passphrase)
      : packageData);
  } catch (err) {
    throw ownershipErrorToHttp(err);
  } finally {
    projects.release(project);
  }
}

function executionControlServicesFor(root, project) {
  const services = executionServicesRegistry.get(root, project);
  return { ...services, waits: services.waitService };
}

function asControlHttpError(error) {
  if (error instanceof HttpError) return error;
  const status = error?.code === 'PROJECT_BOOT_RECOVERY_FAILED' ? 503 : 409;
  const http = new HttpError(status, error?.message ?? String(error));
  if (error?.code) http.code = error.code;
  return http;
}

function handleExecutionControlGet(url, res) {
  const root = resolveRoot(url.searchParams.get('root'));
  const project = projects.acquire(root, { allowBootFailed: true });
  try {
    const { executionControl, sessionLifecycle } = executionControlServicesFor(root, project);
    const cleanup = project.db.prepare(`
      SELECT status, COUNT(*) AS count
      FROM session_cleanup_tasks WHERE project_id = ?
      GROUP BY status
    `).all(project.projectId);
    return sendJson(res, 200, {
      root,
      control: executionControl.get(),
      boot: executionControl.getBootState(),
      bootFailed: Boolean(project.bootFailed),
      cleanup: Object.fromEntries(cleanup.map((row) => [row.status, Number(row.count)])),
      tasks: sessionLifecycle.listTasks(),
    });
  } finally {
    projects.release(project);
  }
}

async function handleExecutionControlKill(url, req, res) {
  const body = await readJson(req);
  const root = resolveRoot(body.root ?? url.searchParams.get('root'));
  const reason = body.reason == null ? 'host kill' : String(body.reason);
  const actor = body.actor == null ? 'host' : String(body.actor);
  const project = projects.acquire(root, { allowBootFailed: true });
  try {
    const { executionControl, waits, sessionLifecycle } = executionControlServicesFor(root, project);
    let blocked;
    try {
      blocked = executionControl.block({ reason, updatedBy: actor });
    } catch (error) {
      throw asControlHttpError(error);
    }
    const cancellation = waits.cancelForKill({ resolvedBy: actor });
    let agentToolReconciliation = null;
    try {
      agentToolReconciliation = reconcileAgentToolState({
        db: project.db,
        projectId: project.projectId,
        blocked: true,
      });
    } catch {
      // The project-level Kill still reports approval/wait results; startup
      // recovery will retry projection reconciliation.
    }
    let cleanup;
    try {
      cleanup = sessionLifecycle.processPending();
    } catch (error) {
      cleanup = {
        failures: [{
          code: error?.code ?? 'SESSION_CLEANUP_FAILED',
          message: error?.message ?? String(error),
        }],
        deferredSessions: [],
      };
    }
    const failures = [
      ...(blocked.failures ?? []),
      ...cancellation.errors,
      ...(cleanup.failures ?? []),
    ];
    let completion;
    try {
      completion = executionControl.completeKill({
        updatedBy: actor,
        deferredSessions: cleanup.deferredSessions ?? [],
        failures,
      });
    } catch (error) {
      throw asControlHttpError(error);
    }
    return sendJson(res, 200, {
      root,
      ...blocked,
      canceledWaits: cancellation.canceledWaits,
      canceledRuns: cancellation.canceledRuns,
      agentToolReconciliation,
      closedSessions: cleanup.closedSessions ?? blocked.closedSessions ?? [],
      deferredSessions: cleanup.deferredSessions ?? blocked.deferredSessions ?? [],
      failures,
      completion,
      control: executionControl.get(),
      boot: executionControl.getBootState(),
    });
  } finally {
    projects.release(project);
  }
}

function agentToolErrorToHttp(error) {
  if (error instanceof HttpError) return error;
  const map = {
    IDEMPOTENCY_KEY_REQUIRED: 400,
    IDEMPOTENCY_CONFLICT: 409,
    OPERATION_IN_PROGRESS: 202,
    PROJECT_EXECUTION_BLOCKED: 409,
    PROJECT_BOOT_RECOVERY_FAILED: 503,
    AGENT_TOOL_RUN_NOT_FOUND: 404,
    AGENT_TOOL_WAIT_FORBIDDEN: 403,
    AGENT_TOOL_RUN_FORBIDDEN: 403,
    AGENT_TOOL_WAIT_MISMATCH: 409,
    RESUME_ALREADY_RESOLVED: 409,
    APPROVAL_WAIT_EXPIRED: 409,
    WAIT_NOT_FOUND: 404,
    AGENT_RUN_NOT_TERMINAL: 409,
    AGENT_RUN_NOT_READY: 409,
    ACCEPTANCE_RUN_REQUIRED: 400,
    ACCEPTANCE_DECISION_INVALID: 400,
    ACCEPTANCE_IDENTITY_REQUIRED: 400,
  };
  const http = new HttpError(map[error?.code] ?? 409, error?.message ?? String(error));
  if (error?.code) http.code = error.code;
  return http;
}

function agentToolServiceFor(root, project) {
  const services = executionServicesRegistry.get(root, project);
  if (!services.agentToolService) {
    const error = new HttpError(403, 'Agent 工具链需要单实例 owner 身份。');
    error.code = 'SINGLE_INSTANCE_REQUIRED';
    throw error;
  }
  return services.agentToolService;
}

async function handleProjectCommand(url, req, res) {
  const remote = String(req.socket?.remoteAddress ?? '');
  if (!['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(remote)) {
    throw new HttpError(403, '项目命令只能从本机工作台发起。');
  }
  const origin = String(req.headers.origin ?? '');
  let sameOrigin = false;
  try { sameOrigin = Boolean(origin) && new URL(origin).host === req.headers.host; } catch { sameOrigin = false; }
  if (!sameOrigin) throw new HttpError(403, '项目命令请求必须来自当前工作台。');
  const body = await readJson(req);
  if (body.confirm !== true) throw new HttpError(400, '执行项目命令必须由用户明确确认。');
  const root = resolveRoot(body.root ?? url.searchParams.get('root'));
  const project = projects.acquire(root);
  try {
    const services = executionServicesRegistry.get(root, project);
    services.executionControl.assertExecutionAllowed({ action: 'project.command' });
    const context = services.toolRuntime.createContext({
      agentRole: 'operator',
      capabilities: ['workspace.read', 'workspace.search', 'project.metadata', 'project.execute',
        'document.read', 'document.propose', 'document.apply', 'document.verify', 'document.save'],
      scopes: [{ type: 'project', id: project.projectId }],
      identity: services.toolRuntime.identity,
      userInitiated: true,
    });
    const result = await services.toolRuntime.execute('project.command', {
      command: body.command, args: body.args ?? [], cwd: body.cwd ?? '.',
      timeoutMs: body.timeoutMs, maxOutputBytes: body.maxOutputBytes,
    }, { context });
    return sendJson(res, result.data?.content ? 200 : (result.status === 'succeeded' ? 200 : 422), { root, result });
  } finally {
    projects.release(project);
  }
}

async function handleAgentToolRun(url, req, res, context) {
  const body = await readJson(req);
  const root = resolveRoot(body.root ?? url.searchParams.get('root'));
  const requestId = String(body.idempotencyKey ?? '');
  if (!requestId) {
    const error = new HttpError(400, '缺少 idempotencyKey。');
    error.code = 'IDEMPOTENCY_KEY_REQUIRED';
    throw error;
  }
  const project = projects.acquire(root);
  try {
    const service = agentToolServiceFor(root, project);
    let provider;
    let model = body.model ?? null;
    if (context.agentToolProviderFactory) {
      provider = context.agentToolProviderFactory({ body, root });
      model = model ?? 'mock';
    } else {
      let route;
      try {
        route = routeFor(body, context);
      } catch (error) {
        if (error instanceof RouterError) throw new HttpError(400, error.message);
        throw error;
      }
      const created = context.modelRouter.create(route);
      provider = created.client;
      model = created.model;
    }
    const result = await service.startRun({
      requestId,
      question: String(body.question ?? ''),
      role: body.role ?? 'query',
      provider,
      model,
      toolBudget: body.toolBudget ?? { maxSteps: 12, maxToolCalls: 20 },
      workPlanTaskContext: body.workPlanTaskContext ?? {},
      identity: context.hostIdentity.identity,
      deviceId: context.hostIdentity.deviceId,
      originRunId: body.originRunId ?? null,
      workflowType: body.workflowType ?? 'agent_tool',
      proposalId: body.proposalId ?? null,
      transactionId: body.transactionId ?? null,
    });
    return sendJson(res, 202, { root, ...result });
  } catch (error) {
    throw agentToolErrorToHttp(error);
  } finally {
    projects.release(project);
  }
}

async function handleProjectGitImport(url, req, res) {
  const remote = String(req.socket?.remoteAddress ?? '');
  if (!['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(remote)) {
    throw new HttpError(403, '项目导入只能从本机工作台发起。');
  }
  const origin = String(req.headers.origin ?? '');
  let sameOrigin = false;
  try { sameOrigin = Boolean(origin) && new URL(origin).host === req.headers.host; } catch { sameOrigin = false; }
  if (!sameOrigin) throw new HttpError(403, '项目导入请求必须来自当前工作台。');
  const body = await readJson(req);
  if (body.confirm !== true) throw new HttpError(400, '导入 Git 项目必须由用户明确确认。');
  let repositoryUrl;
  try { repositoryUrl = new URL(String(body.repositoryUrl ?? '')); } catch {
    throw new HttpError(400, 'Git 仓库地址无效。');
  }
  if (repositoryUrl.protocol !== 'https:' || !repositoryUrl.hostname
    || repositoryUrl.username || repositoryUrl.password || repositoryUrl.search || repositoryUrl.hash) {
    throw new HttpError(400, '目前只支持不包含凭据、查询参数或片段的 HTTPS Git 仓库地址。');
  }
  const parentRoot = resolveRoot(body.parentRoot ?? url.searchParams.get('parentRoot'));
  const derivedName = path.basename(repositoryUrl.pathname).replace(/\.git$/i, '');
  const folderName = String(body.folderName ?? '').trim() || derivedName;
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$/.test(folderName) || folderName === '.' || folderName === '..') {
    throw new HttpError(400, '项目目录名只能包含字母、数字、点、下划线和连字符。');
  }
  const targetRoot = path.resolve(parentRoot, folderName);
  if (path.dirname(targetRoot) !== parentRoot) throw new HttpError(400, '目标目录必须是所选目录的直接子目录。');
  if (existsSync(targetRoot)) throw new HttpError(409, '目标目录已存在，请选择其他项目名称。');

  const project = projects.acquire(parentRoot);
  try {
    const services = executionServicesRegistry.get(parentRoot, project);
    services.executionControl.assertExecutionAllowed({ action: 'project.command' });
    const context = services.toolRuntime.createContext({
      agentRole: 'operator',
      capabilities: ['workspace.read', 'workspace.search', 'project.metadata', 'project.execute',
        'document.read', 'document.propose', 'document.apply', 'document.verify', 'document.save'],
      scopes: [{ type: 'project', id: project.projectId }],
      identity: services.toolRuntime.identity,
      userInitiated: true,
    });
    const result = await services.toolRuntime.execute('project.command', {
      command: 'git',
      args: ['clone', '--', repositoryUrl.href, folderName],
      cwd: '.',
      timeoutMs: 600000,
      maxOutputBytes: 512 * 1024,
    }, { context, callId: randomUUID() });
    return sendJson(res, result.data?.content ? 200 : (result.status === 'succeeded' ? 200 : 422), {
      parentRoot, targetRoot, repositoryUrl: repositoryUrl.href, result,
    });
  } finally {
    projects.release(project);
  }
}

async function handleAgentToolRunCancel(url, req, res, context) {
  const body = await readJson(req);
  const root = resolveRoot(body.root ?? url.searchParams.get('root'));
  const project = projects.acquire(root);
  try {
    const service = agentToolServiceFor(root, project);
    const result = service.cancelRun({
      runId: String(body.runId ?? ''),
      identity: context.hostIdentity.identity,
      deviceId: context.hostIdentity.deviceId,
    });
    return sendJson(res, 200, { root, ...result });
  } catch (error) {
    throw agentToolErrorToHttp(error);
  } finally {
    projects.release(project);
  }
}

function handleAgentToolRunGet(url, res, context) {
  const root = resolveRoot(url.searchParams.get('root'));
  const project = projects.acquire(root);
  try {
    const service = agentToolServiceFor(root, project);
    const result = service.getRun({
      runId: String(url.searchParams.get('runId') ?? ''),
      identity: context.hostIdentity.identity,
      deviceId: context.hostIdentity.deviceId,
    });
    return sendJson(res, 200, { root, ...result });
  } catch (error) {
    throw agentToolErrorToHttp(error);
  } finally {
    projects.release(project);
  }
}

function acceptanceContextFor(root, project, context, runId) {
  const services = executionServicesRegistry.get(root, project);
  if (!services.agentToolService || !services.acceptanceService) {
    const error = new HttpError(403, 'Agent 工具链需要单实例 owner 身份。');
    error.code = 'SINGLE_INSTANCE_REQUIRED';
    throw error;
  }
  const run = services.agentToolService.getRun({
    runId,
    identity: context.hostIdentity.identity,
    deviceId: context.hostIdentity.deviceId,
  });
  if (!run.agentRunId) {
    const error = new HttpError(409, 'Agent Run 尚未绑定执行记录。');
    error.code = 'AGENT_RUN_NOT_READY';
    throw error;
  }
  return { services, run };
}

async function handleAgentToolWorkflowSettle(url, req, res, context) {
  const body = await readJson(req);
  const root = resolveRoot(body.root ?? url.searchParams.get('root'));
  const runId = String(body.runId ?? '');
  const project = projects.acquire(root);
  try {
    const service = agentToolServiceFor(root, project);
    let provider = null;
    let model = body.model ?? null;
    try {
      if (context.agentToolProviderFactory) {
        provider = context.agentToolProviderFactory({ body, root });
        model = model ?? 'mock';
      } else {
        const created = context.modelRouter.create(routeFor(body, context));
        provider = created.client;
        model = model ?? created.model;
      }
    } catch {
      // Keep the learning Job durable; it can resume on a later authorized request.
    }
    const settlement = service.settleWorkflow({
      runId,
      provider,
      model,
      outcome: body.outcome ?? 'unverified',
      trigger: body.trigger ?? 'host_completed',
      requireAcceptance: body.requireAcceptance === true,
      identity: context.hostIdentity.identity,
      deviceId: context.hostIdentity.deviceId,
      metadata: body.metadata ?? {},
    });
    return sendJson(res, 200, { root, runId, settlement });
  } catch (error) {
    throw agentToolErrorToHttp(error);
  } finally {
    projects.release(project);
  }
}

async function handleAgentRunAccept(url, req, res, context) {
  const body = await readJson(req);
  const root = resolveRoot(body.root ?? url.searchParams.get('root'));
  const runId = String(body.runId ?? '');
  const decision = String(body.decision ?? '');
  const project = projects.acquire(root);
  try {
    const { services, run } = acceptanceContextFor(root, project, context, runId);
    const acceptance = services.acceptanceService.record({
      agentRunId: run.agentRunId,
      agentToolRunId: run.runId,
      decision,
      note: body.note == null ? null : String(body.note),
      identity: context.hostIdentity.identity,
      deviceId: context.hostIdentity.deviceId,
      idempotencyKey: body.idempotencyKey == null ? null : String(body.idempotencyKey),
    });
    let settlement = null;
    if (decision === 'accepted' && run.workflowId
      && services.rootWorkflowService?.latestSettlement(run.workflowId)) {
      const previous = services.rootWorkflowService.latestSettlement(run.workflowId);
      settlement = services.agentToolService.settleWorkflow({
        runId: run.runId,
        outcome: previous.outcome,
        trigger: 'user_acceptance',
        requireAcceptance: true,
        metadata: previous.package?.metadata ?? {},
        provider: (() => {
          try {
            if (context.agentToolProviderFactory) return context.agentToolProviderFactory({ body, root });
            return context.modelRouter.create(routeFor(body, context)).client;
          } catch { return null; }
        })(),
        model: body.model ?? null,
        identity: context.hostIdentity.identity,
        deviceId: context.hostIdentity.deviceId,
      });
    }
    return sendJson(res, 200, {
      root,
      runId: run.runId,
      agentRunId: run.agentRunId,
      acceptance,
      settlement,
    });
  } catch (error) {
    throw agentToolErrorToHttp(error);
  } finally {
    projects.release(project);
  }
}

function handleAgentRunAcceptGet(url, res, context) {
  const root = resolveRoot(url.searchParams.get('root'));
  const runId = String(url.searchParams.get('runId') ?? '');
  const project = projects.acquire(root);
  try {
    const { services, run } = acceptanceContextFor(root, project, context, runId);
    return sendJson(res, 200, {
      root,
      runId: run.runId,
      agentRunId: run.agentRunId,
      acceptance: services.acceptanceService.latest(run.agentRunId),
      history: services.acceptanceService.list(run.agentRunId),
    });
  } catch (error) {
    throw agentToolErrorToHttp(error);
  } finally {
    projects.release(project);
  }
}

function handleAgentToolWaitGet(url, res, context) {
  const root = resolveRoot(url.searchParams.get('root'));
  const project = projects.acquire(root);
  try {
    const service = agentToolServiceFor(root, project);
    const result = service.getWait({
      waitId: String(url.searchParams.get('waitId') ?? ''),
      identity: context.hostIdentity.identity,
      deviceId: context.hostIdentity.deviceId,
    });
    return sendJson(res, 200, { root, wait: result });
  } catch (error) {
    throw agentToolErrorToHttp(error);
  } finally {
    projects.release(project);
  }
}

async function handleAgentToolApprove(url, req, res, context) {
  const body = await readJson(req);
  const root = resolveRoot(body.root ?? url.searchParams.get('root'));
  const requestId = String(body.idempotencyKey ?? '');
  if (!requestId) {
    const error = new HttpError(400, '缺少 idempotencyKey。');
    error.code = 'IDEMPOTENCY_KEY_REQUIRED';
    throw error;
  }
  const project = projects.acquire(root);
  try {
    const service = agentToolServiceFor(root, project);
    const runId = String(body.runId ?? '');
    const run = service.getRun({
      runId,
      identity: context.hostIdentity.identity,
      deviceId: context.hostIdentity.deviceId,
    });
    let learningProvider = null;
    let learningModel = null;
    if (run.agentRunId && context.modelRouter) {
      const persisted = project.db.prepare(
        'SELECT provider, model FROM agent_runs WHERE id = ? AND project_id = ?',
      ).get(run.agentRunId, project.projectId);
      if (persisted?.provider && !['mock', 'mock-tools'].includes(persisted.provider)) {
        try {
          const route = routeFor({
            provider: persisted.provider,
            model: persisted.model,
          }, context);
          const created = context.modelRouter.create(route);
          learningProvider = created.client;
          learningModel = created.model;
        } catch {
          // Approval must remain available even if the original provider is no longer configured.
        }
      }
    }
    const result = await service.approve({
      requestId,
      waitId: String(body.waitId ?? ''),
      runId,
      decisions: body.decisions ?? null,
      acceptanceId: body.acceptanceId ?? null,
      identity: context.hostIdentity.identity,
      deviceId: context.hostIdentity.deviceId,
      provider: learningProvider,
      model: learningModel,
    });
    return sendJson(res, result.httpStatus ?? 200, { root, ...result });
  } catch (error) {
    throw agentToolErrorToHttp(error);
  } finally {
    projects.release(project);
  }
}

async function handleAgentToolDeny(url, req, res, context) {
  const body = await readJson(req);
  const root = resolveRoot(body.root ?? url.searchParams.get('root'));
  const requestId = String(body.idempotencyKey ?? '');
  if (!requestId) {
    const error = new HttpError(400, '缺少 idempotencyKey。');
    error.code = 'IDEMPOTENCY_KEY_REQUIRED';
    throw error;
  }
  const project = projects.acquire(root);
  try {
    const service = agentToolServiceFor(root, project);
    const result = await service.deny({
      requestId,
      waitId: String(body.waitId ?? ''),
      runId: String(body.runId ?? ''),
      reason: body.reason ?? 'denied by host',
      identity: context.hostIdentity.identity,
      deviceId: context.hostIdentity.deviceId,
    });
    return sendJson(res, result.httpStatus ?? 200, { root, ...result });
  } catch (error) {
    throw agentToolErrorToHttp(error);
  } finally {
    projects.release(project);
  }
}

async function handleExecutionControlUnblock(url, req, res) {
  const body = await readJson(req);
  const root = resolveRoot(body.root ?? url.searchParams.get('root'));
  const actor = body.actor == null ? 'host' : String(body.actor);
  const reason = body.reason == null ? 'host unblock' : String(body.reason);
  const project = projects.acquire(root, { allowBootFailed: true });
  try {
    const { executionControl } = executionControlServicesFor(root, project);
    const boot = executionControl.getBootState();
    if (boot.status === 'failed' || boot.status === 'running') {
      throw asControlHttpError(Object.assign(
        new Error('项目启动恢复失败，不能解除 blocked。'),
        { code: 'PROJECT_BOOT_RECOVERY_FAILED' },
      ));
    }
    try {
      const result = executionControl.unblock({ updatedBy: actor, reason });
      return sendJson(res, 200, { root, ...result, control: executionControl.get() });
    } catch (error) {
      throw asControlHttpError(error);
    }
  } finally {
    projects.release(project);
  }
}

async function handleExecutionControlRetryBoot(url, req, res) {
  const body = await readJson(req);
  const root = resolveRoot(body.root ?? url.searchParams.get('root'));
  if (!serverProcessInstanceId) {
    const error = new HttpError(403, '只有单实例所有者可以重试启动恢复。');
    error.code = 'SINGLE_INSTANCE_REQUIRED';
    throw error;
  }
  const project = projects.acquire(root, { allowBootFailed: true });
  try {
    let result;
    try {
      result = await withStartupRecoveryLock(project.projectId, async () => {
        // Keep the single-flight window observable across async HTTP handlers.
        await new Promise((resolve) => setImmediate(resolve));
        return recoverProjectStartup({
          db: project.db,
          projectId: project.projectId,
          processInstanceId: serverProcessInstanceId,
          root,
        });
      });
    } catch (error) {
      throw asControlHttpError(error);
    }
    if (result.status === 'ok') projects.refreshBoot(root);
    return sendJson(res, result.status === 'ok' ? 200 : 503, {
      root,
      ...result,
      bootFailed: Boolean(project.bootFailed),
    });
  } finally {
    projects.release(project);
  }
}

async function handleKill(req, res) {
  let aborted = 0;
  for (const controller of activeControllers) {
    try {
      controller.abort();
      aborted += 1;
    } catch {
      // already aborted
    }
  }
  activeControllers.clear();

  let indexCancelled = 0;
  for (const job of indexJobs.values()) {
    if (job.state !== 'running') continue;
    job.state = 'cancelled';
    job.finishedAt = Date.now();
    try {
      if (job.db && job.dbId) {
        createJobService({ db: job.db, projectId: job.projectId }).cancel(job.dbId);
      }
    } catch {
      // best effort
    }
    try {
      await job.worker?.terminate();
    } catch {
      // already exited
    }
    job.worker = null;
    const release = job.releaseSlot;
    job.releaseSlot = null;
    release?.();
    closeJobDb(job);
    indexCancelled += 1;
  }

  let approvalsRevoked = 0;
  for (const root of projects.roots()) {
    const project = projects.acquire(root);
    try {
      const gateway = createToolGateway({
        db: project.db,
        projectId: project.projectId,
        root,
      });
      approvalsRevoked += gateway.revokeApprovals();
      new AuditLog({ db: project.db, projectId: project.projectId })
        .append('kill-switch', { approvalsRevoked });
    } catch {
      // one project failing must not block the kill switch
    } finally {
      projects.release(project);
    }
  }

  return sendJson(res, 200, {
    ok: true,
    abortedRuns: aborted,
    cancelledIndexJobs: indexCancelled,
    revokedApprovals: approvalsRevoked,
  });
}

async function handleSyncTransferStart(url, req, res) {
  const body = await readJson(req);
  const root = resolveRoot(body.root ?? url.searchParams.get('root'));
  const project = projects.acquire(root);
  try {
    const result = startSyncTransfer({
      db: project.db,
      projectId: project.projectId,
      kind: body.kind || 'artifact',
      filename: body.filename || null,
      totalSize: body.totalSize,
      chunkSize: body.chunkSize,
      hash: body.hash || null,
    });
    new AuditLog({ db: project.db, projectId: project.projectId })
      .append('sync.transfer-start', { transferId: result.id, totalSize: result.totalSize });
    return sendJson(res, 200, { root, ...result });
  } catch (err) {
    if (err instanceof SyncTransferError) throw new HttpError(400, err.message);
    throw err;
  } finally {
    projects.release(project);
  }
}

async function handleSyncTransferChunk(url, req, res) {
  const body = await readJson(req);
  const root = resolveRoot(body.root ?? url.searchParams.get('root'));
  const project = projects.acquire(root);
  try {
    const result = putSyncChunk({
      db: project.db,
      transferId: String(body.transferId || ''),
      index: body.index,
      data: Buffer.from(String(body.data || ''), 'base64'),
    });
    return sendJson(res, 200, { root, ...result });
  } catch (err) {
    if (err instanceof SyncTransferError) throw new HttpError(400, err.message);
    throw err;
  } finally {
    projects.release(project);
  }
}

function handleSyncTransferStatus(url, res) {
  const root = resolveRoot(url.searchParams.get('root'));
  const transferId = url.searchParams.get('transferId');
  if (!transferId) throw new HttpError(400, '缺少 transferId。');
  const project = projects.acquire(root);
  try {
    return sendJson(res, 200, {
      root,
      ...resumeSyncTransfer({ db: project.db, transferId }),
    });
  } catch (err) {
    if (err instanceof SyncTransferError) throw new HttpError(400, err.message);
    throw err;
  } finally {
    projects.release(project);
  }
}

async function handleSyncTransferComplete(url, req, res) {
  const body = await readJson(req);
  const root = resolveRoot(body.root ?? url.searchParams.get('root'));
  const project = projects.acquire(root);
  try {
    const transferId = String(body.transferId || '');
    const outputPath = path.resolve(
      body.outputPath || path.join(root, '.startnight', 'incoming', `${transferId}.bin`),
    );
    const relative = path.relative(root, outputPath);
    if (relative.startsWith('..') || path.isAbsolute(relative)) {
      throw new HttpError(400, '输出路径必须位于项目目录内。');
    }
    const result = completeSyncTransfer({
      db: project.db,
      transferId,
      outputPath,
      expectedHash: body.expectedHash || null,
    });
    new AuditLog({ db: project.db, projectId: project.projectId })
      .append('sync.transfer-complete', { transferId, size: result.size, hash: result.hash });
    return sendJson(res, 200, { root, ...result });
  } catch (err) {
    if (err instanceof SyncTransferError) throw new HttpError(400, err.message);
    throw err;
  } finally {
    projects.release(project);
  }
}

async function handleSyncEncrypt(url, req, res) {
  const body = await readJson(req);
  const root = resolveRoot(body.root ?? url.searchParams.get('root'));
  const project = projects.acquire(root);
  try {
    const packageData = exportProjectSync({
      db: project.db,
      projectId: project.projectId,
      root,
      recentDays: Number(body.recentDays) || null,
      deviceId: body.deviceId ? String(body.deviceId) : null,
    });
    return sendJson(res, 200, encryptSyncPackage(packageData, body.passphrase));
  } catch (err) {
    if (err instanceof SyncError) throw new HttpError(400, err.message);
    throw err;
  } finally {
    projects.release(project);
  }
}

async function handleSyncTombstone(url, req, res) {
  const body = await readJson(req);
  const root = resolveRoot(body.root ?? url.searchParams.get('root'));
  const project = projects.acquire(root);
  try {
    const result = markSyncTombstone({
      db: project.db,
      projectId: project.projectId,
      entityType: String(body.entityType || ''),
      entityId: String(body.entityId || ''),
      deviceId: body.deviceId ? String(body.deviceId) : null,
    });
    new AuditLog({ db: project.db, projectId: project.projectId }).append('sync.tombstone', result);
    return sendJson(res, 200, { ok: true, ...result });
  } finally {
    projects.release(project);
  }
}

async function handleSyncDevice(url, req, res) {
  const body = await readJson(req);
  const root = resolveRoot(body.root ?? url.searchParams.get('root'));
  const project = projects.acquire(root);
  try {
    const deviceId = String(body.deviceId || '');
    if (!deviceId) throw new HttpError(400, '缺少 deviceId。');
    const result = revokeSyncDevice({
      db: project.db,
      projectId: project.projectId,
      deviceId,
    });
    new AuditLog({ db: project.db, projectId: project.projectId }).append('sync.device-revoked', result);
    return sendJson(res, 200, {
      ok: true,
      ...result,
      revoked: isSyncDeviceRevoked({
        db: project.db,
        projectId: project.projectId,
        deviceId,
      }),
    });
  } finally {
    projects.release(project);
  }
}

function handleSyncManifest(url, res) {
  const root = resolveRoot(url.searchParams.get('root'));
  const project = projects.acquire(root);
  try {
    const pkg = exportProject({
      db: project.db,
      projectId: project.projectId,
      root,
      includeRuns: false,
    });
    return sendJson(res, 200, {
      root,
      schemaVersion: pkg.manifest.schemaVersion,
      manifest: pkg.manifest,
    });
  } finally {
    projects.release(project);
  }
}

async function handleSyncRestore(url, req, res) {
  const body = await readJson(req);
  const root = resolveRoot(body.root ?? url.searchParams.get('root'));
  const manifest = body.manifest;
  if (!manifest || typeof manifest !== 'object') {
    throw new HttpError(400, '缺少 manifest。');
  }
  const project = projects.acquire(root);
  try {
    const verification = verifyManifest({ root, manifest });
    new AuditLog({ db: project.db, projectId: project.projectId }).append('sync.restore-check', {
      total: verification.total,
      matched: verification.matched,
      missing: verification.missing.length,
      drifted: verification.drifted.length,
    });
    return sendJson(res, 200, {
      root,
      verification,
      // Source files are optional; existing quotes stay visible even when the
      // source is missing, so the UI can still show historical evidence.
      requiresReindex: verification.missing.length > 0 || verification.drifted.length > 0,
    });
  } finally {
    projects.release(project);
  }
}

function handleSyncConflicts(url, res) {
  const root = resolveRoot(url.searchParams.get('root'));
  const project = projects.acquire(root);
  try {
    const conflicts = project.db.prepare(`
      SELECT * FROM sync_conflicts WHERE project_id = ?
      ORDER BY id DESC LIMIT 200
    `).all(project.projectId).map((row) => ({
      id: row.id,
      entityType: row.entity_type,
      entityId: row.entity_id,
      localHash: row.local_hash,
      remoteHash: row.remote_hash,
      reason: row.reason,
      createdAt: row.created_at,
      resolvedAt: row.resolved_at,
    }));
    return sendJson(res, 200, { root, conflicts });
  } finally {
    projects.release(project);
  }
}

function handleExportMarkdown(url, res) {
  const root = resolveRoot(url.searchParams.get('root'));
  const project = projects.acquire(root);
  try {
    const pkg = exportProject({
      db: project.db,
      projectId: project.projectId,
      root,
      includeRuns: true,
      includeSensitive: false,
    });
    const markdown = renderProjectMarkdown(pkg);
    res.writeHead(200, {
      'content-type': 'text/markdown; charset=utf-8',
      'content-disposition': `attachment; filename="startnight-${path.basename(root)}.md"`,
      'cache-control': 'no-store',
    });
    res.end(markdown);
  } finally {
    projects.release(project);
  }
}

function evolutionFor(project, root) {
  return createEvolutionService({
    db: project.db,
    projectId: project.projectId,
    root,
  });
}

function handleEvolutionGet(url, res) {
  const root = resolveRoot(url.searchParams.get('root'));
  const project = projects.acquire(root);
  try {
    return sendJson(res, 200, {
      root,
      proposals: evolutionFor(project, root).list(),
    });
  } finally {
    projects.release(project);
  }
}

async function handleEvolutionWrite(url, req, res) {
  const body = await readJson(req);
  const root = resolveRoot(body.root ?? url.searchParams.get('root'));
  const project = projects.acquire(root);
  try {
    const service = evolutionFor(project, root);
    const action = String(body.action || '');
    if (action === 'propose') {
      return sendJson(res, 200, { proposal: service.propose(body.proposal || body) });
    }
    const id = String(body.id || '');
    if (action === 'approve') return sendJson(res, 200, { proposal: service.approve(id) });
    if (action === 'reject') {
      return sendJson(res, 200, {
        proposal: service.reject(id, { reason: body.reason || 'rejected' }),
      });
    }
    if (action === 'shadow') return sendJson(res, 200, { proposal: service.shadow(id) });
    if (action === 'metric') {
      return sendJson(res, 200, {
        proposal: service.recordMetric(id, {
          baseline: body.baseline,
          candidate: body.candidate,
        }),
      });
    }
    if (action === 'deploy') return sendJson(res, 200, { proposal: service.deploy(id) });
    if (action === 'activate') return sendJson(res, 200, { proposal: service.activate(id) });
    if (action === 'rollback') {
      return sendJson(res, 200, {
        proposal: service.rollback(id, { reason: body.reason || 'user-rollback' }),
      });
    }
    throw new HttpError(400, `未知进化操作：${action}`);
  } catch (err) {
    if (err instanceof EvolutionError) throw new HttpError(400, err.message);
    throw err;
  } finally {
    projects.release(project);
  }
}

function handleLanInfo(url, req, res) {
  if (req.__startnightLan) {
    throw new HttpError(403, '局域网连接不能读取配对令牌。');
  }
  if (!activeLan) {
    return sendJson(res, 200, {
      enabled: false,
      hint: '设置 STARTNIGHT_LAN=1 或 npm run start:lan 后启用局域网直连。',
    });
  }
  return sendJson(res, 200, {
    enabled: true,
    port: activeLan.port,
    urls: activeLan.urls,
    token: activeLan.token,
    tokenFingerprint: tokenFingerprint(activeLan.token),
    hint: '在另一台设备填入 URL 与令牌；局域网仅开放 /api/sync/*。',
  });
}

function handleLanPing(url, req, res) {
  return sendJson(res, 200, {
    ok: true,
    name: 'StartNight',
    lan: true,
    version: process.env.npm_package_version || null,
  });
}

function todoFor(project) {
  return createTodoService({ db: project.db, projectId: project.projectId });
}

function worldFor(project) {
  return createWorldModelService({ db: project.db, projectId: project.projectId });
}

function worldTypes(url) {
  const raw = url.searchParams.get('types');
  return raw ? raw.split(',').map((s) => s.trim()).filter(Boolean) : null;
}

function handleWorldObjects(url, res) {
  const root = resolveRoot(url.searchParams.get('root'));
  const project = projects.acquire(root);
  try {
    const limitRaw = Number(url.searchParams.get('limit'));
    return sendJson(res, 200, {
      root,
      ...worldFor(project).list({
        types: worldTypes(url),
        limit: Number.isFinite(limitRaw) && limitRaw > 0 ? limitRaw : 500,
      }),
    });
  } catch (err) {
    if (err instanceof WorldModelError) throw new HttpError(400, err.message);
    throw err;
  } finally {
    projects.release(project);
  }
}

function handleWorldObject(url, res) {
  const root = resolveRoot(url.searchParams.get('root'));
  const id = url.searchParams.get('id');
  if (!id) throw new HttpError(400, '缺少 id：形如 file:<uuid>。');
  const project = projects.acquire(root);
  try {
    const detail = worldFor(project).get(id);
    if (!detail) throw new HttpError(404, '找不到对象。');
    return sendJson(res, 200, { root, ...detail });
  } finally {
    projects.release(project);
  }
}

function handleEnvironmentCapabilities(res) {
  return sendJson(res, 200, environmentCapabilities());
}

async function handleEnvironmentObserve(req, res) {
  const body = await readJson(req);
  const root = resolveRoot(body.root);
  try {
    const result = await observePage({
      root,
      url: body.url,
      windowSize: body.windowSize,
      timeoutMs: body.timeoutMs,
    });
    return sendJson(res, 200, { root, ...result });
  } catch (err) {
    if (err instanceof EnvironmentError) {
      const status = err.code === 'ENV_BUSY' ? 429 : err.code === 'OBSERVE_FAILED' ? 502 : 400;
      throw new HttpError(status, err.message);
    }
    throw err;
  }
}

async function handleEnvironmentPick(req, res) {
  const body = await readJson(req);
  const root = resolveRoot(body.root);
  try {
    const result = await pickElement({
      root,
      url: body.url,
      timeoutMs: body.timeoutMs,
    });
    return sendJson(res, 200, { root, ...result });
  } catch (err) {
    if (err instanceof EnvironmentError) {
      const status = err.code === 'ENV_BUSY'
        ? 429
        : err.code === 'PICK_CANCELLED'
          ? 409
          : err.code === 'PICK_TIMEOUT'
            ? 408
            : err.code === 'PICK_FAILED'
              ? 502
              : 400;
      throw new HttpError(status, err.message);
    }
    throw err;
  }
}

async function handleEnvironmentIntent(req, res, context) {
  const body = await readJson(req);
  const instruction = String(body.instruction ?? '').slice(0, 4000).trim();
  if (!instruction) throw new HttpError(400, '请输入你要做什么，或想问什么。');
  if (!body.picked || typeof body.picked !== 'object') {
    throw new HttpError(400, '缺少 picked：请先在页面上右键指认元素。');
  }

  let route;
  try {
    route = routeFor(body, context);
  } catch (err) {
    if (err instanceof RouterError) throw new HttpError(400, err.message);
    throw err;
  }
  const { client, model } = context.modelRouter.create(route);

  if (route.provider === 'mock') {
    return sendJson(res, 200, {
      answer: summarizePickedForMock(body.picked),
      provider: 'mock',
      model: 'mock',
      degraded: true,
    });
  }

  try {
    const prompt = buildElementIntentPrompt(body.picked, instruction);
    const result = await client.generate({ prompt, model, maxTokens: 1600 });
    return sendJson(res, 200, {
      answer: result.text,
      provider: route.provider,
      model,
      usage: result.usage ?? null,
    });
  } catch (err) {
    throw new HttpError(502, `模型调用失败：${err.message}`);
  }
}

function environmentErrorStatus(err) {
  if (err.code === 'ENV_BUSY') return 429;
  return 400;
}

async function handleEnvironmentPropose(req, res, context) {
  const body = await readJson(req);
  const instruction = String(body.instruction ?? '').slice(0, 4000).trim();
  if (!body.picked || typeof body.picked !== 'object') {
    throw new HttpError(400, '缺少 picked：请先在页面上右键指认元素。');
  }
  if (!instruction) throw new HttpError(400, '请先输入你要怎么修改。');

  let route;
  try {
    route = routeFor(body, context);
  } catch (err) {
    if (err instanceof RouterError) throw new HttpError(400, err.message);
    throw err;
  }

  if (route.provider === 'mock') {
    try {
      return sendJson(res, 200, {
        proposal: buildMockFixProposal(body.picked),
        provider: 'mock',
        model: 'mock',
        degraded: true,
      });
    } catch (err) {
      if (err instanceof FixProposalError) throw new HttpError(422, err.message);
      throw err;
    }
  }

  const { client, model } = context.modelRouter.create(route);
  try {
    const prompt = buildFixProposalPrompt(body.picked, instruction);
    const result = await client.generate({ prompt, model, maxTokens: 1200 });
    const proposal = parseFixProposal(body.picked, result.text);
    return sendJson(res, 200, {
      proposal,
      provider: route.provider,
      model,
      usage: result.usage ?? null,
    });
  } catch (err) {
    if (err instanceof FixProposalError) throw new HttpError(422, err.message);
    throw new HttpError(502, `模型提案失败：${err.message}`);
  }
}

async function handleEnvironmentApply(req, res) {
  const body = await readJson(req);
  if (body.authorized !== true) {
    throw new HttpError(403, '应用修改必须由人显式确认（authorized: true）。');
  }
  const root = resolveRoot(body.root);
  try {
    const result = await applyAndVerifyFix({
      root,
      url: body.url,
      proposal: body.proposal,
      before: body.before ?? body.picked,
    });
    return sendJson(res, 200, { root, ...result });
  } catch (err) {
    if (err instanceof EnvironmentError) throw new HttpError(environmentErrorStatus(err), err.message);
    if (err instanceof FixProposalError) throw new HttpError(422, err.message);
    throw err;
  }
}

async function handleEnvironmentRollback(req, res) {
  const body = await readJson(req);
  const root = resolveRoot(body.root);
  try {
    return sendJson(res, 200, {
      root,
      ...rollbackFix({ root, file: body.file, backupPath: body.backupPath }),
    });
  } catch (err) {
    if (err instanceof FixProposalError) throw new HttpError(422, err.message);
    throw err;
  }
}

function handleTodosGet(url, res) {
  const root = resolveRoot(url.searchParams.get('root'));
  const project = projects.acquire(root);
  try {
    const service = todoFor(project);
    const dueOnly = url.searchParams.get('due') === '1';
    return sendJson(res, 200, {
      root,
      todos: service.list({ status: url.searchParams.get('status') || null }),
      reminders: service.reminders({ status: 'pending' }),
      due: dueOnly ? service.due() : [],
    });
  } finally {
    projects.release(project);
  }
}

async function handleTodosWrite(url, req, res) {
  const body = await readJson(req);
  const root = resolveRoot(body.root ?? url.searchParams.get('root'));
  const project = projects.acquire(root);
  try {
    const service = todoFor(project);
    const action = String(body.action || '');
    if (action === 'create') {
      return sendJson(res, 200, {
        todo: service.create({
          title: body.title,
          notes: body.notes,
          priority: body.priority,
          dueAt: body.dueAt,
          reminderAt: body.reminderAt,
        }),
      });
    }
    if (action === 'update') return sendJson(res, 200, { todo: service.update(body.id, body) });
    if (action === 'complete') return sendJson(res, 200, { todo: service.complete(body.id) });
    if (action === 'reopen') return sendJson(res, 200, { todo: service.reopen(body.id) });
    if (action === 'remove') return sendJson(res, 200, service.remove(body.id));
    if (action === 'reminder') {
      return sendJson(res, 200, {
        reminder: service.createReminder({
          todoId: body.todoId || null,
          title: body.title,
          dueAt: body.dueAt,
        }),
      });
    }
    if (action === 'acknowledge') {
      return sendJson(res, 200, {
        acknowledged: service.acknowledge(Array.isArray(body.ids) ? body.ids : []),
      });
    }
    throw new HttpError(400, `未知待办操作：${action}`);
  } catch (err) {
    if (err instanceof TodoError) throw new HttpError(400, err.message);
    throw err;
  } finally {
    projects.release(project);
  }
}

function handleHealth(req, url, res, context) {
  let database = null;
  const probeRoot = url.searchParams.get('probeRoot');
  if (probeRoot) {
    const expectedToken = process.env.STARTNIGHT_HEALTH_CHECK_TOKEN;
    const actualToken = req.headers['x-startnight-health-token'];
    if (!expectedToken || actualToken !== expectedToken) {
      return sendJson(res, 403, {
        ok: false,
        name: 'StartNight',
        error: '健康探针未授权',
      });
    }
    try {
      const root = resolveRoot(probeRoot);
      const project = projects.acquire(root, { allowBootFailed: true });
      try {
        const integrity = project.db.prepare('PRAGMA integrity_check').all()
          .map((row) => Object.values(row)[0])
          .join(';');
        const schema = project.db.prepare(
          'SELECT COALESCE(MAX(version), 0) AS version FROM schema_migrations',
        ).get();
        database = {
          ok: integrity === 'ok',
          integrity,
          schemaVersion: Number(schema.version),
          root,
        };
      } finally {
        projects.release(project);
      }
    } catch (error) {
      database = { ok: false, error: error.message };
    }
  }
  const ok = database ? database.ok : true;
  return sendJson(res, ok ? 200 : 503, {
    ok,
    name: 'StartNight',
    version: APP_VERSION,
    schemaVersion: SCHEMA_VERSION,
    uptimeSec: Math.round(process.uptime()),
    providers: context.modelRouter.listProviders().map((provider) => ({
      name: provider.name,
      locality: provider.locality,
      configured: provider.configured,
    })),
    lan: Boolean(activeLan),
    ...(database ? { database } : {}),
  });
}

function handleJobsGet(url, res) {
  const root = resolveRoot(url.searchParams.get('root'));
  const project = projects.acquire(root);
  try {
    const status = url.searchParams.get('status');
    const jobs = createJobService({ db: project.db, projectId: project.projectId })
      .list({ status: status || null, limit: 200 });
    return sendJson(res, 200, { root, jobs });
  } finally {
    projects.release(project);
  }
}

async function handleJobsWrite(url, req, res) {
  const body = await readJson(req);
  const root = resolveRoot(body.root ?? url.searchParams.get('root'));
  const project = projects.acquire(root);
  try {
    const jobs = createJobService({ db: project.db, projectId: project.projectId });
    const action = String(body.action || '');
    if (action === 'enqueue') {
      const created = jobs.create({
        kind: String(body.kind || 'batch'),
        lane: String(body.lane || 'batch'),
        payload: body.payload || {},
        deps: Array.isArray(body.deps) ? body.deps : [],
        timeoutMs: Number(body.timeoutMs) || null,
        idempotencyKey: body.idempotencyKey ? String(body.idempotencyKey) : null,
      });
      return sendJson(res, 200, created);
    }
    const id = String(body.id || '');
    const options = body.expectedVersion != null
      ? { expectedVersion: Number(body.expectedVersion) }
      : {};
    if (action === 'pause') return sendJson(res, 200, { job: jobs.pause(id, options) });
    if (action === 'resume') return sendJson(res, 200, { job: jobs.resume(id, options) });
    if (action === 'retry') return sendJson(res, 200, { job: jobs.retry(id, options) });
    if (action === 'cancel') {
      const current = indexJobs.get(root);
      if (current?.dbId === id && current.state === 'running') {
        current.state = 'cancelled';
        current.finishedAt = Date.now();
        try {
          jobs.cancel(id);
        } catch {
          // best effort
        }
        try {
          await current.worker?.terminate();
        } catch {
          // worker may already be gone
        }
        current.worker = null;
        const release = current.releaseSlot;
        current.releaseSlot = null;
        release?.();
        closeJobDb(current);
        return sendJson(res, 200, { job: jobs.get(id) });
      }
      return sendJson(res, 200, { job: jobs.cancel(id) });
    }
    throw new HttpError(400, `未知任务操作：${action}`);
  } finally {
    projects.release(project);
  }
}

function handleAudit(url, res) {
  const root = resolveRoot(url.searchParams.get('root'));
  const project = projects.acquire(root, { allowBootFailed: true });
  try {
    return sendJson(res, 200, {
      root,
      ...exportAuditLog(project.db, project.projectId),
    });
  } finally {
    projects.release(project);
  }
}

function dockFor(project) {
  return createDockingService({
    db: project.db,
    projectId: project.projectId,
    invokeHandler: async ({ dock, capability, args }) => {
      if (!dock.endpoint || !/^https?:\/\//i.test(dock.endpoint)) {
        throw new DockError('DOCK_ENDPOINT', '该对接没有可调用的 HTTP 端点。');
      }
      const response = await fetch(dock.endpoint, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ capability, args }),
        signal: AbortSignal.timeout(30_000),
      });
      if (!response.ok) {
        throw new DockError('DOCK_REMOTE', `外部返回 HTTP ${response.status}`);
      }
      return response.json();
    },
  });
}

function handleDocksGet(url, res) {
  const root = resolveRoot(url.searchParams.get('root'));
  const project = projects.acquire(root);
  try {
    return sendJson(res, 200, { root, docks: dockFor(project).list() });
  } finally {
    projects.release(project);
  }
}

async function handleDocksWrite(url, req, res) {
  const body = await readJson(req);
  const root = resolveRoot(body.root ?? url.searchParams.get('root'));
  const project = projects.acquire(root);
  try {
    const docks = dockFor(project);
    const action = String(body.action || '');
    const dockId = body.dockId ? String(body.dockId) : null;
    if (action === 'register') {
      const dock = docks.register({
        kind: body.kind || 'tool',
        name: body.name,
        endpoint: body.endpoint || null,
        identity: body.identity || null,
        trust: body.trust || 'unverified',
        capabilities: body.capabilities || [],
        contract: body.contract || {},
      });
      new AuditLog({ db: project.db, projectId: project.projectId })
        .append('dock.register', { dockId: dock.id, kind: dock.kind, name: dock.name });
      return sendJson(res, 200, { dock });
    }
    if (action === 'verify') return sendJson(res, 200, { dock: docks.verify(dockId) });
    if (action === 'negotiate') {
      return sendJson(res, 200, {
        dock: docks.negotiate(dockId, { scopes: body.scopes || null }),
      });
    }
    if (action === 'authorize') {
      const authorized = docks.authorize(dockId, {
        scopes: body.scopes || null,
        ttlMs: Number(body.ttlMs) || undefined,
      });
      new AuditLog({ db: project.db, projectId: project.projectId })
        .append('dock.authorize', { dockId, scopes: authorized.dock.scopes });
      return sendJson(res, 200, authorized);
    }
    if (action === 'capabilities') {
      return sendJson(res, 200, docks.capabilities(dockId));
    }
    if (action === 'invoke') {
      const result = await docks.invoke(dockId, {
        capability: String(body.capability || ''),
        args: body.args || {},
        approvalId: body.approvalId || null,
        approvedEgress: body.approvedEgress === true,
      });
      new AuditLog({ db: project.db, projectId: project.projectId })
        .append('dock.invoke', { dockId, capability: body.capability, ok: result.ok });
      return sendJson(res, 200, result);
    }
    if (action === 'revoke') {
      const dock = docks.revoke(dockId);
      new AuditLog({ db: project.db, projectId: project.projectId })
        .append('dock.revoke', { dockId });
      return sendJson(res, 200, { dock });
    }
    if (action === 'close') {
      return sendJson(res, 200, { dock: docks.close(dockId, String(body.reason || 'closed')) });
    }
    throw new HttpError(400, `未知对接操作：${action}`);
  } catch (err) {
    if (err instanceof DockError) throw new HttpError(409, err.message);
    throw err;
  } finally {
    projects.release(project);
  }
}

async function handleTaskPlan(req, res) {
  const body = await readJson(req);
  const question = String(body.question ?? '').trim();
  if (!question) throw new HttpError(400, '任务描述不能为空。');
  try {
    const plan = createTaskPlan({
      question,
      adjustment: body.adjustment ? String(body.adjustment) : '',
      previousPlan: body.previousPlan ?? null,
      scope: body.scope ?? body.previousPlan?.scope ?? null,
    });
    return sendJson(res, 200, {
      plan,
      planHash: canonicalPlanHash(plan),
      scope: body.root ? path.basename(resolveRoot(body.root)) : null,
    });
  } catch (err) {
    throw new HttpError(400, err.message);
  }
}

async function handleTaskExecute(req, res) {
  const body = await readJson(req);
  if (!body.root) throw new HttpError(400, '执行 TaskPlan 需要项目 root。');
  const root = resolveRoot(body.root);
  const plan = body.plan;
  if (!plan) throw new HttpError(400, '缺少 TaskPlan。');
  const project = projects.acquire(root);
  try {
    const gateway = createToolGateway({
      db: project.db, projectId: project.projectId, root,
    });
    const knowledge = createKnowledgeService({
      db: project.db, projectId: project.projectId, root, gateway,
    });
    const fileDiscovery = createFileDiscoveryService({
      db: project.db, projectId: project.projectId, root,
    });
    const result = await executeTaskPlan({
      db: project.db,
      projectId: project.projectId,
      root,
      plan,
      planHash: body.planHash,
      confirmed: body.confirmed === true,
      knowledge,
      fileDiscovery,
      question: body.question || plan.goal,
    });
    return sendJson(res, 200, result);
  } catch (err) {
    if (err instanceof TaskExecutionError) throw new HttpError(err.status, err.message);
    throw err;
  } finally {
    projects.release(project);
  }
}

async function handleTaskContinuationPreview(req, res) {
  const body = await readJson(req);
  if (!body.root) throw new HttpError(400, '任务延续预览需要项目 root。');
  const root = resolveRoot(body.root);
  const project = projects.acquire(root);
  try {
    const preview = buildContinuationPreview({
      db: project.db,
      projectId: project.projectId,
      taskId: String(body.taskId || ''),
      previousRunId: body.previousRunId ? String(body.previousRunId) : null,
      includeBlocked: body.includeBlocked === true,
    });
    return sendJson(res, 200, { root, ...preview });
  } catch (err) {
    if (err instanceof TaskExecutionError) throw new HttpError(err.status, err.message);
    throw err;
  } finally {
    projects.release(project);
  }
}

async function handleTaskContinuationContinue(req, res) {
  const body = await readJson(req);
  if (!body.root) throw new HttpError(400, '任务延续需要项目 root。');
  const root = resolveRoot(body.root);
  const project = projects.acquire(root);
  try {
    const gateway = createToolGateway({
      db: project.db, projectId: project.projectId, root,
    });
    const knowledge = createKnowledgeService({
      db: project.db, projectId: project.projectId, root, gateway,
    });
    const fileDiscovery = createFileDiscoveryService({
      db: project.db, projectId: project.projectId, root,
    });
    const result = await continueTaskPlan({
      db: project.db,
      projectId: project.projectId,
      root,
      taskId: String(body.taskId || ''),
      previousRunId: String(body.previousRunId || ''),
      continuationHash: String(body.continuationHash || ''),
      confirmed: body.confirmed === true,
      includeBlocked: body.includeBlocked === true,
      knowledge,
      fileDiscovery,
      question: body.question ? String(body.question) : null,
    });
    return sendJson(res, 200, { root, ...result });
  } catch (err) {
    if (err instanceof TaskExecutionError) throw new HttpError(err.status, err.message);
    throw err;
  } finally {
    projects.release(project);
  }
}

function handleTasks(url, res) {
  const root = resolveRoot(url.searchParams.get('root'));
  const project = projects.acquire(root);
  try {
    const requested = Number(url.searchParams.get('limit'));
    const limit = Number.isFinite(requested) && requested > 0 ? Math.floor(requested) : 50;
    return sendJson(res, 200, {
      root,
      tasks: listTasks({ db: project.db, projectId: project.projectId, limit }),
    });
  } finally {
    projects.release(project);
  }
}

function handleTaskDetail(url, res) {
  const root = resolveRoot(url.searchParams.get('root'));
  const taskId = String(url.searchParams.get('taskId') || '');
  if (!taskId) throw new HttpError(400, '缺少 taskId。');
  const project = projects.acquire(root);
  try {
    return sendJson(res, 200, {
      root,
      ...getTaskDetail({ db: project.db, projectId: project.projectId, taskId }),
    });
  } catch (err) {
    if (err instanceof TaskExecutionError) throw new HttpError(err.status, err.message);
    throw err;
  } finally {
    projects.release(project);
  }
}

function isTaskReportShape(report) {
  return Boolean(
    report
    && typeof report === 'object'
    && report.summary
    && typeof report.summary.text === 'string'
    && Array.isArray(report.summary.evidenceIds)
    && ['unfinished', 'inconsistencies', 'budgetConflicts', 'risks', 'nextActions', 'missingEvidence', 'citations']
      .every((key) => Array.isArray(report[key])),
  );
}

function publicPolishResult(result, extra) {
  const { rawText, ...rest } = result;
  return { ...rest, ...extra };
}

async function handleTaskReportPolish(req, res, context) {
  const body = await readJson(req);
  if (body.confirmed !== true) {
    throw new HttpError(400, '润色报告需要显式确认。');
  }
  if (!isTaskReportShape(body.report)) {
    throw new HttpError(400, '缺少可润色的结构化报告。');
  }
  const report = body.report;
  const persistenceRequested = Boolean(body.root || body.runId);
  let persistence = null;
  if (persistenceRequested) {
    if (!body.root || !body.runId) {
      throw new HttpError(400, '持久化润色结果需要同时提供 root 和 runId。');
    }
    const root = resolveRoot(body.root);
    const runId = String(body.runId);
    const project = projects.acquire(root);
    try {
      const trace = getTrace(project.db, runId);
      if (!trace || trace.run.model !== 'task-executor') {
        throw new HttpError(404, '找不到对应的任务执行 Run。');
      }
      const base = trace.steps.find((step) => step.kind === 'task_deliverable')?.checkpoint;
      if (!base?.taskId || !base?.planHash) {
        throw new HttpError(409, '旧任务缺少完整报告状态，润色结果不可持久化。');
      }
      if (report.taskId !== base.taskId) {
        throw new HttpError(400, '润色报告不属于该任务。');
      }
      if (report.planHash && report.planHash !== base.planHash) {
        throw new HttpError(409, '润色报告的计划版本不一致。');
      }
      persistence = { root, runId };
    } finally {
      projects.release(project);
    }
  }

  let route;
  try {
    route = routeFor(body, context);
  } catch (err) {
    return sendJson(res, 200, {
      status: 'fallback',
      report,
      error: err.message || 'Provider 不可用。',
      usage: null,
      model: null,
      provider: null,
      profileId: null,
    });
  }
  try {
    const created = context.modelRouter.create(route, { resilient: false });
    const result = await polishTaskReport({
      report,
      provider: created.client,
      model: created.model,
    });
    if (persistence && result.status === 'polished') {
      const project = projects.acquire(persistence.root);
      try {
        persistPolishedReport({
          db: project.db,
          runId: persistence.runId,
          report: result.report,
          model: created.model,
          profileId: route.profileId ?? null,
        });
      } catch (err) {
        if (err instanceof TaskStateError) {
          return sendJson(res, 200, {
            status: 'fallback',
            report,
            error: `润色结果无法持久化：${err.message}`,
            usage: result.usage ?? null,
            model: created.model,
            provider: route.provider,
            profileId: route.profileId ?? null,
          });
        }
        throw err;
      } finally {
        projects.release(project);
      }
    }
    return sendJson(res, 200, publicPolishResult(result, {
      model: created.model,
      provider: route.provider,
      profileId: route.profileId ?? null,
    }));
  } catch (err) {
    return sendJson(res, 200, {
      status: 'fallback',
      report,
      error: err.message || '润色失败。',
      usage: null,
      model: route.model,
      provider: route.provider,
      profileId: route.profileId ?? null,
    });
  }
}

async function handleChangeProposals(url, req, res) {
  const body = req.method === 'POST' ? await readJson(req) : {};
  const root = resolveRoot(body.root ?? url.searchParams.get('root'));
  const project = projects.acquire(root);
  try {
    const service = createChangeProposalService({
      db: project.db,
      projectId: project.projectId,
      root,
    });
    if (req.method === 'GET') {
      const id = url.searchParams.get('id');
      if (id) {
        const proposal = service.get(id);
        if (!proposal) throw new HttpError(404, '找不到变更提案。');
        return sendJson(res, 200, { root, proposal });
      }
      return sendJson(res, 200, { root, proposals: service.list() });
    }

    const action = String(body.action || 'create');
    let proposal;
    if (action === 'create') {
      proposal = service.create({
        goal: body.goal,
        targetFile: body.targetFile || null,
      });
    } else if (action === 'review') {
      proposal = service.review(String(body.id || ''));
    } else if (action === 'approve') {
      proposal = service.approve(String(body.id || ''), { note: body.note });
    } else if (action === 'reject') {
      proposal = service.reject(String(body.id || ''), { note: body.note });
    } else {
      throw new HttpError(400, `未知变更提案操作：${action}`);
    }
    return sendJson(res, 200, { root, proposal });
  } catch (err) {
    if (err instanceof ChangeProposalError) throw new HttpError(400, err.message);
    throw err;
  } finally {
    projects.release(project);
  }
}

async function handleChangeProposalCandidates(url, req, res, context) {
  const body = req.method === 'POST' ? await readJson(req) : {};
  const root = resolveRoot(body.root ?? url.searchParams.get('root'));
  const project = projects.acquire(root);
  try {
    const service = createCandidateDiffService({
      db: project.db,
      projectId: project.projectId,
      root,
    });
    if (req.method === 'GET') {
      const id = url.searchParams.get('id');
      if (id) {
        const candidate = service.get(id);
        if (!candidate) throw new HttpError(404, '找不到候选 Diff。');
        return sendJson(res, 200, { root, candidate });
      }
      const proposalId = url.searchParams.get('proposalId');
      if (!proposalId) throw new HttpError(400, '缺少 proposalId。');
      return sendJson(res, 200, {
        root,
        candidates: service.list(proposalId),
      });
    }

    const proposalId = String(body.proposalId || body.id || '');
    if (!proposalId) throw new HttpError(400, '缺少 proposalId。');

    let requestCount = 0;
    const baseFetch = context.modelRouter.fetchImpl || fetch;
    const countedFetch = (...args) => {
      if (requestCount >= 1) {
        throw new CandidateGenerationError(
          'SECOND_REQUEST_BLOCKED',
          '候选生成只允许一次 Provider 请求，已阻止第二次请求。',
        );
      }
      requestCount += 1;
      return baseFetch(...args);
    };
    const route = routeFor(body, context);
    const created = context.modelRouter.create(route, {
      fetchImpl: countedFetch,
      resilient: false,
    });
    const provider = createModelCandidateProvider({
      client: created.client,
      route,
      getRequestCount: () => requestCount,
    });
    const candidate = await service.generate(proposalId, {
      provider,
      runBaseline: body.runBaseline !== false,
    });
    return sendJson(res, 200, {
      root,
      candidate,
      generation: provider.lastGeneration,
      requestCount,
    });
  } catch (err) {
    if (err instanceof CandidateDiffError) throw new HttpError(400, err.message);
    if (err instanceof CandidateGenerationError) throw new HttpError(400, err.message);
    throw err;
  } finally {
    projects.release(project);
  }
}

async function handleChangeProposalSandbox(url, req, res, context) {
  const body = req.method === 'POST' ? await readJson(req) : {};
  const root = resolveRoot(body.root ?? url.searchParams.get('root'));
  const project = projects.acquire(root);
  try {
    const candidateId = String(body.candidateId || url.searchParams.get('candidateId') || '');
    if (!candidateId) throw new HttpError(400, '缺少 candidateId。');
    const factory = context.sandboxValidationFactory || createSandboxValidationService;
    const service = factory({
      db: project.db,
      projectId: project.projectId,
      root,
    });
    const result = await service.validate(candidateId);
    const { logs, reportMarkdown, ...bodyResult } = result;
    return sendJson(res, 200, {
      root,
      result: {
        ...bodyResult,
        reportMarkdown,
        logFiles: (logs ?? []).map((entry) => ({
          name: entry.name,
          truncated: Boolean(entry.truncated),
          tail: String(entry.content ?? '').slice(-4000),
        })),
      },
    });
  } catch (err) {
    if (err instanceof SandboxValidationError) throw new HttpError(400, err.message);
    throw err;
  } finally {
    projects.release(project);
  }
}

async function handleProviderConfig(url, req, res, context) {
  const body = await readJson(req);
  try {
    const action = String(body.action || 'save');
    let result;
    if (action === 'save') result = context.providerConfig.save(body.profile || body);
    else if (action === 'remove') result = context.providerConfig.remove(String(body.id || ''));
    else if (action === 'default') result = context.providerConfig.setDefault(String(body.id || ''));
    else throw new HttpError(400, `未知 Provider 配置操作：${action}`);
    return sendJson(res, 200, { ok: true, ...result, ...context.providerConfig.list() });
  } catch (err) {
    if (err instanceof ProviderConfigError) throw new HttpError(400, err.message);
    throw err;
  }
}

function handleCollectionsGet(url, res) {
  const root = resolveRoot(url.searchParams.get('root'));
  const project = projects.acquire(root);
  try {
    const knowledge = createKnowledgeService({
      db: project.db,
      projectId: project.projectId,
      root,
    });
    return sendJson(res, 200, {
      root,
      collections: knowledge.collections(),
      stats: knowledge.stats(),
    });
  } finally {
    projects.release(project);
  }
}

async function handleCollectionsWrite(url, req, res) {
  const body = await readJson(req);
  const root = resolveRoot(body.root ?? url.searchParams.get('root'));
  const project = projects.acquire(root);
  try {
    const knowledge = createKnowledgeService({
      db: project.db,
      projectId: project.projectId,
      root,
    });
    const collection = knowledge.createCollection({
      name: body.name,
      kind: body.kind || 'personal',
      sensitivity: body.sensitivity || 'L1',
      folder: undefined,
      root: body.folder || null,
    });
    return sendJson(res, 200, { collection });
  } catch (err) {
    if (err.name === 'KnowledgeError') throw new HttpError(400, err.message);
    throw err;
  } finally {
    projects.release(project);
  }
}

async function handleCollectionsIndex(url, req, res) {
  const body = await readJson(req);
  const root = resolveRoot(body.root ?? url.searchParams.get('root'));
  const collectionId = String(body.collectionId || '');
  if (!collectionId) throw new HttpError(400, '缺少 collectionId。');
  const project = projects.acquire(root);
  try {
    const knowledge = createKnowledgeService({
      db: project.db,
      projectId: project.projectId,
      root,
    });
    const stats = await project.lanes.run('index', () => knowledge.indexCollection(collectionId));
    return sendJson(res, 200, { root, collectionId, stats });
  } catch (err) {
    if (err.name === 'KnowledgeError') throw new HttpError(400, err.message);
    throw err;
  } finally {
    projects.release(project);
  }
}

async function handleAgentRun(url, req, res, context) {
  const body = await readJson(req);
  const root = resolveRoot(body.root ?? url.searchParams.get('root'));
  const question = String(body.question ?? '').trim();
  if (!question) throw new HttpError(400, '问题不能为空。');
  let route;
  try {
    route = routeFor(body, context);
  } catch (err) {
    if (err instanceof RouterError) throw new HttpError(400, err.message);
    throw err;
  }
  const { client: provider, model } = context.modelRouter.create(route);
  const project = projects.acquire(root);
  try {
    const indexing = ensureIndexed({
      db: project.db,
      projectId: project.projectId,
      root,
    });
    if (indexing && indexing.state === 'running') {
      return sendJson(res, 202, {
        pending: true,
        message: '项目正在建立索引，完成后会自动重试。',
        job: publicJob(indexing),
      });
    }
    const gateway = createToolGateway({
      db: project.db,
      projectId: project.projectId,
      root,
    });
    const knowledge = createKnowledgeService({
      db: project.db,
      projectId: project.projectId,
      root,
      gateway,
    });
    const memoryService = createMemoryService({
      db: project.db,
      projectId: project.projectId,
    });
    const bus = createMessageBus({
      db: project.db,
      projectId: project.projectId,
    });
    bus.relayPending();
    const result = await project.lanes.run('interaction', () => runMultiAgent({
      db: project.db,
      projectId: project.projectId,
      question,
      provider,
      model,
      knowledge,
      memoryService,
      messageBus: bus,
      systemRules: readRules(root),
      collections: Array.isArray(body.collections) ? body.collections : null,
      budgetLimits: body.budget && typeof body.budget === 'object' ? body.budget : {},
      signal: null,
    }));
    return sendJson(res, 200, { ...result, model });
  } finally {
    projects.release(project);
  }
}

function handleAgentTrace(url, res) {
  const root = resolveRoot(url.searchParams.get('root'));
  const runId = url.searchParams.get('runId');
  if (!runId) throw new HttpError(400, '缺少 runId。');
  const project = projects.acquire(root);
  try {
    const replay = replayAgentRun(project.db, runId);
    if (!replay.messages.length) throw new HttpError(404, '找不到多 Agent 运行。');
    const agentRun = project.db.prepare(
      'SELECT * FROM agent_runs WHERE id = ? AND project_id = ?',
    ).get(runId, project.projectId);
    return sendJson(res, 200, {
      root,
      replay: redactStructuredSecrets(replay),
      agentRun: redactStructuredSecrets(agentRun),
    });
  } finally {
    projects.release(project);
  }
}

function handleSyncExport(url, res) {
  const root = resolveRoot(url.searchParams.get('root'));
  const requested = url.searchParams.get('projectId');
  const project = projects.acquire(root);
  try {
    if (requested && requested !== project.projectId) {
      throw new HttpError(400, '只能导出当前打开的项目。');
    }
    const type = url.searchParams.get('type');
    const id = url.searchParams.get('id');
    new AuditLog({ db: project.db, projectId: project.projectId }).append('sync.export', {
      type: type || null,
      id: id || null,
      recentDays: Number(url.searchParams.get('recentDays')) || null,
    });
    return sendJson(res, 200, exportProjectSync({
      db: project.db,
      projectId: project.projectId,
      root,
      recentDays: Number(url.searchParams.get('recentDays')) || null,
      entity: type && id ? { type, id } : null,
      deviceId: url.searchParams.get('deviceId') || null,
    }));
  } catch (err) {
    if (err instanceof SyncError) throw new HttpError(400, err.message);
    throw err;
  } finally {
    projects.release(project);
  }
}

async function handleSyncImport(url, req, res) {
  const body = await readJson(req);
  const root = resolveRoot(body.root ?? url.searchParams.get('root'));
  let packageData = body.package ?? body.data;
  if (packageData?.kind === 'startnight.sync.encrypted') {
    try {
      packageData = decryptSyncPackage(packageData, body.passphrase);
    } catch (err) {
      if (err instanceof SyncError) throw new HttpError(400, err.message);
      throw err;
    }
  }
  const project = projects.acquire(root);
  try {
    const result = importProjectSync({
      db: project.db,
      projectId: project.projectId,
      root,
      packageData,
      policy: body.policy === 'remote-wins' ? 'remote-wins' : 'conflict',
      deviceId: body.deviceId ? String(body.deviceId) : null,
      resurrect: body.resurrect === true,
    });
    new AuditLog({ db: project.db, projectId: project.projectId }).append('sync.import', {
      conflicts: result.conflicts,
      tombstoneSkipped: result.tombstoneSkipped,
    });
    if (result.conflicts > 0) {
      new AuditLog({ db: project.db, projectId: project.projectId }).append('sync.conflict', {
        conflicts: result.conflicts,
      });
    }
    const after = exportProjectSync({
      db: project.db,
      projectId: project.projectId,
      root,
    });
    return sendJson(res, 200, {
      ok: true,
      root,
      ...result,
      digest: after.digest,
      counts: after.counts,
    });
  } catch (err) {
    if (err instanceof SyncError) throw new HttpError(400, err.message);
    throw err;
  } finally {
    projects.release(project);
  }
}

function handleEvents(url, res) {
  const root = resolveRoot(url.searchParams.get('root'));
  const runId = url.searchParams.get('runId');
  const project = projects.acquire(root);
  try {
    const bus = createMessageBus({
      db: project.db,
      projectId: project.projectId,
    });
    bus.relayPending();
    const events = bus.replay({
      runId: runId || null,
      limit: Math.min(Math.max(Number(url.searchParams.get('limit')) || 200, 1), 500),
    });
    return sendJson(res, 200, { root, runId: runId || null, events });
  } finally {
    projects.release(project);
  }
}

function handleSession(url, res) {
  const root = resolveRoot(url.searchParams.get('root'));
  const project = projects.acquire(root);
  try {
    const session = createSessionService({
      db: project.db,
      projectId: project.projectId,
    });
    const runs = session.recent({
      limit: Number(url.searchParams.get('limit') || 10),
      since: Number(url.searchParams.get('since') || 0),
    });
    return sendJson(res, 200, {
      root,
      runs,
      clarifications: session.pendingClarifications(),
      total: session.count(),
    });
  } finally {
    projects.release(project);
  }
}

function handleProjectsRecent(url, res) {
  return sendJson(res, 200, loadProjectHistory());
}

async function handleProjectsRecentWrite(url, req, res) {
  const body = await readJson(req);
  const action = String(body.action || 'record');
  try {
    if (action === 'remove') {
      if (!body.root) throw new HttpError(400, '缺少项目目录。');
      return sendJson(res, 200, removeRecentProject(body.root));
    }
    if (!body.root) throw new HttpError(400, '缺少项目目录。');
    const entry = recordProjectOpen(body.root, body.name);
    return sendJson(res, 200, { ...loadProjectHistory(), recorded: entry });
  } catch (err) {
    if (err instanceof HttpError) throw err;
    throw new HttpError(400, err.message);
  }
}

async function handleSessionOpen(url, req, res) {
  const body = await readJson(req);
  const root = resolveRoot(body.root ?? url.searchParams.get('root'));
  const relPath = String(body.path ?? '').trim();
  if (!relPath) throw new HttpError(400, '缺少文件路径。');
  const sessionId = body.sessionId ? String(body.sessionId).slice(0, 200) : null;
  const project = projects.acquire(root);
  try {
    const lastOpened = pendingDisambiguations.recordOpen(project.projectId, sessionId, {
      path: relPath,
      format: path.extname(relPath).replace(/^\./, '') || null,
      via: 'ui',
    });
    return sendJson(res, 200, { ok: true, lastOpened });
  } finally {
    projects.release(project);
  }
}

function handleTrace(url, res) {
  const root = resolveRoot(url.searchParams.get('root'));
  const runId = url.searchParams.get('runId');
  if (!runId) throw new HttpError(400, '缺少 runId。');
  const project = projects.acquire(root);
  try {
    const trace = getTrace(project.db, runId);
    if (!trace) throw new HttpError(404, '找不到这次运行。');
    return sendJson(res, 200, trace);
  } finally {
    projects.release(project);
  }
}

function editErrorToHttp(err) {
  if (err?.name === 'ExecutionApprovalError') {
    const map = {
      APPROVAL_NOT_FOUND: 404,
      APPROVAL_ARGUMENT_INVALID: 400,
      APPROVAL_TOKEN: 403,
      APPROVAL_IDENTITY: 403,
      APPROVAL_DEVICE: 409,
      APPROVAL_KIND: 409,
      APPROVAL_BINDING: 409,
      APPROVAL_STALE: 409,
      APPROVAL_USED: 409,
      APPROVAL_REVOKED: 410,
      APPROVAL_EXPIRED: 410,
      TRANSACTION_NOT_FOUND: 404,
      TRANSACTION_NOT_VERIFIED: 409,
      TRANSACTION_ALREADY_SAVED: 409,
      NO_ACCEPTED_OPERATIONS: 409,
      PROPOSAL_STATE: 409,
    };
    return new HttpError(map[err.code] ?? 422, err.message);
  }
  if (err instanceof ReviewAcceptanceError) {
    const map = {
      PROPOSAL_NOT_FOUND: 404,
      ACCEPTANCE_NOT_FOUND: 404,
      REVIEWER_REQUIRED: 400,
      DEVICE_INVALID: 400,
      PROPOSAL_REQUIRED: 400,
      ACCEPTANCE_REQUIRED: 400,
      ACCEPTANCE_SUPERSEDED: 409,
      ACCEPTANCE_BINDING: 409,
      ACCEPTANCE_HASH_MISMATCH: 409,
      ACCEPTANCE_OPERATIONS_MISMATCH: 409,
      PROPOSAL_STATE: 409,
    };
    return new HttpError(map[err.code] ?? 422, err.message);
  }
  if (!(err instanceof EditError)) return err;
  const map = {
    PROPOSAL_NOT_FOUND: 404,
    TRANSACTION_NOT_FOUND: 404,
    PROPOSAL_TAMPERED: 409,
    PROPOSAL_STATE: 409,
    PROPOSAL_REJECTED: 409,
    PROPOSAL_EXPIRED: 409,
    OPERATION_NOT_FOUND: 404,
    OPERATION_INVALID: 400,
    OPERATION_BEFORE_MISMATCH: 409,
    OPERATION_OVERLAP: 409,
    OPERATION_STALE: 409,
    OPERATIONS_REQUIRED: 400,
    RATIONALE_REQUIRED: 400,
    MODEL_UPDATE_INVALID: 422,
    MODEL_UPDATE_EMPTY: 422,
    MODEL_UPDATE_TOO_LARGE: 422,
    MODEL_UPDATE_NOT_FOUND: 409,
    MODEL_UPDATE_AMBIGUOUS: 409,
    NO_ACCEPTED_OPERATIONS: 409,
    VERSION_CONFLICT: 409,
    SESSION_STALE: 409,
    EXTERNAL_CHANGE: 409,
    EDIT_ARGS: 400,
    UNSUPPORTED_FORMAT: 422,
    TRANSACTION_NOT_VERIFIED: 409,
    TRANSACTION_STATE: 409,
    WORKING_MISSING: 409,
    WORKING_CHANGED: 409,
    IDEMPOTENCY_CONFLICT: 409,
  };
  return new HttpError(map[err.code] ?? 422, err.message);
}

function editServiceFor(root, project) {
  return createEditService({
    db: project.db,
    projectId: project.projectId,
    root,
  });
}

/**
 * C2.4/API convergence: the production Apply/Save path. The service is wired
 * to the durable approval ledger and ToolGateway, so legacy unapproved
 * execution helpers are not reachable from HTTP.
 */
function protectedEditServiceFor(root, project) {
  const services = executionServicesRegistry.get(root, project);
  return {
    edit: services.editService,
    reviews: services.reviewAcceptanceService,
    approvals: services.approvalIssuer,
    gateway: services.gateway,
    executionControl: services.executionControl,
    sessionLifecycle: services.sessionLifecycle,
    docs: services.docs,
    services,
  };
}

function runRecovery(root, project) {
  const { edit, gateway } = protectedEditServiceFor(root, project);
  return createRecoveryService({
    db: project.db,
    projectId: project.projectId,
    root,
    editService: edit,
    toolGateway: gateway,
  }).recover();
}

async function handleRecoveryRun(url, req, res) {
  const body = await readJson(req);
  const root = resolveRoot(body.root ?? url.searchParams.get('root'));
  const project = projects.acquire(root);
  try {
    const result = await project.writes.interactive(() => runRecovery(root, project));
    return sendJson(res, 200, { root, ...result });
  } catch (err) {
    throw editErrorToHttp(err);
  } finally {
    projects.release(project);
  }
}

async function handleProposalGenerate(url, req, res, context) {
  const body = await readJson(req);
  const root = resolveRoot(body.root ?? url.searchParams.get('root'));
  const instruction = String(body.instruction ?? '').trim();
  if (!instruction) throw new HttpError(400, '缺少修改指令。');
  const project = projects.acquire(root);
  try {
    const edit = editServiceFor(root, project);
    const session = edit.docs.read(body.sessionId);
    if (session.stale) throw new EditError('SESSION_STALE', '文档版本已变化，请重新打开后再生成提案。');
    if (!session.format.isText || session.content == null) {
      throw new EditError('UNSUPPORTED_FORMAT', 'M4 只对文本文件生成编辑提案。');
    }
    const selection = body.selection && Number.isInteger(body.selection.start)
      ? {
        start: body.selection.start,
        end: body.selection.end,
        text: session.content.slice(body.selection.start, body.selection.end),
      }
      : null;
    const route = routeFor(body, context);
    const { client } = context.modelRouter.create(route);
    const system = [
      '你是 StartNight 的文档编辑助手。',
      '只返回一个 JSON 对象，不要 Markdown 代码围栏，不要解释 JSON 之外的内容。',
      '格式：{"rationale":"修改理由","edits":[{"find":"原文中精确存在的一段","replace":"替换文本","reason":"此项理由"}]}。',
      'find 必须逐字出现在给定选区或文件中；不要编造原文；不要输出整篇文件；尽量少改。',
    ].join('\n');
    const user = [
      `文件：${session.document.relPath}`,
      `基础版本：${session.baseVersion.id}`,
      selection
        ? `当前选区（必须优先在选区内修改）：\n${selection.text}`
        : '当前没有选区，可修改全文中的明确片段。',
      `用户指令：${instruction}`,
      '文件内容：',
      session.content.slice(0, 120_000),
    ].join('\n\n');
    let parsed = null;
    let lastParseError = null;
    for (let attempt = 0; attempt < 3; attempt += 1) {
      const generated = await client.generate({
        question: instruction,
        evidence: [],
        prompt: { system, user },
      });
      try {
        parsed = operationsFromModelResponse(generated.text, session.content, { selection });
        break;
      } catch (error) {
        lastParseError = error;
        if (!(error instanceof EditError) || !['MODEL_UPDATE_INVALID', 'MODEL_UPDATE_EMPTY'].includes(error.code)) {
          throw error;
        }
      }
    }
    if (!parsed) {
      throw lastParseError ?? new EditError('MODEL_UPDATE_INVALID', '模型没有返回可用的修改方案。');
    }
    const proposal = await project.writes.interactive(() => edit.createProposal({
      sessionId: body.sessionId,
      taskId: body.taskId ?? null,
      workPackageId: body.workPackageId ?? null,
      operations: parsed.operations,
      rationale: parsed.rationale,
      evidenceRefs: body.evidenceRefs ?? [],
      verificationPlan: body.verificationPlan ?? null,
      createdBy: 'agent',
    }));
    return sendJson(res, 200, { root, proposal });
  } catch (err) {
    if (err instanceof EditError) throw editErrorToHttp(err);
    if (err instanceof RouterError) throw new HttpError(400, err.message);
    throw err;
  } finally {
    projects.release(project);
  }
}

async function handleProposalCreate(url, req, res) {
  const body = await readJson(req);
  const root = resolveRoot(body.root ?? url.searchParams.get('root'));
  const project = projects.acquire(root);
  try {
    const result = await project.writes.interactive(() => editServiceFor(root, project).createProposal(body));
    return sendJson(res, 200, { root, proposal: result });
  } catch (err) {
    throw editErrorToHttp(err);
  } finally {
    projects.release(project);
  }
}

function handleProposalGet(url, res) {
  const root = resolveRoot(url.searchParams.get('root'));
  const project = projects.acquire(root);
  try {
    const result = editServiceFor(root, project).getProposal(url.searchParams.get('proposalId'));
    return sendJson(res, 200, { root, proposal: result });
  } catch (err) {
    throw editErrorToHttp(err);
  } finally {
    projects.release(project);
  }
}

async function handleCandidateApply(url, req, res, context) {
  const body = await readJson(req);
  const root = resolveRoot(body.root ?? url.searchParams.get('root'));
  const candidateId = String(body.candidateId || '');
  if (!candidateId) throw new HttpError(400, '缺少 candidateId。');
  const project = projects.acquire(root);
  try {
    const sandboxFactory = context.sandboxValidationFactory || createSandboxValidationService;
    const sandbox = sandboxFactory({
      db: project.db,
      projectId: project.projectId,
      root,
    });
    const sandboxResult = await sandbox.validate(candidateId);
    if (sandboxResult.status !== 'PASS') {
      return sendJson(res, 409, {
        error: '候选未通过沙箱验证，不能 Apply。',
        code: 'SANDBOX_NOT_PASSED',
        sandbox: {
          status: sandboxResult.status,
          candidateId: sandboxResult.candidateId,
          staticChecks: sandboxResult.staticChecks,
          targetedTests: sandboxResult.targetedTests,
          regressionTests: sandboxResult.regressionTests,
          error: sandboxResult.error,
        },
      });
    }
    const services = protectedEditServiceFor(root, project);
    const applyService = createCandidateApplyService({
      db: project.db,
      projectId: project.projectId,
      root,
      docs: services.docs,
      edit: services.edit,
      reviews: services.reviews,
      approvals: services.approvals,
    });
    const result = await project.writes.interactive(() => applyService.apply(candidateId, {
      sandboxResult,
      identity: context.hostIdentity.identity,
      deviceId: context.hostIdentity.deviceId,
    }));
    return sendJson(res, 200, { root, ...result });
  } catch (err) {
    if (err instanceof CandidateApplyError) {
      const status = err.code === 'CANDIDATE_NOT_FOUND'
        ? 404
        : ['IDENTITY_REQUIRED', 'PATH_ESCAPE'].includes(err.code) ? 400 : 409;
      throw new HttpError(status, err.message);
    }
    if (err?.name === 'EditError') throw editErrorToHttp(err);
    if (err?.name === 'DocumentError') throw documentErrorToHttp(err);
    throw err;
  } finally {
    projects.release(project);
  }
}

async function handleCandidateSave(url, req, res, context) {
  const body = await readJson(req);
  const root = resolveRoot(body.root ?? url.searchParams.get('root'));
  const transactionId = String(body.transactionId || '');
  if (!transactionId) throw new HttpError(400, '缺少 transactionId。');
  const project = projects.acquire(root);
  try {
    const row = project.db.prepare(`
      SELECT t.*, p.run_id FROM edit_transactions t
      JOIN edit_proposals p ON p.id = t.proposal_id
      WHERE t.id = ?
    `).get(transactionId);
    if (!row) throw new HttpError(404, '编辑事务不存在。');
    const candidateMatch = String(row.run_id ?? '').match(/^candidate:(.+)$/);
    if (!candidateMatch) {
      throw new HttpError(400, '该事务不是候选 Apply 产生，不能通过候选保存接口保存。');
    }
    const candidateId = candidateMatch[1];
    const candidateRow = project.db.prepare(`
      SELECT status FROM change_proposal_candidates
      WHERE id = ? AND project_id = ?
    `).get(candidateId, project.projectId);
    if (!candidateRow || candidateRow.status !== 'validated') {
      return sendJson(res, 409, {
        error: `候选状态不是 validated，不能 Save。`,
        code: 'CANDIDATE_NOT_VALIDATED',
        candidateStatus: candidateRow?.status ?? 'missing',
      });
    }
    const sandboxFactory = context.sandboxValidationFactory || createSandboxValidationService;
    const sandbox = sandboxFactory({
      db: project.db,
      projectId: project.projectId,
      root,
    });
    const gate = await sandbox.validate(candidateId, { fullSuite: true });
    if (gate.status !== 'PASS') {
      return sendJson(res, 409, {
        error: '候选未通过保存前全量回归，不能 Save。',
        code: 'FULL_SUITE_NOT_PASSED',
        fullSuite: gate.fullSuite,
        targetedTests: gate.targetedTests,
        regressionTests: gate.regressionTests,
        errorDetail: gate.error,
      });
    }
    const services = protectedEditServiceFor(root, project);
    const applyService = createCandidateApplyService({
      db: project.db,
      projectId: project.projectId,
      root,
      docs: services.docs,
      edit: services.edit,
      reviews: services.reviews,
      approvals: services.approvals,
    });
    const result = await project.writes.interactive(() => applyService.save(transactionId, {
      identity: context.hostIdentity.identity,
      deviceId: context.hostIdentity.deviceId,
    }));
    return sendJson(res, 200, { root, ...result, fullSuiteGate: gate.fullSuite });
  } catch (err) {
    if (err instanceof CandidateApplyError) throw new HttpError(409, err.message);
    if (err?.name === 'EditError') throw editErrorToHttp(err);
    if (err?.name === 'DocumentError') throw documentErrorToHttp(err);
    throw err;
  } finally {
    projects.release(project);
  }
}

async function handleCandidateRollback(url, req, res, context) {
  const body = await readJson(req);
  const root = resolveRoot(body.root ?? url.searchParams.get('root'));
  const transactionId = String(body.transactionId || '');
  if (!transactionId) throw new HttpError(400, '缺少 transactionId。');
  const project = projects.acquire(root);
  try {
    const services = protectedEditServiceFor(root, project);
    const applyService = createCandidateApplyService({
      db: project.db,
      projectId: project.projectId,
      root,
      docs: services.docs,
      edit: services.edit,
      reviews: services.reviews,
      approvals: services.approvals,
      gateway: services.gateway,
    });
    const result = await project.writes.interactive(() => applyService.rollback(transactionId, {
      identity: context.hostIdentity.identity,
      deviceId: context.hostIdentity.deviceId,
    }));
    return sendJson(res, 200, { root, ...result });
  } catch (err) {
    if (err instanceof CandidateApplyError) {
      const status = err.code === 'TRANSACTION_NOT_FOUND' ? 404 : 409;
      throw new HttpError(status, err.message);
    }
    if (err?.name === 'EditError') throw editErrorToHttp(err);
    if (err?.name === 'DocumentError') throw documentErrorToHttp(err);
    throw err;
  } finally {
    projects.release(project);
  }
}

async function handleProposalReview(url, req, res, context) {
  const body = await readJson(req);
  const root = resolveRoot(body.root ?? url.searchParams.get('root'));
  const project = projects.acquire(root);
  try {
    const outcome = await project.writes.interactive(() => runInTransaction(project.db, () => {
      const { edit, reviews } = protectedEditServiceFor(root, project);
      const proposal = edit.review(body.proposalId, {
        decisions: body.decisions || [],
        // C1: reviewer identity comes from the trusted host, never the body.
        reviewer: context.hostIdentity.identity,
      });
      const reviewAcceptance = reviews.capture({
        proposalId: body.proposalId,
        reviewerIdentity: context.hostIdentity.identity,
        deviceId: context.hostIdentity.deviceId,
      });
      return { proposal, reviewAcceptance };
    }));
    return sendJson(res, 200, { root, ...outcome });
  } catch (err) {
    throw editErrorToHttp(err);
  } finally {
    projects.release(project);
  }
}

async function handleProposalApply(url, req, res, context) {
  const body = await readJson(req);
  const root = resolveRoot(body.root ?? url.searchParams.get('root'));
  const approvalId = String(body.approvalId ?? '');
  const approvalToken = String(body.approvalToken ?? '');
  if (!approvalId || !approvalToken) {
    throw new HttpError(428, 'Apply 需要有效的 Apply Approval。');
  }
  const project = projects.acquire(root);
  try {
    const result = await project.writes.interactive(
      () => protectedEditServiceFor(root, project).edit.applyWithApproval(body.proposalId, {
        approvalId,
        token: approvalToken,
        identity: context.hostIdentity.identity,
        deviceId: context.hostIdentity.deviceId,
        idempotencyKey: body.idempotencyKey ?? null,
        // C1: appliedBy is host metadata, not caller-supplied input.
        appliedBy: context.hostIdentity.identity,
      }),
    );
    return sendJson(res, 200, { root, ...result });
  } catch (err) {
    throw editErrorToHttp(err);
  } finally {
    projects.release(project);
  }
}

async function handleProposalApplyApproval(url, req, res, context) {
  const body = await readJson(req);
  const root = resolveRoot(body.root ?? url.searchParams.get('root'));
  const proposalId = String(body.proposalId ?? '');
  if (!proposalId) throw new HttpError(400, '缺少 proposalId。');
  const project = projects.acquire(root);
  try {
    const outcome = await project.writes.interactive(() => runInTransaction(project.db, () => {
      const { reviews, approvals } = protectedEditServiceFor(root, project);
      const acceptance = reviews.capture({
        proposalId,
        reviewerIdentity: context.hostIdentity.identity,
        deviceId: context.hostIdentity.deviceId,
      });
      const approval = approvals.issueApplyApproval({
        proposalId,
        acceptanceId: acceptance.id,
        identity: context.hostIdentity.identity,
        deviceId: context.hostIdentity.deviceId,
      });
      return {
        acceptanceId: acceptance.id,
        approvalId: approval.id,
        approvalToken: approval.token,
        expiresAt: approval.expiresAt,
      };
    }));
    return sendJson(res, 200, { root, ...outcome });
  } catch (err) {
    throw editErrorToHttp(err);
  } finally {
    projects.release(project);
  }
}

function handleEditTransactionGet(url, res) {
  const root = resolveRoot(url.searchParams.get('root'));
  const project = projects.acquire(root);
  try {
    const row = project.db.prepare('SELECT * FROM edit_transactions WHERE id = ?').get(url.searchParams.get('transactionId'));
    if (!row) throw new EditError('TRANSACTION_NOT_FOUND', '编辑事务不存在。');
    return sendJson(res, 200, { root, transaction: row });
  } catch (err) {
    throw editErrorToHttp(err);
  } finally {
    projects.release(project);
  }
}

async function handleEditVerify(url, req, res) {
  const body = await readJson(req);
  const root = resolveRoot(body.root ?? url.searchParams.get('root'));
  const project = projects.acquire(root);
  try {
    try {
      protectedEditServiceFor(root, project).executionControl.assertExecutionAllowed({
        action: 'document.verify',
      });
    } catch (error) {
      throw asControlHttpError(error);
    }
    const result = await project.writes.interactive(
      () => editServiceFor(root, project).verify(body.transactionId, { verifiedBy: body.verifiedBy || 'verifier' }),
    );
    return sendJson(res, 200, { root, ...result });
  } catch (err) {
    throw editErrorToHttp(err);
  } finally {
    projects.release(project);
  }
}

function assertNonCandidateSave(project, transactionId) {
  const row = project.db.prepare(`
    SELECT p.run_id FROM edit_transactions t
    JOIN edit_proposals p ON p.id = t.proposal_id
    WHERE t.id = ?
  `).get(String(transactionId ?? ''));
  if (String(row?.run_id ?? '').startsWith('candidate:')) {
    throw new HttpError(
      409,
      '候选事务必须通过 /api/change-proposals/save 的全量回归门禁保存。',
    );
  }
}

async function handleEditSave(url, req, res, context) {
  const body = await readJson(req);
  const root = resolveRoot(body.root ?? url.searchParams.get('root'));
  const approvalId = String(body.approvalId ?? '');
  const approvalToken = String(body.approvalToken ?? '');
  if (!approvalId || !approvalToken) {
    throw new HttpError(428, 'Save 需要有效的 Save Approval。');
  }
  const project = projects.acquire(root);
  try {
    assertNonCandidateSave(project, body.transactionId);
    const result = await project.writes.interactive(
      () => protectedEditServiceFor(root, project).edit.saveWithApproval(body.transactionId, {
        approvalId,
        token: approvalToken,
        identity: context.hostIdentity.identity,
        deviceId: context.hostIdentity.deviceId,
        sessionId: body.sessionId || null,
      }),
    );
    return sendJson(res, 200, { root, ...result });
  } catch (err) {
    throw editErrorToHttp(err);
  } finally {
    projects.release(project);
  }
}

async function handleEditSaveApproval(url, req, res, context) {
  const body = await readJson(req);
  const root = resolveRoot(body.root ?? url.searchParams.get('root'));
  const transactionId = String(body.transactionId ?? '');
  if (!transactionId) throw new HttpError(400, '缺少 transactionId。');
  const project = projects.acquire(root);
  try {
    assertNonCandidateSave(project, transactionId);
    const approval = await project.writes.interactive(() => runInTransaction(project.db, () => {
      const { approvals } = protectedEditServiceFor(root, project);
      return approvals.issueSaveApproval({
        transactionId,
        identity: context.hostIdentity.identity,
        deviceId: context.hostIdentity.deviceId,
      });
    }));
    return sendJson(res, 200, {
      root,
      approvalId: approval.id,
      approvalToken: approval.token,
      expiresAt: approval.expiresAt,
    });
  } catch (err) {
    throw editErrorToHttp(err);
  } finally {
    projects.release(project);
  }
}

function documentErrorToHttp(err) {
  if (!(err instanceof DocumentError)) return err;
  const map = {
    DOCUMENT_NOT_FOUND: 404,
    SESSION_NOT_FOUND: 404,
    VERSION_NOT_FOUND: 404,
    DOCUMENT_READ_ONLY: 403,
    SYMLINK_DOCUMENT: 403,
    PATH_OUTSIDE_WORKSPACE: 403,
    ABSOLUTE_PATH: 400,
    BAD_PATH: 400,
    NOT_A_FILE: 400,
    DOCUMENT_TOO_LARGE: 413,
    SNAPSHOT_TOO_LARGE: 413,
    SESSION_STALE: 409,
    VERSION_CONFLICT: 409,
    EXTERNAL_CHANGE: 409,
    UNDO_EMPTY: 409,
    REDO_EMPTY: 409,
    UNDO_UNAVAILABLE: 409,
    SAVE_FAILED: 500,
    SAVE_RECOVERY_FAILED: 500,
    PATH_IN_USE: 409,
    REBIND_CONTENT_MISMATCH: 409,
    SESSION_CLOSED: 409,
  };
  return new HttpError(map[err.code] ?? 422, err.message);
}

function documentServiceFor(root, project) {
  return createDocumentService({
    db: project.db,
    projectId: project.projectId,
    root,
  });
}

async function handleDocumentOpen(url, req, res) {
  const body = await readJson(req);
  const root = resolveRoot(body.root ?? url.searchParams.get('root'));
  const relPath = body.file ?? body.path ?? url.searchParams.get('file');
  const mode = body.mode === 'edit' ? 'edit' : 'read';
  const project = projects.acquire(root);
  try {
    const result = await project.writes.interactive(() => documentServiceFor(root, project).open({ relPath, mode }));
    return sendJson(res, 200, { root, ...result });
  } catch (err) {
    throw documentErrorToHttp(err);
  } finally {
    projects.release(project);
  }
}

async function handleDocumentSave(url, req, res) {
  const body = await readJson(req);
  const root = resolveRoot(body.root ?? url.searchParams.get('root'));
  const project = projects.acquire(root);
  try {
    // Manual editor saves are host writes, but they must still stop when the
    // project is Kill-blocked or its boot recovery failed.
    try {
      protectedEditServiceFor(root, project).executionControl.assertExecutionAllowed({
        action: 'document.manual-save',
      });
    } catch (error) {
      throw asControlHttpError(error);
    }
    const result = await project.writes.interactive(
      () => documentServiceFor(root, project).save({
        sessionId: body.sessionId,
        content: body.content,
        expectedVersionId: body.expectedVersionId ?? null,
        expectedHash: body.expectedHash ?? null,
      }),
    );
    return sendJson(res, 200, { root, ...result });
  } catch (err) {
    throw documentErrorToHttp(err);
  } finally {
    projects.release(project);
  }
}

async function handleDocumentUndo(url, req, res) {
  const body = await readJson(req);
  const root = resolveRoot(body.root ?? url.searchParams.get('root'));
  const project = projects.acquire(root);
  try {
    const result = await project.writes.interactive(
      () => documentServiceFor(root, project).undo(body.sessionId),
    );
    return sendJson(res, 200, { root, ...result });
  } catch (err) {
    throw documentErrorToHttp(err);
  } finally {
    projects.release(project);
  }
}

async function handleDocumentRedo(url, req, res) {
  const body = await readJson(req);
  const root = resolveRoot(body.root ?? url.searchParams.get('root'));
  const project = projects.acquire(root);
  try {
    const result = await project.writes.interactive(
      () => documentServiceFor(root, project).redo(body.sessionId),
    );
    return sendJson(res, 200, { root, ...result });
  } catch (err) {
    throw documentErrorToHttp(err);
  } finally {
    projects.release(project);
  }
}

function handleDocumentRead(url, res) {
  const root = resolveRoot(url.searchParams.get('root'));
  const sessionId = url.searchParams.get('sessionId');
  const project = projects.acquire(root);
  try {
    const result = documentServiceFor(root, project).read(sessionId);
    return sendJson(res, 200, { root, ...result });
  } catch (err) {
    throw documentErrorToHttp(err);
  } finally {
    projects.release(project);
  }
}

function handleDocumentVersions(url, res) {
  const root = resolveRoot(url.searchParams.get('root'));
  const documentId = url.searchParams.get('documentId');
  const project = projects.acquire(root);
  try {
    const versions = documentServiceFor(root, project).versions(documentId);
    return sendJson(res, 200, { root, documentId, versions });
  } catch (err) {
    throw documentErrorToHttp(err);
  } finally {
    projects.release(project);
  }
}

async function handleDocumentSnapshot(url, req, res) {
  const body = await readJson(req);
  const root = resolveRoot(body.root ?? url.searchParams.get('root'));
  const project = projects.acquire(root);
  try {
    const version = await project.writes.interactive(
      () => documentServiceFor(root, project).snapshot(body.sessionId),
    );
    return sendJson(res, 200, { root, version });
  } catch (err) {
    throw documentErrorToHttp(err);
  } finally {
    projects.release(project);
  }
}

async function handleDocumentClose(url, req, res) {
  const body = await readJson(req);
  const root = resolveRoot(body.root ?? url.searchParams.get('root'));
  const project = projects.acquire(root);
  try {
    const result = await project.writes.interactive(
      () => documentServiceFor(root, project).close(body.sessionId),
    );
    return sendJson(res, 200, { root, ...result });
  } catch (err) {
    throw documentErrorToHttp(err);
  } finally {
    projects.release(project);
  }
}

async function handleDocumentRebind(url, req, res) {
  const body = await readJson(req);
  const root = resolveRoot(body.root ?? url.searchParams.get('root'));
  const project = projects.acquire(root);
  try {
    const document = await project.writes.interactive(
      () => documentServiceFor(root, project).rebindPath(body.documentId, body.file),
    );
    return sendJson(res, 200, { root, document });
  } catch (err) {
    throw documentErrorToHttp(err);
  } finally {
    projects.release(project);
  }
}

async function handleFile(url, res) {
  const root = resolveRoot(url.searchParams.get('root'));
  const relPath = url.searchParams.get('file');
  if (!relPath) throw new HttpError(400, '缺少文件路径。');
  const requestedExt = path.extname(relPath).toLowerCase();
  const plainReadable = ['.md', '.markdown', '.mdx', '.txt', '.log', '.json', '.jsonc', '.pdf'];
  if (!isIndexable(requestedExt) && !plainReadable.includes(requestedExt)) {
    throw new HttpError(
      415,
      `当前不支持读取 ${requestedExt || '该'} 格式（UNSUPPORTED_FORMAT）。文件仍在项目树中，可查看未索引原因。`,
    );
  }

  const project = projects.acquire(root);
  try {
    const gateway = createToolGateway({
      db: project.db,
      projectId: project.projectId,
      root,
      maxReadBytes: 4 * 1024 * 1024,
      maxPdfBytes: 50 * 1024 * 1024,
    });
    const knowledge = createKnowledgeService({
      db: project.db,
      projectId: project.projectId,
      root,
      gateway,
    });

    let document;
    try {
      document = await knowledge.readDocument(relPath, {
        collectionId: url.searchParams.get('collectionId') || null,
      });
    } catch (err) {
      throw toolErrorToHttp(err);
    }

    if (relPath.toLowerCase().endsWith('.doc')) {
      try {
        const parsed = await parseLegacyDoc(document.buffer);
        return sendJson(res, 200, {
          file: relPath,
          type: 'text',
          size: document.size,
          mtime: document.mtime,
          hash: hashBuffer(document.buffer),
          content: parsed.text,
          extracted: true,
          legacyDoc: true,
          warnings: parsed.warnings,
        });
      } catch (err) {
        throw new HttpError(400, `DOC 解析失败：${err.message}`);
      }
    }
    if (relPath.toLowerCase().endsWith('.docx')) {
      try {
        const parsed = parseDocx(document.buffer);
        return sendJson(res, 200, {
          file: relPath,
          type: 'docx',
          size: document.size,
          mtime: document.mtime,
          hash: hashBuffer(document.buffer),
          status: parsed.status,
          blocks: parsed.blocks,
          warnings: parsed.warnings,
          meta: parsed.meta,
        });
      } catch (err) {
        throw new HttpError(400, `DOCX 解析失败：${err.message}`);
      }
    }
    if (relPath.toLowerCase().endsWith('.xlsx')) {
      try {
        const parsed = parseXlsx(document.buffer);
        return sendJson(res, 200, {
          file: relPath,
          type: 'table',
          size: document.size,
          mtime: document.mtime,
          hash: hashBuffer(document.buffer),
          status: parsed.status,
          content: parsed.csv,
          sheet: parsed.sheets[0] || null,
          sheets: parsed.sheets,
          worksheets: parsed.worksheets,
          rows: parsed.rows,
          warnings: parsed.warnings,
          meta: parsed.meta,
        });
      } catch (err) {
        throw new HttpError(400, `XLSX 解析失败：${err.message}`);
      }
    }
    if (relPath.toLowerCase().endsWith('.pptx')) {
      try {
        const parsed = parsePptx(document.buffer);
        return sendJson(res, 200, {
          file: relPath,
          type: 'pptx',
          size: document.size,
          mtime: document.mtime,
          hash: hashBuffer(document.buffer),
          status: parsed.status,
          slides: parsed.slides,
          slideCount: parsed.slideCount,
          warnings: parsed.warnings,
          meta: parsed.meta,
        });
      } catch (err) {
        throw new HttpError(400, `PPTX 解析失败：${err.message}`);
      }
    }
    const unsupportedExt = unsupportedOfficeBinary(relPath);
    if (unsupportedExt) {
      throw new HttpError(
        415,
        `${unsupportedExt} 是未支持的 Office 二进制格式（UNSUPPORTED_FORMAT）；不会按 UTF-8 文本读取。`,
      );
    }
    if (looksLikeZip(document.buffer)) {
      throw new HttpError(415, '文件是未支持的 ZIP/Office 二进制容器；不会按 UTF-8 文本读取。');
    }
    if (document.pages) {
      return sendJson(res, 200, {
        file: relPath,
        type: 'pdf',
        pages: document.pages,
        size: document.size,
        mtime: document.mtime,
      });
    }
    return sendJson(res, 200, {
      file: relPath,
      type: 'text',
      size: document.size,
      mtime: document.mtime,
      hash: hashBuffer(document.buffer),
      content: document.buffer.toString('utf8'),
    });
  } finally {
    projects.release(project);
  }
}

function handleTools(url, res) {
  const root = resolveRoot(url.searchParams.get('root'));
  const project = projects.acquire(root);
  try {
    const gateway = createToolGateway({
      db: project.db,
      projectId: project.projectId,
      root,
    });
    return sendJson(res, 200, {
      root,
      tools: gateway.listTools(),
      calls: gateway.listCalls(20),
      defaults: {
        workspaceRead: 'allow',
        fileWrite: 'ask',
        network: 'deny',
        taint: 'untrusted-content',
      },
    });
  } finally {
    projects.release(project);
  }
}

async function handleModels(url, res) {
  try {
    const models = await listOllamaModels();
    return sendJson(res, 200, { models });
  } catch (err) {
    return sendJson(res, 200, { models: [], error: err.message });
  }
}

const STATIC_FILES = new Map([
  ['/', ['index.html', 'text/html; charset=utf-8']],
  ['/legacy', ['index.html', 'text/html; charset=utf-8']],
  ['/legacy/', ['index.html', 'text/html; charset=utf-8']],
  ['/index.html', ['index.html', 'text/html; charset=utf-8']],
  ['/app.js', ['app.js', 'text/javascript; charset=utf-8']],
  ['/styles.css', ['styles.css', 'text/css; charset=utf-8']],
  ['/favicon.svg', ['favicon.svg', 'image/svg+xml']],
]);

const ASSET_TYPES = {
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.woff2': 'font/woff2',
  '.map': 'application/json; charset=utf-8',
};

function serveReact(pathname, res) {
  if (pathname === '/' || pathname === '/react' || pathname === '/react/') {
    const file = path.join(REACT_DIR, 'index.html');
    if (!existsSync(file)) return false;
    const body = readFileSync(file);
    res.writeHead(200, {
      'content-type': 'text/html; charset=utf-8',
      'content-length': body.length,
      'cache-control': 'no-store',
    });
    res.end(body);
    return true;
  }
  if (!pathname.startsWith('/react/assets/')) return false;
  const relative = pathname.slice('/react/'.length);
  const absolute = path.resolve(REACT_DIR, relative);
  const prefix = REACT_DIR.endsWith(path.sep) ? REACT_DIR : `${REACT_DIR}${path.sep}`;
  if (!absolute.startsWith(prefix) || !existsSync(absolute)) return false;
  const body = readFileSync(absolute);
  res.writeHead(200, {
    'content-type': ASSET_TYPES[path.extname(absolute).toLowerCase()] || 'application/octet-stream',
    'content-length': body.length,
    'cache-control': 'no-store',
  });
  res.end(body);
  return true;
}

function serveStatic(pathname, res) {
  const entry = STATIC_FILES.get(pathname);
  if (!entry) return false;
  const [fileName, contentType] = entry;
  const body = readFileSync(path.join(WEB_DIR, fileName));
  res.writeHead(200, {
    'content-type': contentType,
    'content-length': body.length,
    'cache-control': 'no-store',
  });
  res.end(body);
  return true;
}

async function route(req, res, context) {
  const url = new URL(req.url, `http://${req.headers.host || '127.0.0.1'}`);

  if (req.method === 'GET' && url.pathname === '/api/status') {
    return handleStatus(url, res, context);
  }
  if (req.method === 'GET' && url.pathname === '/api/models') {
    return handleModels(url, res);
  }
  if (req.method === 'GET' && url.pathname === '/api/rules') {
    return handleRulesRead(url, res);
  }
  if (req.method === 'POST' && url.pathname === '/api/rules') {
    return handleRulesWrite(url, req, res);
  }
  if (req.method === 'GET' && url.pathname === '/api/memory/export') {
    return handleMemoryExport(url, res);
  }
  if (req.method === 'GET' && url.pathname === '/api/memory') {
    return handleMemoryList(url, res);
  }
  if (req.method === 'POST' && url.pathname === '/api/memory') {
    return handleMemoryWrite(url, req, res);
  }
  if (req.method === 'GET' && url.pathname === '/api/ownership') {
    return handleOwnershipGet(url, res);
  }
  if (req.method === 'POST' && url.pathname === '/api/ownership') {
    return handleOwnershipWrite(url, req, res);
  }
  if (req.method === 'POST' && url.pathname === '/api/handoff/export') {
    return handleHandoffExport(url, req, res);
  }
  if (req.method === 'POST' && url.pathname === '/api/sync/transfer/start') {
    return handleSyncTransferStart(url, req, res);
  }
  if (req.method === 'POST' && url.pathname === '/api/sync/transfer/chunk') {
    return handleSyncTransferChunk(url, req, res);
  }
  if (req.method === 'GET' && url.pathname === '/api/sync/transfer/status') {
    return handleSyncTransferStatus(url, res);
  }
  if (req.method === 'POST' && url.pathname === '/api/sync/transfer/complete') {
    return handleSyncTransferComplete(url, req, res);
  }
  if (req.method === 'POST' && url.pathname === '/api/sync/encrypt') {
    return handleSyncEncrypt(url, req, res);
  }
  if (req.method === 'POST' && url.pathname === '/api/sync/tombstone') {
    return handleSyncTombstone(url, req, res);
  }
  if (req.method === 'POST' && url.pathname === '/api/sync/device/revoke') {
    return handleSyncDevice(url, req, res);
  }
  if (req.method === 'GET' && url.pathname === '/api/sync/manifest') {
    return handleSyncManifest(url, res);
  }
  if (req.method === 'POST' && url.pathname === '/api/sync/restore') {
    return handleSyncRestore(url, req, res);
  }
  if (req.method === 'GET' && url.pathname === '/api/sync/conflicts') {
    return handleSyncConflicts(url, res);
  }
  if (req.method === 'GET' && url.pathname === '/api/health') {
    return handleHealth(req, url, res, context);
  }
  if (req.method === 'GET' && url.pathname === '/api/todos') {
    return handleTodosGet(url, res);
  }
  if (req.method === 'POST' && url.pathname === '/api/todos') {
    return handleTodosWrite(url, req, res);
  }
  if (req.method === 'GET' && url.pathname === '/api/world/objects') {
    return handleWorldObjects(url, res);
  }
  if (req.method === 'GET' && url.pathname === '/api/world/object') {
    return handleWorldObject(url, res);
  }
  if (req.method === 'GET' && url.pathname === '/api/environment/capabilities') {
    return handleEnvironmentCapabilities(res);
  }
  if (req.method === 'POST' && url.pathname === '/api/environment/observe') {
    return handleEnvironmentObserve(req, res);
  }
  if (req.method === 'POST' && url.pathname === '/api/environment/pick') {
    return handleEnvironmentPick(req, res);
  }
  if (req.method === 'POST' && url.pathname === '/api/environment/intent') {
    return handleEnvironmentIntent(req, res, context);
  }
  if (req.method === 'POST' && url.pathname === '/api/environment/propose') {
    return handleEnvironmentPropose(req, res, context);
  }
  if (req.method === 'POST' && url.pathname === '/api/environment/apply') {
    return handleEnvironmentApply(req, res);
  }
  if (req.method === 'POST' && url.pathname === '/api/environment/rollback') {
    return handleEnvironmentRollback(req, res);
  }
  if (req.method === 'GET' && url.pathname === '/api/jobs') {
    return handleJobsGet(url, res);
  }
  if (req.method === 'POST' && url.pathname === '/api/jobs') {
    return handleJobsWrite(url, req, res);
  }
  if (req.method === 'GET' && url.pathname === '/api/evolution') {
    return handleEvolutionGet(url, res);
  }
  if (req.method === 'POST' && url.pathname === '/api/evolution') {
    return handleEvolutionWrite(url, req, res);
  }
  if (req.method === 'GET' && url.pathname === '/api/lan') {
    return handleLanInfo(url, req, res);
  }
  if (req.method === 'GET' && url.pathname === '/api/lan/ping') {
    return handleLanPing(url, req, res);
  }
  if (req.method === 'GET' && url.pathname === '/api/export/markdown') {
    return handleExportMarkdown(url, res);
  }
  if (req.method === 'POST' && url.pathname === '/api/recovery/run') {
    return handleRecoveryRun(url, req, res);
  }
  if (req.method === 'GET' && url.pathname === '/api/audit') {
    return handleAudit(url, res);
  }
  if (req.method === 'POST' && url.pathname === '/api/project/import/git') {
    return handleProjectGitImport(url, req, res);
  }
  if (req.method === 'POST' && url.pathname === '/api/project/command') {
    return handleProjectCommand(url, req, res);
  }
  if (req.method === 'POST' && url.pathname === '/api/agent-tools/run/cancel') {
    return handleAgentToolRunCancel(url, req, res, context);
  }
  if (req.method === 'POST' && url.pathname === '/api/agent-tools/run') {
    return handleAgentToolRun(url, req, res, context);
  }
  if (req.method === 'GET' && url.pathname === '/api/agent-tools/run') {
    return handleAgentToolRunGet(url, res, context);
  }
  if (req.method === 'POST' && url.pathname === '/api/agent-tools/workflow/settle') {
    return handleAgentToolWorkflowSettle(url, req, res, context);
  }
  if (req.method === 'POST' && url.pathname === '/api/agent-tools/run/accept') {
    return handleAgentRunAccept(url, req, res, context);
  }
  if (req.method === 'GET' && url.pathname === '/api/agent-tools/run/accept') {
    return handleAgentRunAcceptGet(url, res, context);
  }
  if (req.method === 'GET' && url.pathname === '/api/agent-tools/wait') {
    return handleAgentToolWaitGet(url, res, context);
  }
  if (req.method === 'POST' && url.pathname === '/api/agent-tools/wait/approve') {
    return handleAgentToolApprove(url, req, res, context);
  }
  if (req.method === 'POST' && url.pathname === '/api/agent-tools/wait/deny') {
    return handleAgentToolDeny(url, req, res, context);
  }
  if (req.method === 'GET' && url.pathname === '/api/execution-control') {
    return handleExecutionControlGet(url, res);
  }
  if (req.method === 'POST' && url.pathname === '/api/execution-control/kill') {
    return handleExecutionControlKill(url, req, res);
  }
  if (req.method === 'POST' && url.pathname === '/api/execution-control/unblock') {
    return handleExecutionControlUnblock(url, req, res);
  }
  if (req.method === 'POST' && url.pathname === '/api/execution-control/retry-boot') {
    return handleExecutionControlRetryBoot(url, req, res);
  }
  if (req.method === 'POST' && url.pathname === '/api/kill') {
    return handleKill(req, res);
  }
  if (req.method === 'POST' && url.pathname === '/api/agents/run') {
    return handleAgentRun(url, req, res, context);
  }
  if (req.method === 'GET' && url.pathname === '/api/agents/trace') {
    return handleAgentTrace(url, res);
  }
  if (req.method === 'GET' && url.pathname === '/api/docks') {
    return handleDocksGet(url, res);
  }
  if (req.method === 'POST' && url.pathname === '/api/docks') {
    return handleDocksWrite(url, req, res);
  }
  if (req.method === 'GET' && url.pathname === '/api/collections') {
    return handleCollectionsGet(url, res);
  }
  if (req.method === 'POST' && url.pathname === '/api/collections') {
    return handleCollectionsWrite(url, req, res);
  }
  if (req.method === 'POST' && url.pathname === '/api/collections/index') {
    return handleCollectionsIndex(url, req, res);
  }
  if (req.method === 'GET' && url.pathname === '/api/sync/export') {
    return handleSyncExport(url, res);
  }
  if (req.method === 'POST' && url.pathname === '/api/sync/import') {
    return handleSyncImport(url, req, res);
  }
  if (req.method === 'POST' && url.pathname === '/api/resume') {
    return handleResume(url, req, res, context);
  }
  if (req.method === 'GET' && url.pathname === '/api/observability') {
    return handleObservability(url, res);
  }
  if (req.method === 'GET' && url.pathname === '/api/events') {
    return handleEvents(url, res);
  }
  if (req.method === 'GET' && url.pathname === '/api/projects/recent') {
    return handleProjectsRecent(url, res);
  }
  if (req.method === 'POST' && url.pathname === '/api/projects/recent') {
    return handleProjectsRecentWrite(url, req, res);
  }
  if (req.method === 'GET' && url.pathname === '/api/session') {
    return handleSession(url, res);
  }
  if (req.method === 'POST' && url.pathname === '/api/session/open') {
    return handleSessionOpen(url, req, res);
  }
  if (req.method === 'GET' && url.pathname === '/api/trace') {
    return handleTrace(url, res);
  }
  if (req.method === 'GET' && url.pathname === '/api/file') {
    return handleFile(url, res);
  }
  if (req.method === 'POST' && url.pathname === '/api/documents/proposals/generate') {
    return handleProposalGenerate(url, req, res, context);
  }
  if (req.method === 'POST' && url.pathname === '/api/documents/proposals') {
    return handleProposalCreate(url, req, res);
  }
  if (req.method === 'GET' && url.pathname === '/api/documents/proposals') {
    return handleProposalGet(url, res);
  }
  if (req.method === 'POST' && url.pathname === '/api/documents/proposals/review') {
    return handleProposalReview(url, req, res, context);
  }
  if (req.method === 'POST' && url.pathname === '/api/documents/proposals/apply') {
    return handleProposalApply(url, req, res, context);
  }
  if (req.method === 'POST' && url.pathname === '/api/documents/proposals/apply-approval') {
    return handleProposalApplyApproval(url, req, res, context);
  }
  if (req.method === 'GET' && url.pathname === '/api/documents/edit-transactions') {
    return handleEditTransactionGet(url, res);
  }
  if (req.method === 'POST' && url.pathname === '/api/documents/edit-transactions/verify') {
    return handleEditVerify(url, req, res);
  }
  if (req.method === 'POST' && url.pathname === '/api/documents/edit-transactions/save') {
    return handleEditSave(url, req, res, context);
  }
  if (req.method === 'POST' && url.pathname === '/api/documents/edit-transactions/save-approval') {
    return handleEditSaveApproval(url, req, res, context);
  }
  if (req.method === 'POST' && url.pathname === '/api/documents/open') {
    return handleDocumentOpen(url, req, res);
  }
  if (req.method === 'POST' && url.pathname === '/api/documents/save') {
    return handleDocumentSave(url, req, res);
  }
  if (req.method === 'POST' && url.pathname === '/api/documents/undo') {
    return handleDocumentUndo(url, req, res);
  }
  if (req.method === 'POST' && url.pathname === '/api/documents/redo') {
    return handleDocumentRedo(url, req, res);
  }
  if (req.method === 'GET' && url.pathname === '/api/documents/read') {
    return handleDocumentRead(url, res);
  }
  if (req.method === 'GET' && url.pathname === '/api/documents/versions') {
    return handleDocumentVersions(url, res);
  }
  if (req.method === 'POST' && url.pathname === '/api/documents/snapshot') {
    return handleDocumentSnapshot(url, req, res);
  }
  if (req.method === 'POST' && url.pathname === '/api/documents/close') {
    return handleDocumentClose(url, req, res);
  }
  if (req.method === 'POST' && url.pathname === '/api/documents/rebind') {
    return handleDocumentRebind(url, req, res);
  }
  if (req.method === 'POST' && url.pathname === '/api/task-plan') {
    return handleTaskPlan(req, res);
  }
  if (req.method === 'POST' && url.pathname === '/api/task-execute') {
    return handleTaskExecute(req, res);
  }
  if (req.method === 'POST' && url.pathname === '/api/task-continuation/preview') {
    return handleTaskContinuationPreview(req, res);
  }
  if (req.method === 'POST' && url.pathname === '/api/task-continuation/continue') {
    return handleTaskContinuationContinue(req, res);
  }
  if (req.method === 'GET' && url.pathname === '/api/tasks') {
    return handleTasks(url, res);
  }
  if (req.method === 'GET' && url.pathname === '/api/task') {
    return handleTaskDetail(url, res);
  }
  if (req.method === 'POST' && url.pathname === '/api/task-report/polish') {
    return handleTaskReportPolish(req, res, context);
  }
  if (req.method === 'GET' && url.pathname === '/api/change-proposals/candidates') {
    return handleChangeProposalCandidates(url, req, res);
  }
  if (req.method === 'POST' && url.pathname === '/api/change-proposals/candidates') {
    return handleChangeProposalCandidates(url, req, res, context);
  }
  if (req.method === 'POST' && url.pathname === '/api/change-proposals/sandbox') {
    return handleChangeProposalSandbox(url, req, res, context);
  }
  if (req.method === 'POST' && url.pathname === '/api/change-proposals/apply') {
    return handleCandidateApply(url, req, res, context);
  }
  if (req.method === 'POST' && url.pathname === '/api/change-proposals/save') {
    return handleCandidateSave(url, req, res, context);
  }
  if (req.method === 'POST' && url.pathname === '/api/change-proposals/rollback') {
    return handleCandidateRollback(url, req, res, context);
  }
  if (req.method === 'GET' && url.pathname === '/api/change-proposals') {
    return handleChangeProposals(url, req, res);
  }
  if (req.method === 'POST' && url.pathname === '/api/change-proposals') {
    return handleChangeProposals(url, req, res);
  }
  if (req.method === 'GET' && url.pathname === '/api/providers') {
    return sendJson(res, 200, {
      ...context.modelRouter.listProfiles(),
      providers: context.modelRouter.listProviders(),
    });
  }
  if (req.method === 'GET' && url.pathname === '/api/providers/config') {
    return sendJson(res, 200, context.modelRouter.listProfiles());
  }
  if (req.method === 'POST' && url.pathname === '/api/providers/config') {
    return handleProviderConfig(url, req, res, context);
  }
  if (req.method === 'GET' && url.pathname === '/api/tools') {
    return handleTools(url, res);
  }
  if (req.method === 'GET' && url.pathname === '/api/search') {
    return handleSearch(url, res);
  }
  if (req.method === 'GET' && url.pathname === '/api/export') {
    return handleExport(url, res);
  }
  if (req.method === 'POST' && url.pathname === '/api/backup') {
    return handleBackupCreate(url, req, res);
  }
  if (req.method === 'GET' && url.pathname === '/api/backup/verify') {
    return handleBackupVerify(url, res);
  }
  if (req.method === 'POST' && url.pathname === '/api/backup/restore') {
    return handleBackupRestore(url, req, res);
  }
  if (req.method === 'POST' && url.pathname === '/api/import') {
    return handleImport(url, req, res);
  }
  if (req.method === 'POST' && url.pathname === '/api/index') {
    return handleIndex(url, req, res, context);
  }
  if (req.method === 'GET' && url.pathname === '/api/index/status') {
    return handleIndexStatus(url, res, context);
  }
  if (req.method === 'POST' && url.pathname === '/api/index/cancel') {
    return handleIndexCancel(url, req, res);
  }
  if (req.method === 'POST' && url.pathname === '/api/chat/stream') {
    return handleChatStream(req, res, context);
  }
  if (req.method === 'POST' && url.pathname === '/api/ask') {
    return handleAsk(url, req, res, context);
  }
  if (req.method === 'POST' && url.pathname === '/api/ask/stream') {
    return handleAskStream(url, req, res, context);
  }
  if (req.method === 'GET' && serveReact(url.pathname, res)) {
    return undefined;
  }
  if (req.method === 'GET' && serveStatic(url.pathname, res)) {
    return undefined;
  }
  throw new HttpError(404, 'Not found');
}

export function createServer({
  watch = false,
  watchDebounceMs = 1200,
  lanToken = null,
  hostIdentity = createHostIdentity(),
  agentToolProviderFactory = null,
  providerServices = null,
  sandboxValidationFactory = null,
} = {}) {
  const { providerConfig, modelRouter } = providerServices || createProviderServices();
  const context = {
    watch,
    watchDebounceMs,
    hostIdentity,
    agentToolProviderFactory,
    providerConfig,
    modelRouter,
    sandboxValidationFactory,
    watchers: new Map(),
  };
  const handle = (req, res) => {
    route(req, res, context).catch((err) => {
      const bootBlocked = err?.code === 'PROJECT_BOOT_RECOVERY_FAILED';
      const status = bootBlocked ? 503 : (err instanceof HttpError ? err.status : 500);
      if (status >= 500 && !bootBlocked) console.error(err);
      if (res.headersSent) {
        res.end();
        return;
      }
      sendJson(res, status, {
        error: err.message,
        ...(err?.code ? { code: err.code } : {}),
      });
    });
  };
  const server = http.createServer(handle);
  let lanServer = null;
  if (lanToken) {
    lanServer = http.createServer((req, res) => {
      const pathname = new URL(req.url, 'http://lan.local').pathname;
      if (!LAN_ALLOWED_PREFIXES.some((prefix) => pathname.startsWith(prefix))) {
        return sendJson(res, 403, { error: '局域网只开放同步接口。' });
      }
      if (!verifyLanToken(lanToken, extractLanToken(req))) {
        return sendJson(res, 401, { error: '局域网令牌无效或缺失。' });
      }
      req.__startnightLan = true;
      return handle(req, res);
    });
    server.lanServer = lanServer;
    server.on('close', () => {
      try {
        lanServer.close();
      } catch {
        // already closed
      }
    });
  }
  server.on('close', () => {
    for (const watcher of context.watchers.values()) watcher.close();
    context.watchers.clear();
    // Shared project handles are kept warm between requests. Closing the
    // server releases the ones that are no longer in use.
    projects.closeIdle();
  });

  let shuttingDown = false;
  server.shutdown = async () => {
    if (shuttingDown) return;
    shuttingDown = true;
    for (const controller of activeControllers) {
      try {
        controller.abort();
      } catch {
        // already aborted
      }
    }
    activeControllers.clear();
    for (const job of indexJobs.values()) {
      if (job.state !== 'running') continue;
      job.state = 'cancelled';
      job.finishedAt = Date.now();
      try {
        await job.worker?.terminate();
      } catch {
        // already exited
      }
      job.worker = null;
      const release = job.releaseSlot;
      job.releaseSlot = null;
      release?.();
      closeJobDb(job);
    }
    await Promise.allSettled([
      new Promise((resolve) => server.close(resolve)),
      ...(server.lanServer
        ? [new Promise((resolve) => {
          try {
            server.lanServer.close(resolve);
          } catch {
            resolve();
          }
        })]
        : []),
    ]);
    executionServicesRegistry.closeAll();
    projects.closeAll();
  };

  activeLan = lanToken ? { token: lanToken, port: null, urls: [] } : null;
  return server;
}

export function startServer({
  port = DEFAULT_PORT,
  root = process.cwd(),
  watch = true,
  lan = false,
  lanTokenFile = undefined,
  hostIdentity = createHostIdentity(),
  processInstanceId = null,
  singleInstanceOwned = false,
  agentToolProviderFactory = null,
  agentToolHooksFactory = null,
  secretBackend = null,
  migrateLegacy = false,
} = {}) {
  if (processInstanceId && !singleInstanceOwned) {
    const error = new Error('启动服务器前必须已取得单实例所有权。');
    error.code = 'SINGLE_INSTANCE_REQUIRED';
    return Promise.reject(error);
  }
  let providerServices;
  try {
    providerServices = createProviderServices({ secretBackend, migrateLegacy });
  } catch (error) {
    return Promise.reject(error);
  }
  defaultProjectRoot = path.resolve(root);
  serverProcessInstanceId = processInstanceId;
  executionServicesRegistry.closeAll();
  executionServicesRegistry = new ProjectExecutionServicesRegistry({
    processInstanceId,
    identity: hostIdentity.identity,
    deviceId: hostIdentity.deviceId,
    agentToolHooksFactory,
    experienceLearningSchedulerFactory,
  });
  if (processInstanceId) {
    projects = createProjectStore({ processInstanceId, singleInstanceOwned });
  }
  const lanToken = lan ? loadOrCreateLanToken(
    lanTokenFile ? { filePath: lanTokenFile } : undefined,
  ) : null;
  if (processInstanceId) {
    try {
      // Startup recovery for the default project must finish before the server
      // starts accepting requests. Boot-failed projects remain diagnostic-only.
      projects.ensure(defaultProjectRoot);
    } catch (error) {
      return Promise.reject(error);
    }
  }

  // Recover completed Runs whose immutable Episode write failed before any
  // subsequent user task is needed. Provider credentials are intentionally not
  // loaded at startup; the durable Learning Job stays queued until an
  // authorized request supplies the current provider.
  let recoveryProject = null;
  try {
    recoveryProject = projects.acquire(defaultProjectRoot);
    const recoveryServices = executionServicesRegistry.get(defaultProjectRoot, recoveryProject);
    recoverPendingExperienceEpisodes({
      project: recoveryProject,
      episodeRecorder: recoveryServices.episodeRecorder,
      rootWorkflowService: recoveryServices.rootWorkflowService,
      schedule: (request) => {
        const learningProject = projects.acquire(defaultProjectRoot);
        try {
          return scheduleExperienceLearning({
            project: learningProject,
            releaseProject: () => projects.release(learningProject),
            provider: null,
            model: null,
            ...request,
          });
        } catch (error) {
          projects.release(learningProject);
          throw error;
        }
      },
    });
  } catch (error) {
    console.warn('Startup Episode recovery deferred:', error?.message ?? String(error));
  } finally {
    if (recoveryProject) projects.release(recoveryProject);
  }

  let server;
  try {
    server = createServer({
      watch,
      lanToken,
      hostIdentity,
      agentToolProviderFactory,
      providerServices,
    });
  } catch (error) {
    return Promise.reject(error);
  }
  return new Promise((resolve, reject) => {
    const listenPrimary = () => server.listen(port, '127.0.0.1', () => {
      const primaryPort = server.address().port;
      if (!lanToken || !server.lanServer) {
        resolve({
          server,
          port: primaryPort,
          root: defaultProjectRoot,
          lan: false,
          shutdown: () => server.shutdown(),
        });
        return;
      }
      const lanPort = port ? primaryPort + 1 : 0;
      server.lanServer.once('error', reject);
      server.lanServer.listen(lanPort, '0.0.0.0', () => {
        const actualLanPort = server.lanServer.address().port;
        activeLan = {
          token: lanToken,
          port: actualLanPort,
          urls: lanAddresses(actualLanPort),
        };
        resolve({
          server,
          port: primaryPort,
          root: defaultProjectRoot,
          lan: true,
          lanPort: actualLanPort,
          lanToken,
          lanUrls: activeLan.urls,
          shutdown: () => server.shutdown(),
        });
      });
    });
    server.once('error', reject);
    listenPrimary();
  });
}

function parseServerArgs(argv) {
  let port = DEFAULT_PORT;
  let root = process.cwd();
  let lan = process.env.STARTNIGHT_LAN === '1';
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--port') port = Number(argv[++i]) || DEFAULT_PORT;
    else if (argv[i] === '--root') root = argv[++i];
    else if (argv[i] === '--lan') lan = true;
    else if (!argv[i].startsWith('--')) root = argv[i];
  }
  return { port, root: path.resolve(root), lan };
}

const isMain = process.argv[1]
  && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isMain) {
  const { port, root, lan } = parseServerArgs(process.argv.slice(2));
  startServer({ port, root, lan }).then(({ server, port: actualPort, lanUrls }) => {
    console.log(`StartNight M0-A 已启动：http://127.0.0.1:${actualPort}`);
    if (lanUrls?.length) {
      console.log('局域网直连已启用（只开放 /api/sync/*），地址：');
      for (const url of lanUrls) console.log(`  ${url}`);
      console.log('配对令牌请在本地工作台「设置 → 局域网直连」查看。');
    }
    console.log(`默认项目：${root}`);
    console.log('按 Ctrl+C 停止。');
    let stopping = false;
    const stop = async () => {
      if (stopping) return;
      stopping = true;
      try {
        await server.shutdown?.();
      } finally {
        process.exit(0);
      }
    };
    process.on('SIGINT', stop);
    process.on('SIGTERM', stop);
  }).catch((err) => {
    console.error(`启动失败：${err.message}`);
    process.exitCode = 1;
  });
}
