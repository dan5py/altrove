import { isOneLine, onStatements } from './nodes.js'

/** Not `if`: right after an `await` it often checks something else. */
function isAction(node) {
  if (node.type === 'ExpressionStatement') return true

  return /^(For|ForIn|ForOf|While|DoWhile|Switch|Try)Statement$/.test(node.type) && !isOneLine(node)
}

/** The declarations right above a statement, up to the first blank line. */
function valuesAbove(statements, index) {
  const values = []

  for (let i = index - 1; i >= 0; i--) {
    const isAdjacent = statements[i].loc.end.line + 1 === statements[i + 1].loc.start.line
    if (!isAdjacent || statements[i].type !== 'VariableDeclaration') break

    values.push(statements[i])
  }

  return values
}

/** A value can stay with the statement that uses it. Any other one starts a new group. */
export const blankLineBetweenGroups = {
  meta: {
    type: 'layout',
    fixable: 'whitespace',
    schema: [],
    messages: { blank: 'Leave a blank line: this does not use the values above.' },
  },

  create(context) {
    const code = context.sourceCode

    function uses({ range: [start, end] }, value) {
      return code
        .getDeclaredVariables(value)
        .flatMap(({ references }) => references)
        .some(({ identifier }) => identifier.range[0] >= start && identifier.range[1] <= end)
    }

    /** `resized = false` right after `const changed = resized`. */
    function replaces({ expression }, { declarations }) {
      if (expression?.type !== 'AssignmentExpression') return false

      const target = code.getText(expression.left)

      return declarations.some(({ init }) => {
        const source = init ? code.getText(init) : ''
        return source.startsWith(target) && !/^[\w$]/.test(source.slice(target.length))
      })
    }

    return onStatements((statements) => {
      // A block of one or two steps stays compact
      if (statements.length <= 2) return

      for (const [index, node] of statements.entries()) {
        if (!isAction(node)) continue

        const values = valuesAbove(statements, index)
        const isRelated = values.some((value) => uses(node, value) || replaces(node, value))
        if (!values.length || isRelated) continue

        const start = code.getIndexFromLoc({ line: node.loc.start.line, column: 0 })

        context.report({
          node,
          messageId: 'blank',
          fix: (fixer) => fixer.insertTextBeforeRange([start, start], '\n'),
        })
      }
    })
  },
}
