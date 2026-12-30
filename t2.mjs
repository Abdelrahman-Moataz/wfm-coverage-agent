import fs from 'node:fs';
import {buildIndex, search} from './js/kb.js';
import {composeAnswer, renderAnswer} from './js/kb-answer.js';
import {createState, knowledgeAnswer} from './js/agent.js';
const data=JSON.parse(fs.readFileSync('kb/kb.json','utf8'));
const idx=buildIndex(data.documents, data.glossary);
const s=createState({}); s.kbIndex=idx;
const qs=["How is ASA different from service level?","الفرق بين shrinkage وabsence","إيه الفرق بين occupancy وutilization؟","what is occupancy?","how do I measure forecast accuracy?","what is the weather in Cairo"];
for (const q of qs){ const out=knowledgeAnswer(s,q); console.log('\n=== '+q+'\n'+ (out.reply||'(none)')); }
