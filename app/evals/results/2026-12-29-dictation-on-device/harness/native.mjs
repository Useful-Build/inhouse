import {readFileSync} from 'node:fs'; import {report} from './score.mjs'
const S=process.argv[2]; const w=JSON.parse(readFileSync(S+'/out/whisper.json')).rows,h=JSON.parse(readFileSync(S+'/out/hf-cohere-2-nano.json')).results
console.log(report({native:{clips:h.map(r=>({file:r.file,text:r.arms.plain.text,ms:r.arms.plain.stopMs,seconds:r.arms.plain.audioSeconds}))}},w))
