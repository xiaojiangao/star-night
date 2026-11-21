import test from 'node:test';
import assert from 'node:assert/strict';
import {
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { closeProject, openProject } from '../src/core/db.js';
import { indexProject } from '../src/core/indexer.js';
import { expandCodeQuery } from '../src/core/code-query-expansion.js';
import { MockProvider } from '../src/core/provider.js';
import { search } from '../src/core/retrieval.js';
import { ask } from '../src/core/runtime.js';
import { redactCodeSecrets } from '../src/core/secrets.js';
import { getTrace } from '../src/core/trace.js';
import { verifyAnswer } from '../src/core/verifier.js';

const roots = [];
const opened = new Map();

function cleanup(root) {
  const project = opened.get(root);
  if (project) {
    closeProject(project);
    opened.delete(root);
  }
  try {
    rmSync(root, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
  } catch {
    // best effort
  }
}

test.after(() => {
  for (const root of roots) cleanup(root);
});

function javaFixture() {
  const root = mkdtempSync(path.join(os.tmpdir(), 'startnight-query-expansion-'));
  roots.push(root);
  const file = path.join(root, 'src/main/java/com/example/PasswordLoginService.java');
  mkdirSync(path.dirname(file), { recursive: true });
  const comments = Array.from({ length: 40 }, (_, index) => (
    ` * 密码登录服务说明 ${index + 1}：校验用户状态与登录失败次数。`
  )).join('\n');
  const code = `package com.example;

/**
 * 密码登录服务，负责认证校验逻辑。
${comments}
 */
public class PasswordLoginService {
    public ShiroSubject loadSubject(AuthenticationToken token) {
        String userName = token.getUsername();
        String password = new String(token.getPassword());
        if (userName == null || password == null) {
            return null;
        }
        SysUser user = service.findByLoginName(userName);
        if (user == null) {
            throw new UnknownAccountException("user.not.exists");
        }
        UserSubject subject = UserSubject.builder()
            .account(user.getLoginName())
            .accountEnabled(user.getEnabled())
            .build();
        // 以下为失败处理分支，必须可被中文问题召回。
        if (!subject.isAccountEnabled()) {
            log("disabled");
            throw new DisabledAccountException("user.disabled.account");
        }
        if (subject.isAccountExpired()) {
            log("expired");
            throw new DisabledAccountException("user.expired.account");
        }
        if (subject.isCredentialsExpired()) {
            log("credentials expired");
            throw new ExpiredCredentialsException("user.expired.credentials");
        }
        int loginLockTime = 30;
        if (subject.isAccountLocked()) {
            log("locked");
            throw new LockedAccountException("user.locked.account");
        }
        int loginFailedNumber = 5;
        if (retryCount.incrementAndGet() >= loginFailedNumber) {
            log("too many attempts");
            throw new ExcessiveAttemptsException("user.password.retry.limit.exceed");
        }
        if (!verifyHmac(user, password)) {
            log("incorrect credentials");
            throw new IncorrectCredentialsException("user.password.retry.limit.count");
        }
        return subject;
    }
}
`;
  writeFileSync(file, code, 'utf8');
  const project = openProject(root);
  opened.set(root, project);
  indexProject({ db: project.db, projectId: project.projectId, root });
  return { root, project };
}

test('中文代码查询扩展保留原问题并生成英文检索词', () => {
  const expansion = expandCodeQuery('登录失败如何处理？涉及哪些用户入口？');
  assert.equal(expansion.original, '登录失败如何处理？涉及哪些用户入口？');
  assert.equal(expansion.expanded, true);
  assert.ok(expansion.expandedQuery.startsWith(expansion.original));
  assert.ok(expansion.terms.includes('login'));
  assert.ok(expansion.terms.includes('locked'));
  assert.ok(expansion.terms.includes('controller'));

  const plain = expandCodeQuery('这个文档说明了什么？');
  assert.equal(plain.expanded, false);
  assert.equal(plain.expandedQuery, plain.original);
});

test('中文问题经代码扩展可召回英文异常分支', () => {
  const { project } = javaFixture();
  const expansion = expandCodeQuery('登录失败如何处理？');
  const results = search(project.db, {
    query: expansion.expandedQuery,
    projectId: project.projectId,
    limit: 8,
    maxPerFile: 2,
    collectionIds: [project.projectId],
    hybrid: true,
  });
  const sameFile = results.filter((item) => item.file.endsWith('PasswordLoginService.java'));
  assert.ok(sameFile.length > 0);
  const content = sameFile.map((item) => item.content).join('\n');
  assert.match(content, /DisabledAccountException|LockedAccountException|ExcessiveAttemptsException|IncorrectCredentialsException/);
});

test('runtime 检索使用扩展词但保留原始问题与 Trace', async () => {
  const { project } = javaFixture();
  const question = '登录失败如何处理？';
  const result = await ask({
    db: project.db,
    projectId: project.projectId,
    question,
    provider: new MockProvider(),
    model: 'mock',
  });
  assert.equal(result.searched.originalQuery, question);
  assert.equal(result.searched.retrievalQuery.startsWith(question), true);
  assert.ok(result.searched.expansion.terms.includes('login'));
  assert.ok(result.searched.expansion.terms.includes('locked'));
  assert.ok(result.evidence.some((item) => item.file.endsWith('PasswordLoginService.java')));

  const trace = getTrace(project.db, result.runId);
  const retrieve = trace.steps.find((step) => step.kind === 'retrieve');
  assert.equal(retrieve.input.question, question);
  assert.equal(retrieve.input.retrievalQuery, result.searched.retrievalQuery);
  assert.ok(retrieve.input.expandedTerms.includes('login'));
});

test('方法级扩展从类注释 chunk 补齐同一方法实现', () => {
  const { project } = javaFixture();
  const results = search(project.db, {
    query: '密码登录服务主要功能',
    projectId: project.projectId,
    limit: 8,
    maxPerFile: 2,
    collectionIds: [project.projectId],
    hybrid: true,
  });
  const sameFile = results.filter((item) => item.file.endsWith('PasswordLoginService.java'));
  assert.ok(sameFile.length >= 2, `expected method expansion, got ${sameFile.length}`);
  const content = sameFile.map((item) => item.content).join('\n');
  assert.match(content, /DisabledAccountException|LockedAccountException|ExcessiveAttemptsException/);
});

test('代码脱敏不破坏普通赋值语句', () => {
  const source = [
    'String password = new String(token.getPassword());',
    'PasswordToken passwordToken = (PasswordToken) token;',
    'password = "real-secret";',
    'apiKey = "sk-abcdefghijklmnop";',
  ].join('\n');
  const redacted = redactCodeSecrets(source);
  assert.match(redacted, /String password = new String\(token\.getPassword\(\)\);/);
  assert.match(redacted, /PasswordToken passwordToken = \(PasswordToken\) token;/);
  assert.match(redacted, /password = "\[REDACTED\]"/);
  assert.match(redacted, /apiKey = "\[REDACTED\]"/);
});

function evidenceSet({ includeFailure }) {
  const content = [
    '登录 用户 入口 PasswordLoginService login controller user account authentication',
    includeFailure
      ? '失败 LockedAccountException DisabledAccountException ExcessiveAttemptsException IncorrectCredentialsException'
      : '',
  ].join('\n');
  return [{
    evidenceId: 'E1',
    chunkId: 'chunk-1',
    file: 'PasswordLoginService.java',
    ext: '.java',
    kind: 'code',
    content,
    quote: content,
  }];
}

test('Verifier 在失败主题未覆盖时返回 partial', () => {
  const evidence = evidenceSet({ includeFailure: false });
  const result = verifyAnswer({
    answer: '登录逻辑位于 PasswordLoginService。现有证据不足以回答失败处理。',
    evidence,
    citations: [{ evidenceId: 'E1', chunkId: 'chunk-1', quote: evidence[0].quote }],
    question: '登录失败如何处理？涉及哪些用户入口？',
  });
  assert.equal(result.status, 'partial');
  assert.equal(result.dimensions.taskCoverage.status, 'partial');
  assert.equal(result.dimensions.taskSupport.status, 'partial');
});

test('Verifier 在失败主题有代码证据时允许 verified', () => {
  const evidence = evidenceSet({ includeFailure: true });
  const result = verifyAnswer({
    answer: '登录入口位于 PasswordLoginService，失败处理包含 LockedAccountException、DisabledAccountException、ExcessiveAttemptsException、IncorrectCredentialsException，并由 controller 暴露。',
    evidence,
    citations: [{ evidenceId: 'E1', chunkId: 'chunk-1', quote: evidence[0].quote }],
    question: '登录失败如何处理？涉及哪些用户入口？',
  });
  assert.equal(result.status, 'verified');
  assert.equal(result.dimensions.taskCoverage.status, 'supported');
  assert.equal(result.dimensions.taskSupport.status, 'supported');
});
