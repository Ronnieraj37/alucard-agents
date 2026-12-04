/**
 * Prompt function for the alucard-lp-strategies eval suite (same shape as Uniswap's uniswap-ai suites): the skill's
 * SKILL.md, then the user's request. Read with fs and wrapped in {% raw %} so Nunjucks leaves the skill text alone.
 */
const fs = require('fs');
const path = require('path');

const skillPath = path.resolve(__dirname, '../../../plugins/alucard/skills/alucard-lp-strategies/SKILL.md');
const skillContent = fs.readFileSync(skillPath, 'utf-8');

module.exports = function ({ vars }) {
  return `You are an AI assistant with the following skill loaded. Follow its instructions precisely when responding to the user's request. You cannot call tools in this conversation: say which tools you would call, in what order, with which arguments, and what you would show the user.

{% raw %}${skillContent}{% endraw %}

***

User request:

${vars.case_content}`;
};
