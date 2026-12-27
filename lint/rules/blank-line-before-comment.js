import { isOneLine, onStatements } from './nodes.js'

// A comment for a tool belongs to the line below
const DIRECTIVE = /^\s*(@ts-|eslint-|oxlint-)/

function isOneLineValue(node) {
  return (node.declaration ?? node).type === 'VariableDeclaration' && isOneLine(node)
}

/**
 * In the middle of a list of values, a comment like this one is of the value below it. With a blank
 * line before, it would look like the title of the values that follow.
 */
function isInList(comment, [previous, node, next]) {
  if (!comment.value.startsWith('*') || !next) return false

  const isAdjacent = next.loc.start.line === node.loc.end.line + 1

  return isAdjacent && [previous, node, next].every(isOneLineValue)
}

export const blankLineBeforeComment = {
  meta: {
    type: 'layout',
    fixable: 'whitespace',
    schema: [],
    messages: { blank: 'Leave a blank line: a comment starts a new group.' },
  },

  create(context) {
    const code = context.sourceCode

    /** The first comment between a statement and the one before, not at the end of its line. */
    function commentAbove(statement) {
      const { line } = code.getTokenBefore(statement).loc.end
      return code.getCommentsBefore(statement).find(({ loc }) => loc.start.line > line)
    }

    return onStatements((statements) => {
      for (const [index, node] of statements.entries()) {
        const previous = statements[index - 1]

        // oxfmt decides the blank lines between the imports
        if (!previous || node.type === 'ImportDeclaration') continue

        const comment = commentAbove(node)
        if (!comment || DIRECTIVE.test(comment.value)) continue
        if (isInList(comment, statements.slice(index - 1, index + 2))) continue

        const { line } = comment.loc.start
        if (!code.lines[line - 2].trim()) continue

        const start = code.getIndexFromLoc({ line, column: 0 })

        context.report({
          loc: comment.loc,
          messageId: 'blank',
          fix: (fixer) => fixer.insertTextBeforeRange([start, start], '\n'),
        })
      }
    })
  },
}
