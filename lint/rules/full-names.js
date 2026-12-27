import { isOneLine } from './nodes.js'

const SHORT_NAMES = ['_', 'i', 'x', 'y', 'z']

/** The names a pattern chooses: `a`, `{ a: b }`, `[a, ...b]`. The name in `{ a }` is of the object. */
function declared(pattern) {
  switch (pattern?.type) {
    case 'Identifier':
      return [pattern]
    case 'AssignmentPattern':
      return declared(pattern.left)
    case 'RestElement':
      return declared(pattern.argument)
    case 'TSParameterProperty':
      return declared(pattern.parameter)
    case 'ArrayPattern':
      return pattern.elements.flatMap(declared)
    case 'ObjectPattern':
      return pattern.properties
        .filter((property) => !property.shorthand)
        .flatMap((property) => declared(property.value ?? property.argument))
    default:
      return []
  }
}

export const fullNames = {
  meta: {
    type: 'suggestion',
    schema: [{ type: 'array', items: { type: 'string' } }],
    messages: {
      short:
        'Give `{{name}}` a full name: one letter is fine only when one line holds all its uses.',
    },
  },

  create(context) {
    const allowed = new Set([...SHORT_NAMES, ...(context.options[0] ?? [])])

    function check(patterns) {
      for (const node of patterns.flatMap(declared)) {
        if (node.name.length > 1 || allowed.has(node.name)) continue

        context.report({ node, messageId: 'short', data: { name: node.name } })
      }
    }

    function checkFunction(node) {
      check([node.id])

      // The two values of a comparison, as in a sort, have no better name
      const isComparison = node.params.map(({ name }) => name).join() === 'a,b'
      const isShort = node.type === 'ArrowFunctionExpression' && isOneLine(node)
      if (!isComparison && !isShort) check(node.params)
    }

    function checkVariable(node) {
      const loop = node.parent.parent
      const isShort = loop.type.startsWith('For') && isOneLine(loop)
      if (!isShort) check([node.id])
    }

    return {
      VariableDeclarator: checkVariable,
      CatchClause: (node) => check([node.param]),
      ArrowFunctionExpression: checkFunction,
      FunctionDeclaration: checkFunction,
      FunctionExpression: checkFunction,
    }
  },
}
