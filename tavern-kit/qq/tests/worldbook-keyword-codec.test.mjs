import test from 'node:test';import assert from 'node:assert/strict';
import {encodeWorldKeywords,decodeWorldKeywords} from '../../../extensions/courtyard-workspace/worldbook-keywords.js';
test('existing Frost keyword textarea codec keeps original Chinese, spaces, commas, empty and multiline keys on unrelated edit',()=>{
 for(const words of [[' 雪 ','甲,乙','/雪.*风/i','  '],['','行一\n行二','保留\r\n分隔','雪']]){
  const v=encodeWorldKeywords(words);assert.deepEqual(decodeWorldKeywords(v.text,v.mode),words);
 }
 assert.deepEqual(decodeWorldKeywords('one\r\n\r\ntwo\n','lines'),['one','two']);
 assert.throws(()=>decodeWorldKeywords('["好",5]','json'),/字符串数组/);
});
