import { blankLineBeforeComment } from './rules/blank-line-before-comment.js'
import { blankLineBetweenGroups } from './rules/blank-line-between-groups.js'
import { explainedDisables } from './rules/explained-disables.js'
import { fullNames } from './rules/full-names.js'
import { importTypeLast } from './rules/import-type-last.js'
import { maxFunctionLines } from './rules/max-function-lines.js'
import { maxOperators } from './rules/max-operators.js'
import { preferTemplate } from './rules/prefer-template.js'
import { topLevelFunction } from './rules/top-level-function.js'

export default {
  meta: { name: 'altrove' },
  rules: {
    'blank-line-before-comment': blankLineBeforeComment,
    'blank-line-between-groups': blankLineBetweenGroups,
    'explained-disables': explainedDisables,
    'full-names': fullNames,
    'import-type-last': importTypeLast,
    'max-function-lines': maxFunctionLines,
    'max-operators': maxOperators,
    'prefer-template': preferTemplate,
    'top-level-function': topLevelFunction,
  },
}
