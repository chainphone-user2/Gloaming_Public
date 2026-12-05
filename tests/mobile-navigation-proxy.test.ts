import {test} from 'node:test';
import assert from 'node:assert/strict';
import {providerBase} from '../src/services/provider';
test('official Gemini uses same-origin proxy in the production mobile runtime',()=>{
 assert.equal(providerBase({kind:'gemini',baseUrl:'https://generativelanguage.googleapis.com/v1beta',model:'m'},false),'https://generativelanguage.googleapis.com/v1beta');
 (globalThis as any).window={location:{port:'8790'}};
 assert.equal(providerBase({kind:'gemini',baseUrl:'https://generativelanguage.googleapis.com/v1beta',model:'m'},false),'/official-gemini/v1beta');
 delete (globalThis as any).window;
});
