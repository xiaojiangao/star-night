import { existsSync } from 'node:fs';
import path from 'node:path';

import { inspectDatabaseFile } from './db.js';

export class UpdateDatabaseError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'UpdateDatabaseError';
    this.code = code;
  }
}

export function inspectProjectDatabase(projectRoot) {
  const dbFile = path.join(path.resolve(projectRoot), '.startnight', 'startnight.db');
  if (!existsSync(dbFile)) {
    return {
      root: path.resolve(projectRoot),
      dbFile,
      exists: false,
      valid: true,
      version: null,
      integrity: 'missing',
    };
  }
  try {
    const inspected = inspectDatabaseFile(dbFile);
    return {
      root: path.resolve(projectRoot),
      dbFile,
      exists: true,
      valid: inspected.valid,
      version: inspected.schemaVersion,
      integrity: inspected.integrity,
    };
  } catch (error) {
    return {
      root: path.resolve(projectRoot),
      dbFile,
      exists: true,
      valid: false,
      version: null,
      integrity: 'error',
      error: error.message,
    };
  }
}

function parseCompatibility(value) {
  if (!value || typeof value !== 'object') {
    throw new UpdateDatabaseError(
      'SCHEMA_COMPATIBILITY_REQUIRED',
      '更新 manifest 未声明 schemaCompatibility，拒绝自动更新。',
    );
  }
  const minCurrent = Number(value.minCurrent);
  const maxCurrent = Number(value.maxCurrent);
  if (!Number.isInteger(minCurrent) || !Number.isInteger(maxCurrent) || minCurrent > maxCurrent) {
    throw new UpdateDatabaseError('SCHEMA_COMPATIBILITY_INVALID', 'schemaCompatibility 版本范围无效。');
  }
  const strategy = String(value.strategy ?? '');
  if (!['additive', 'breaking'].includes(strategy)) {
    throw new UpdateDatabaseError(
      'SCHEMA_COMPATIBILITY_INVALID',
      'schemaCompatibility.strategy 必须是 additive 或 breaking。',
    );
  }
  if (typeof value.rollbackReadable !== 'boolean') {
    throw new UpdateDatabaseError(
      'SCHEMA_COMPATIBILITY_INVALID',
      'schemaCompatibility.rollbackReadable 必须明确声明。',
    );
  }
  return {
    minCurrent,
    maxCurrent,
    strategy,
    rollbackReadable: value.rollbackReadable,
    expectedSchemaVersion: Number.isInteger(value.expectedSchemaVersion)
      ? value.expectedSchemaVersion
      : null,
  };
}

/**
 * Read-only preflight. It never runs migrations or writes to a project DB.
 */
export function checkSchemaCompatibility({ compatibility, projectRoots = [] } = {}) {
  const policy = parseCompatibility(compatibility);
  const databases = [];
  for (const root of projectRoots) {
    if (!existsSync(path.resolve(root))) {
      throw new UpdateDatabaseError('PROJECT_ROOT_MISSING', `项目目录不存在：${root}`);
    }
    const inspected = inspectProjectDatabase(root);
    if (!inspected.valid) {
      throw new UpdateDatabaseError(
        'SCHEMA_UNREADABLE',
        `项目数据库无法读取或完整性检查失败：${inspected.root}（${inspected.error ?? inspected.integrity}）`,
      );
    }
    if (inspected.exists) {
      if (
        inspected.version < policy.minCurrent
        || inspected.version > policy.maxCurrent
      ) {
        throw new UpdateDatabaseError(
          'SCHEMA_INCOMPATIBLE',
          `项目 schema ${inspected.version} 不在允许范围 ${policy.minCurrent}..${policy.maxCurrent}。`,
        );
      }
    }
    databases.push(inspected);
  }
  const rollbackAllowed = policy.strategy === 'additive' && policy.rollbackReadable;
  return {
    ...policy,
    databases,
    rollbackAllowed,
    requiresConfirmation: !rollbackAllowed,
  };
}
