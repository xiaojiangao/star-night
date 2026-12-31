import path from 'node:path';

import * as acorn from 'acorn';
import tsPlugin from 'acorn-typescript';

const JS_TS_SYMBOL_EXTENSIONS = new Set([
  '.js', '.mjs', '.cjs', '.jsx',
  '.ts', '.mts', '.cts', '.tsx',
]);

const MODULE_PARSER = acorn.Parser.extend(tsPlugin());
const DTS_PARSER = acorn.Parser.extend(tsPlugin({ dts: true }));

export function isJsTsSymbolPath(relPath) {
  return JS_TS_SYMBOL_EXTENSIONS.has(path.extname(String(relPath ?? '')).toLowerCase());
}

function parseSource(text, relPath) {
  const dts = /\.d\.[cm]?ts$/i.test(relPath);
  const Parser = dts ? DTS_PARSER : MODULE_PARSER;
  const sourceTypes = /\.(?:cjs|cts)$/i.test(relPath)
    ? ['script', 'module']
    : ['module', 'script'];
  let firstError = null;
  for (const sourceType of sourceTypes) {
    try {
      return Parser.parse(text, {
        ecmaVersion: 'latest',
        sourceType,
        locations: true,
        allowHashBang: true,
      });
    } catch (error) {
      if (!firstError) firstError = error;
    }
  }
  throw firstError ?? new SyntaxError('Unable to parse source');
}

function keyName(key) {
  if (!key) return null;
  if (key.type === 'Identifier') return key.name;
  if (key.type === 'PrivateIdentifier') return `#${key.name}`;
  if (key.type === 'Literal' && typeof key.value === 'string') return key.value;
  return null;
}

function patternNames(node, out = []) {
  if (!node) return out;
  if (node.type === 'Identifier') {
    out.push(node);
  } else if (node.type === 'ObjectPattern') {
    for (const property of node.properties ?? []) {
      if (property.type === 'RestElement') patternNames(property.argument, out);
      else patternNames(property.value ?? property.argument, out);
    }
  } else if (node.type === 'ArrayPattern') {
    for (const element of node.elements ?? []) patternNames(element, out);
  } else if (node.type === 'AssignmentPattern') {
    patternNames(node.left, out);
  } else if (node.type === 'RestElement') {
    patternNames(node.argument, out);
  }
  return out;
}

function addDefinition(out, owners, node, name, kind) {
  if (!name) return;
  const owner = owners.length ? owners.join('.') : null;
  out.push({
    name,
    qualifiedName: owner ? `${owner}.${name}` : name,
    kind,
    line: node?.loc?.start?.line ?? 0,
    column: node?.loc?.start?.column ?? 0,
  });
}

function addIdentifierDefinition(out, owners, identifier, kind, lineNode = identifier) {
  if (!identifier || identifier.type !== 'Identifier') return;
  addDefinition(out, owners, lineNode ?? identifier, identifier.name, kind);
}

function variableKind(init) {
  if (!init) return 'variable';
  if (init.type === 'ArrowFunctionExpression' || init.type === 'FunctionExpression') return 'function';
  if (init.type === 'ClassExpression') return 'class';
  return 'variable';
}

