// Arc's own lint rules. `.oxlintrc.jsonc` loads this plugin and selects the files that each rule reads.

// U+25B2 to U+25C5, written as the character, a script escape or a CSS escape.
const TRIANGLE = /[\u25B2-\u25C5]|\\u(?:\{0*)?25(?:B[2-9A-F]|C[0-5])|\\0{0,2}25(?:B[2-9A-F]|C[0-5])/gi;

const noTextTriangle = {
  create(context) {
    return {
      Program() {
        // The whole text, so that a triangle in a comment counts too.
        const { sourceCode } = context;
        for (const match of sourceCode.text.matchAll(TRIANGLE)) {
          context.report({
            loc: {
              start: sourceCode.getLocFromIndex(match.index),
              end: sourceCode.getLocFromIndex(match.index + match[0].length),
            },
            message: 'Panel code draws no text triangle as a chevron or a fold mark.',
          });
        }
      },
    };
  },
};

const SYSTEMS = ['win32', 'darwin', 'linux'];
const UNKNOWN = Symbol('unknown');
const REGISTRATIONS = new Set(['test', 'it', 'describe', 'suite']);
const isFunction = (node) => node?.type === 'ArrowFunctionExpression' || node?.type === 'FunctionExpression';

// The initializer of the nearest `const` of that name around the node.
function constant(identifier) {
  for (let scope = identifier.parent; scope; scope = scope.parent) {
    if (scope.type !== 'Program' && scope.type !== 'BlockStatement') continue;
    for (const statement of scope.body) {
      const declaration = statement.type === 'ExportNamedDeclaration' ? statement.declaration : statement;
      if (declaration?.type !== 'VariableDeclaration' || declaration.kind !== 'const') continue;
      const found = declaration.declarations.find((entry) => entry.id.name === identifier.name);
      if (found) return found.init;
    }
  }
  return null;
}

const isPlatformRead = (node) =>
  (node.type === 'MemberExpression' && node.object.name === 'process' && node.property.name === 'platform') ||
  (node.type === 'CallExpression' && node.callee.object?.name === 'os' && node.callee.property.name === 'platform');

function readsPlatform(node, seen = new Set()) {
  if (!node || typeof node.type !== 'string' || seen.has(node)) return false;
  seen.add(node);
  if (isPlatformRead(node)) return true;
  if (node.type === 'Identifier') return readsPlatform(constant(node), seen);
  return Object.entries(node).some(
    ([key, value]) => key !== 'parent' && [value].flat().some((child) => readsPlatform(child, seen)),
  );
}

// The value of a condition on one system, or UNKNOWN where the file does not decide it.
function evaluate(node, system) {
  if (isPlatformRead(node)) return system;
  switch (node.type) {
    case 'Literal':
      return node.value;
    case 'Identifier': {
      const value = constant(node);
      return value ? evaluate(value, system) : UNKNOWN;
    }
    case 'UnaryExpression': {
      const value = evaluate(node.argument, system);
      return node.operator !== '!' || value === UNKNOWN ? UNKNOWN : !value;
    }
    case 'LogicalExpression': {
      // A side that settles the result counts even when the other side is unknown.
      const sides = [evaluate(node.left, system), evaluate(node.right, system)];
      if (node.operator === '??') return UNKNOWN;
      const settles = node.operator === '||';
      if (sides.some((side) => side !== UNKNOWN && Boolean(side) === settles)) return settles;
      return sides.includes(UNKNOWN) ? UNKNOWN : !settles;
    }
    case 'ConditionalExpression': {
      const test = evaluate(node.test, system);
      return test === UNKNOWN ? UNKNOWN : evaluate(test ? node.consequent : node.alternate, system);
    }
    case 'BinaryExpression': {
      const left = evaluate(node.left, system);
      const right = evaluate(node.right, system);
      if (left === UNKNOWN || right === UNKNOWN || !/^[!=]==?$/.test(node.operator)) return UNKNOWN;
      return (left === right) === node.operator.startsWith('=');
    }
    case 'CallExpression': {
      const list = node.callee.object;
      if (node.callee.property?.name !== 'includes' || list?.type !== 'ArrayExpression') return UNKNOWN;
      const value = evaluate(node.arguments[0], system);
      return value === UNKNOWN ? UNKNOWN : list.elements.some((element) => element?.value === value);
    }
    default:
      return UNKNOWN;
  }
}

function isRegistration(node) {
  if (node.type !== 'CallExpression' || !node.arguments.some(isFunction)) return false;
  let root = node.callee;
  while (root.type !== 'Identifier') {
    root = root.object ?? root.callee ?? root.tag;
    if (!root) return false;
  }
  return REGISTRATIONS.has(root.name);
}

// The properties of every options object of a registration, including those a constant or a spread supplies.
function options(node) {
  const read = (value) => {
    const object = value?.type === 'Identifier' ? constant(value) : value;
    if (object?.type !== 'ObjectExpression') return [];
    return object.properties.flatMap((property) =>
      property.type === 'SpreadElement' ? read(property.argument) : [property],
    );
  };
  return node.arguments.flatMap(read);
}

function namesPlatform(node) {
  if (!node) return false;
  if (node.type === 'Identifier') return namesPlatform(constant(node));
  return (
    node.value === 'platform' ||
    [node.elements, node.argument, node.consequent, node.alternate].flat().some((child) => namesPlatform(child))
  );
}

// A list such as `win32 ? ['drive'] : []` registers nothing on the systems that get the empty side.
function listGate(source) {
  const node = source?.type === 'Identifier' ? constant(source) : source;
  if (node?.type !== 'ConditionalExpression') return [];
  if (node.consequent.elements?.length === 0) return [{ condition: node.test, skipsWhen: true }];
  if (node.alternate.elements?.length === 0) return [{ condition: node.test, skipsWhen: false }];
  return [];
}

// `if (condition) return;` or `if (condition) return context.skip();` as the first statement of a test.
function earlyReturnGate(callback) {
  const first = callback?.body.body?.[0];
  if (first?.type !== 'IfStatement' || first.alternate) return [];
  const only = first.consequent.type === 'BlockStatement' ? first.consequent.body : [first.consequent];
  // `context.skip()` or a destructured `skip()`.
  const isSkip = ({ callee }) => (callee?.property ?? callee)?.name === 'skip';
  const skips = (statement) =>
    (statement.type === 'ReturnStatement' && (!statement.argument || isSkip(statement.argument))) ||
    (statement.type === 'ExpressionStatement' && isSkip(statement.expression));
  return only.length && only.every(skips) ? [{ condition: first.test, skipsWhen: true }] : [];
}

function ownGates(node) {
  const gates = [];
  for (let link = node; link; link = link.callee ?? link.object ?? link.tag) {
    if (link.type !== 'CallExpression') continue;
    const name = link.callee.property?.name;
    if (name === 'skipIf' || name === 'runIf')
      gates.push({ condition: link.arguments[0], skipsWhen: name === 'skipIf' });
    if (name === 'each' || name === 'for') gates.push(...listGate(link.arguments[0]));
  }
  for (const property of options(node))
    if (property.key.name === 'skip') gates.push({ condition: property.value, skipsWhen: true });
  return [...gates, ...earlyReturnGate(node.arguments.find(isFunction))];
}

// The conditions and registrations around a registration.
function surroundings(node) {
  const gates = [];
  const registrations = [];
  for (let child = node, parent = node.parent; parent; child = parent, parent = parent.parent) {
    if (parent.type === 'IfStatement' || parent.type === 'ConditionalExpression') {
      if (child !== parent.test) gates.push({ condition: parent.test, skipsWhen: child === parent.alternate });
    } else if (parent.type === 'LogicalExpression' && child === parent.right) {
      if (parent.operator !== '??') gates.push({ condition: parent.left, skipsWhen: parent.operator === '||' });
    } else if (parent.type === 'ForOfStatement') gates.push(...listGate(parent.right));
    else if (isRegistration(parent)) registrations.push(parent);
  }
  return { gates, registrations };
}

const platformTag = {
  create(context) {
    const moduleTag = /^\/\/\s*@module-tag\s+platform\b/m.test(context.sourceCode.text);
    return {
      CallExpression(node) {
        if (!isRegistration(node)) return;
        const around = surroundings(node);
        const own = [...ownGates(node), ...around.gates].filter((gate) => readsPlatform(gate.condition));
        const all = [...own, ...around.registrations.flatMap(ownGates).filter((gate) => readsPlatform(gate.condition))];
        const skipped = (gates, system) =>
          gates.some(({ condition, skipsWhen }) => {
            const value = evaluate(condition, system);
            return value !== UNKNOWN && Boolean(value) === skipsWhen;
          });
        if (own.length && SYSTEMS.every((system) => skipped(all, system)))
          context.report({ node: node.callee, message: 'Windows, macOS and Linux all skip this test.' });
        if (!SYSTEMS.some((system) => skipped(own, system))) return;
        const tagged = [node, ...around.registrations].some((registration) =>
          options(registration).some((property) => property.key.name === 'tags' && namesPlatform(property.value)),
        );
        if (!moduleTag && !tagged)
          context.report({
            node: node.callee,
            message: "A system never runs this test. Add 'platform' to its tags, so CI runs it on Windows and macOS.",
          });
      },
    };
  },
};

export default { meta: { name: 'arc' }, rules: { 'no-text-triangle': noTextTriangle, 'platform-tag': platformTag } };
