import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseVoiceRequest, speechText, VOICE_REPLY_PROMPT } from '../../../SillyTavern/data/default-user/extensions/courtyard-workspace/voice-requests.js';

test('the reported greeting request and natural requests produce a new spoken reply', () => {
  for (const text of ['发一段基于问候词的语音给我', '给我发条语音', '请给我发一段晚安语音', '能不能发送一条语音给我？', '来一段语音问候', '帮我生成一段问候音频', '用语音跟我打个招呼', '用语音回复今天的问题', '请用高质量语音回复我']) {
    assert.equal(parseVoiceRequest(text)?.action, 'reply', text);
  }
  assert.equal(parseVoiceRequest('用高质量语音回复我').mode, 'quality');
  assert.match(VOICE_REPLY_PROMPT, /系统会在文字生成后/);
});
test('help, quoted requests, refusal and unrelated content never generate audio', () => {
  for (const text of ['不要发语音', '不用生成语音', '先别给我发语音', '怎么生成语音？', '语音功能怎么用？', '你有语音功能吗？', '“发一段语音给我”是什么意思', '请解释“发一段语音给我”', '她说要给我发条语音', '我想了解语音', '发一段文字，不要语音', '发个图片介绍语音技术']) {
    assert.equal(parseVoiceRequest(text), null, text);
  }
});
test('direct reading keeps the payload, including a question about generating speech', () => {
  assert.deepEqual(parseVoiceRequest('朗读：如何生成语音？'), { action: 'text', text: '如何生成语音？', mode: undefined });
  assert.equal(parseVoiceRequest('把上一条回复念出来').action, 'last');
  assert.equal(parseVoiceRequest('停止语音').action, 'stop');
});
test('spoken text removes markup, links and action narration', () => {
  assert.equal(speechText('*轻轻挥手* **晚上好**，[主人](https://example.com)。'), '晚上好，主人。');
  assert.equal(speechText('朗读正文\n```js\nsecret\n```\nhttps://example.com'), '朗读正文');
});
