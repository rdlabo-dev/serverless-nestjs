// Package the existing wording with both binaries. Preserve criterion order for the model.
import { repairs, reviewQuestion } from '../../packages/core/dist/loop/repair.js';
import { evidenceInstructions } from '../../packages/core/dist/tools/reads.js';
import { languageInstructions } from '../../packages/core/dist/tools/replies.js';

console.log(JSON.stringify({
  language: languageInstructions, evidence: evidenceInstructions, repairs,
  read: JSON.stringify(reviewQuestion('operation', true)),
  action: JSON.stringify(reviewQuestion('operation')),
  answer: JSON.stringify(reviewQuestion('answer')),
}));
