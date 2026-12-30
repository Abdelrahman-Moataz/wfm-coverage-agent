import fs from 'node:fs';
import {buildIndex} from './js/kb.js';
import {createState, knowledgeAnswer} from './js/agent.js';
const data=JSON.parse(fs.readFileSync('kb/kb.json','utf8'));
const idx=buildIndex(data.documents, data.glossary);
const s=createState({}); s.kbIndex=idx;
console.log(knowledgeAnswer(s,"إيه الفرق بين occupancy وutilization؟").reply);
console.log('\n----\n');
console.log(knowledgeAnswer(s,"what is the difference between occupancy and utilization?").reply);