function walk(node, owners, out) {
  if (!node || typeof node !== 'object') return;
  if (Array.isArray(node)) {
    for (const item of node) walk(item, owners, out);
    return;
  }
  if (typeof node.type !== 'string') return;

  switch (node.type) {
    case 'Program':
      walk(node.body, owners, out);
      return;
    case 'ExportNamedDeclaration':
      if (node.declaration) walk(node.declaration, owners, out);
      return;
    case 'ExportDefaultDeclaration':
      walk(node.declaration, owners, out);
      return;
    case 'FunctionDeclaration': {
      const name = node.id?.name ?? null;
      if (name) addDefinition(out, owners, node.id ?? node, name, 'function');
      const inner = name ? [...owners, name] : owners;
      if (node.params) walk(node.params, inner, out);
      if (node.body) walk(node.body, inner, out);
      return;
    }
    case 'TSDeclareFunction': {
      if (node.id?.name) addDefinition(out, owners, node.id, node.id.name, 'function');
      return;
    }
    case 'FunctionExpression': {
      const name = node.id?.name ?? null;
      if (name) addDefinition(out, owners, node.id, name, 'function');
      const inner = name ? [...owners, name] : owners;
      if (node.params) walk(node.params, inner, out);
      if (node.body) walk(node.body, inner, out);
      return;
    }
    case 'ArrowFunctionExpression': {
      if (node.params) walk(node.params, owners, out);
      if (node.body) walk(node.body, owners, out);
      return;
    }
    case 'ClassDeclaration':
    case 'ClassExpression': {
      const name = node.id?.name ?? null;
      if (name) addDefinition(out, owners, node.id ?? node, name, 'class');
      const inner = name ? [...owners, name] : owners;
      if (node.superClass) walk(node.superClass, owners, out);
      if (node.body) walk(node.body, inner, out);
      return;
    }
    case 'VariableDeclaration':
      walk(node.declarations, owners, out);
      return;
    case 'VariableDeclarator': {
      const identifiers = patternNames(node.id);
      const kind = variableKind(node.init);
      for (const identifier of identifiers) {
        addIdentifierDefinition(out, owners, identifier, kind, identifier);
      }
      const primary = identifiers[0]?.name ?? null;
      const inner = primary ? [...owners, primary] : owners;
      if (node.init) walk(node.init, inner, out);
      if (node.id) walk(node.id, inner, out);
      return;
    }
    case 'MethodDefinition':
    case 'PropertyDefinition':
    case 'TSAbstractMethodDefinition': {
      const name = keyName(node.key);
      const kind = node.type === 'PropertyDefinition' || node.type === 'AccessorProperty'
        ? 'field'
        : (node.kind === 'get' || node.kind === 'set' || node.kind === 'constructor')
          ? node.kind
          : 'method';
      if (name && !node.computed) addDefinition(out, owners, node.key ?? node, name, kind);
      if (node.computed && node.key) walk(node.key, owners, out);
      const inner = name ? [...owners, name] : owners;
      if (node.value) walk(node.value, inner, out);
      return;
    }
    case 'StaticBlock':
      walk(node.body, owners, out);
      return;
    case 'ObjectExpression': {
      for (const property of node.properties ?? []) {
        if (property.type !== 'Property') {
          walk(property, owners, out);
          continue;
        }
        const name = property.computed ? null : keyName(property.key);
        const isCallable = property.method
          || property.value?.type === 'FunctionExpression'
          || property.value?.type === 'ArrowFunctionExpression';
        if (name && isCallable) addDefinition(out, owners, property.key ?? property, name, 'method');
        const inner = name && isCallable ? [...owners, name] : owners;
        if (property.computed) walk(property.key, owners, out);
        walk(property.value, inner, out);
      }
      return;
    }
    case 'AssignmentPattern':
      walk(node.left, owners, out);
      walk(node.right, owners, out);
      return;
    case 'TSInterfaceDeclaration': {
      const name = node.id?.name ?? null;
      if (name) addDefinition(out, owners, node.id, name, 'interface');
      const inner = name ? [...owners, name] : owners;
      if (node.body) walk(node.body, inner, out);
      return;
    }
    case 'TSTypeAliasDeclaration': {
      if (node.id?.name) addDefinition(out, owners, node.id, node.id.name, 'type');
      if (node.typeAnnotation) walk(node.typeAnnotation, owners, out);
      return;
    }
    case 'TSEnumDeclaration': {
      const name = node.id?.name ?? null;
      if (name) addDefinition(out, owners, node.id, name, 'enum');
      const inner = name ? [...owners, name] : owners;
      for (const member of node.members ?? []) {
        const memberName = keyName(member.id);
        if (memberName) addDefinition(out, inner, member.id ?? member, memberName, 'enum_member');
        if (member.initializer) walk(member.initializer, inner, out);
      }
      return;
    }
    case 'TSModuleDeclaration': {
      const name = node.id?.type === 'Identifier'
        ? node.id.name
        : (node.id?.type === 'Literal' ? String(node.id.value) : null);
      if (name) addDefinition(out, owners, node.id ?? node, name, 'namespace');
      const inner = name ? [...owners, name] : owners;
      if (node.body) walk(node.body, inner, out);
      return;
    }
    case 'TSMethodSignature':
    case 'TSPropertySignature': {
      const name = node.computed ? null : keyName(node.key);
      if (name) addDefinition(out, owners, node.key ?? node, name, node.type === 'TSMethodSignature' ? 'method' : 'property');
      if (node.computed && node.key) walk(node.key, owners, out);
      if (node.typeAnnotation) walk(node.typeAnnotation, owners, out);
      return;
    }
    default: {
      for (const [key, value] of Object.entries(node)) {
        if (key === 'loc' || key === 'start' || key === 'end' || key === 'range') continue;
        if (value && typeof value === 'object') walk(value, owners, out);
      }
    }
  }
}

export function extractSymbolDefinitions(text, relPath) {
  const ast = parseSource(String(text ?? ''), String(relPath ?? ''));
  const out = [];
  walk(ast, [], out);
  out.sort((left, right) => (
    left.line - right.line
    || left.column - right.column
    || left.qualifiedName.localeCompare(right.qualifiedName)
  ));
  return out;
}
