/** The parts of an expression that still belong to the same condition. */
function parts(node) {
  switch (node.type) {
    case 'LogicalExpression':
      return [node.left, node.right]
    case 'ConditionalExpression':
      return [node.test, node.consequent, node.alternate]
    case 'UnaryExpression':
      return [node.argument]
    case 'ParenthesizedExpression':
    case 'TSAsExpression':
    case 'TSNonNullExpression':
      return [node.expression]
    default:
      return []
  }
}

const isCondition = ({ type }) => type === 'LogicalExpression' || type === 'ConditionalExpression'

function countOperators(node) {
  const isOperator = node.type === 'ConditionalExpression' || ['&&', '||'].includes(node.operator)
  return parts(node).reduce((count, part) => count + countOperators(part), isOperator ? 1 : 0)
}

/** `a && b` in `!(a && b) || c`, which is counted from there. */
function isInside(node) {
  if (!parts(node.parent).includes(node)) return false

  return isCondition(node.parent) || isInside(node.parent)
}

export const maxOperators = {
  meta: {
    type: 'suggestion',
    schema: [{ type: 'integer', minimum: 1 }],
    messages: {
      many: '{{count}} operators (`&&`, `||`, `?`) in one expression, at most {{max}}: give its parts a name.',
    },
  },

  create(context) {
    const max = context.options[0] ?? 3

    function check(node) {
      if (isInside(node)) return

      const count = countOperators(node)
      if (count > max) context.report({ node, messageId: 'many', data: { count, max } })
    }

    return { ConditionalExpression: check, LogicalExpression: check }
  },
}
