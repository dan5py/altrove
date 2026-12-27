export const isOneLine = ({ loc: { start, end } }) => start.line === end.line

/** Runs the check on every list of statements. */
export function onStatements(check) {
  return {
    Program: (node) => check(node.body),
    BlockStatement: (node) => check(node.body),
    StaticBlock: (node) => check(node.body),
    SwitchCase: (node) => check(node.consequent),
    TSModuleBlock: (node) => check(node.body),
  }
}
