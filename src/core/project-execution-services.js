import { createAgentRunAcceptanceService } from './agent-run-acceptance-service.js';
import { createAgentRunApprovalService } from './agent-run-approval-service.js';
import { createAgentRunExecutionService } from './agent-run-execution-service.js';
import { createAgentRunResumeService } from './agent-run-resume-service.js';
import { createAgentRunWaitService } from './agent-run-wait-service.js';
import { createAgentToolService } from './agent-tool-service.js';
import { createObservationRecorder } from './agent-tool-observation.js';
import { createApprovalIssuer } from './approval-issuer.js';
import { createDocumentService } from './document-service.js';
import { createDocumentToolRuntime } from './document-tool-runtime.js';
import { createEditService } from './edit-service.js';
import { createExecutionControlService } from './execution-control-service.js';
import { createEpisodeRecorder } from './experience-episode.js';
import { createRootWorkflowService } from './root-workflow-service.js';
import { createExperienceService } from './experience-service.js';
import { createExperienceStore } from './experience-store.js';
import { createProjectExperienceWorkPlanServices } from './project-experience-work-plan.js';
import { FileDiscoveryService } from './file-discovery.js';
import { createKnowledgeService } from './knowledge-service.js';
import { createMessageBus } from './message-bus.js';
import { createReviewAcceptanceService } from './review-acceptance-service.js';
import { createSessionLifecycleService } from './session-lifecycle-service.js';
import { createToolGateway } from './tool-gateway.js';

/**
 * INT-F04 production service set. There is exactly one instance per project
 * (root + process), and every HTTP route must reuse it.
 */
export class ProjectExecutionServicesRegistry {
  constructor({
    processInstanceId = null,
    identity = 'local-user',
    deviceId = null,
    agentToolHooksFactory = null,
    experienceLearningSchedulerFactory = null,
  } = {}) {
    this.processInstanceId = processInstanceId;
    this.identity = identity;
    this.deviceId = deviceId;
    this.agentToolHooksFactory = agentToolHooksFactory;
    this.experienceLearningSchedulerFactory = experienceLearningSchedulerFactory;
    this.cache = new Map();
  }

  get(root, project) {
    const key = project.projectId;
    const cached = this.cache.get(key);
    if (cached && cached.project === project) return cached.services;

    const services = this._create(root, project);
    this.cache.set(key, { project, services });
    return services;
  }

  release(project) {
    if (!project) return;
    const cached = this.cache.get(project.projectId);
    cached?.services?.agentToolService?.close?.();
    this.cache.delete(project.projectId);
  }

  closeAll() {
    for (const { services } of this.cache.values()) {
      services?.agentToolService?.close?.();
    }
    this.cache.clear();
  }

  _create(root, project) {
    const { db, projectId } = project;
    const messageBus = createMessageBus({ db, projectId });
    const observationRecorder = createObservationRecorder({ db, projectId, root });
    const episodeRecorder = createEpisodeRecorder({ db, projectId });
    const rootWorkflowService = createRootWorkflowService({ db, projectId });
    const experienceStore = createExperienceStore({ db, projectId });
    const experienceService = createExperienceService({
      db,
      projectId,
      store: experienceStore,
    });
    const docs = createDocumentService({ db, projectId, root });
    const edit = createEditService({
      db,
      projectId,
      root,
      documentService: docs,
    });
    const reviews = createReviewAcceptanceService({
      db,
      projectId,
      editService: edit,
    });
    const issuer = createApprovalIssuer({
      db,
      projectId,
      reviewAcceptanceService: reviews,
    });
    const gateway = createToolGateway({
      db,
      projectId,
      root,
      allowedTools: [],
      identity: this.identity,
      deviceId: this.deviceId,
    });
    // The document Agent runtime exposes the shared workspace search tools.
    // Build their dependencies here rather than registering handlers that
    // inevitably fail at execution time.
    const knowledge = createKnowledgeService({ db, projectId, root, gateway });
    const fileDiscovery = new FileDiscoveryService({ db, projectId, root });
    const sessionLifecycle = createSessionLifecycleService({
      db,
      projectId,
      documentService: docs,
    });
    const executionControl = createExecutionControlService({
      db,
      projectId,
      approvalService: issuer.service,
      sessionLifecycle,
    });
    issuer.service.bindExecutionControl(executionControl);
    edit.approvalService = issuer.service;
    edit.toolGateway = gateway;
    edit.sessionLifecycle = sessionLifecycle;

    const waitService = createAgentRunWaitService({
      db,
      projectId,
      executionControl,
      sessionLifecycle,
    });
    const acceptanceService = createAgentRunAcceptanceService({
      db,
      projectId,
      messageBus,
      waitService,
    });
    const approvalHost = createAgentRunApprovalService({
      db,
      projectId,
      waitService,
      approvalIssuer: issuer,
    });
    const resumeService = createAgentRunResumeService({
      db,
      projectId,
      waitService,
      approvalService: approvalHost,
      executionControl,
    });
    const executionService = createAgentRunExecutionService({
      db,
      projectId,
      waitService,
      approvalService: issuer.service,
      executionControl,
    });
    const built = createDocumentToolRuntime({
      db,
      projectId,
      root,
      documentService: docs,
      editService: edit,
      reviewAcceptanceService: reviews,
      knowledge,
      fileDiscovery,
      approvalService: issuer.service,
      toolGateway: gateway,
      executionControl,
      sessionLifecycle,
      enableWriteTools: true,
      enableSaveTool: true,
      identity: this.identity,
      deviceId: this.deviceId,
    });
    const workPlanServices = createProjectExperienceWorkPlanServices({
      projectId,
      experienceService,
      toolRuntime: built.runtime,
      executionControl,
    });

    const services = {
      docs,
      editService: edit,
      reviewAcceptanceService: reviews,
      approvalIssuer: issuer,
      approvalService: issuer.service,
      gateway,
      sessionLifecycle,
      executionControl,
      waitService,
      approvalHost,
      resumeService,
      executionService,
      toolRuntime: built.runtime,
      documentToolRuntime: built,
      resultVerifier: built.resultVerifier,
      messageBus,
      observationRecorder,
      episodeRecorder,
      rootWorkflowService,
      experienceStore,
      experienceService,
      experienceWorkPlanEngine: workPlanServices.experienceWorkPlanEngine,
      workPlanRuntime: workPlanServices.workPlanRuntime,
      capabilityRuntime: workPlanServices.capabilityRuntime,
      acceptanceService,
      agentToolService: null,
    };
    if (this.processInstanceId) {
      services.agentToolService = createAgentToolService({
        db,
        projectId,
        root,
        processInstanceId: this.processInstanceId,
        identity: this.identity,
        deviceId: this.deviceId,
        services,
        hooksFactory: this.agentToolHooksFactory,
        experienceLearningScheduler: this.experienceLearningSchedulerFactory
          ? this.experienceLearningSchedulerFactory({ root, project })
          : null,
      });
    }
    return services;
  }
}

export function createProjectExecutionServicesRegistry(options) {
  return new ProjectExecutionServicesRegistry(options);
}
