import { readFileSync } from 'node:fs';
import { savedConfig, scriptedConfig } from './promptfoo.mjs';

const path = process.env.HARNESS_REPORT;
export default path ? savedConfig(JSON.parse(readFileSync(path, 'utf8'))) : await scriptedConfig();
