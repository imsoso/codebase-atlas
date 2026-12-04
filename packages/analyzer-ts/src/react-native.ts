import ts from 'typescript';

function property(expression: ts.Expression) {
  if (ts.isPropertyAccessExpression(expression)) return { receiver: expression.expression, name: expression.name.text };
  if (ts.isElementAccessExpression(expression) && ts.isStringLiteralLike(expression.argumentExpression)) {
    return { receiver: expression.expression, name: expression.argumentExpression.text };
  }
}

function unwrap(expression: ts.Expression): ts.Expression {
  while (ts.isParenthesizedExpression(expression) || ts.isAsExpression(expression) || ts.isNonNullExpression(expression)) expression = expression.expression;
  return expression;
}

function importedFromReactNative(checker: ts.TypeChecker, expression: ts.Expression, name: string) {
  const undotted = property(expression);
  const identifier = undotted?.receiver ?? expression;
  if (!ts.isIdentifier(identifier) || undotted && undotted.name !== name) return false;
  const binding = checker.getSymbolAtLocation(identifier);
  return binding?.declarations?.some(declaration => {
    if (undotted ? !ts.isNamespaceImport(declaration) : !ts.isImportSpecifier(declaration)) return false;
    if (ts.isImportSpecifier(declaration) && (declaration.isTypeOnly || (declaration.propertyName ?? declaration.name).text !== name)) return false;
    for (let ancestor: ts.Node = declaration; ancestor.parent; ancestor = ancestor.parent) {
      if (ts.isImportDeclaration(ancestor)) return !ancestor.importClause?.isTypeOnly &&
        ts.isStringLiteralLike(ancestor.moduleSpecifier) && ancestor.moduleSpecifier.text === 'react-native';
    }
    return false;
  }) ?? false;
}

function moduleExpression(expression: ts.Expression, checker: ts.TypeChecker) {
  const visited = new Set<ts.Declaration>();
  let value = unwrap(expression);
  while (ts.isIdentifier(value)) {
    const binding = checker.getSymbolAtLocation(value);
    const target = binding && (binding.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(binding) : binding);
    const declaration = target?.valueDeclaration ?? target?.declarations?.[0];
    if (!declaration || visited.has(declaration)) break;
    visited.add(declaration);
    if (ts.isVariableDeclaration(declaration) && declaration.parent.flags & ts.NodeFlags.Const && declaration.initializer) {
      value = unwrap(declaration.initializer);
    } else if (ts.isExportAssignment(declaration) && !declaration.isExportEquals) {
      value = unwrap(declaration.expression);
    } else {
      break;
    }
  }
  return value;
}

export function nativeMemberCall(call: ts.CallExpression, checker: ts.TypeChecker) {
  const method = property(call.expression);
  if (!method) return undefined;
  const module = moduleExpression(method.receiver, checker);
  const member = property(module);
  if (member && importedFromReactNative(checker, member.receiver, 'NativeModules')) return member.name + '.' + method.name;
  if (ts.isCallExpression(module)) {
    const registry = property(module.expression);
    const key = module.arguments[0];
    if (registry && ['get', 'getEnforcing'].includes(registry.name) && key && ts.isStringLiteralLike(key)
      && importedFromReactNative(checker, registry.receiver, 'TurboModuleRegistry')) {
      return key.text + '.' + method.name;
    }
  }
  return undefined;
}
