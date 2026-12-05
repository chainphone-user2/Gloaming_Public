import {test} from 'node:test';
import assert from 'node:assert/strict';
import {ensureWifiTransferSize,MAX_WIFI_TRANSFER_BYTES,utf8Bytes} from '../src/services/transfer-limit';

test('Wi-Fi transfer limit measures UTF-8 JSON bytes and rejects oversized packages',()=>{
 const small={text:'中文'};
 assert.equal(utf8Bytes(small),Buffer.byteLength(JSON.stringify(small),'utf8'));
 assert.doesNotThrow(()=>ensureWifiTransferSize({text:'ok'}));
 assert.throws(()=>ensureWifiTransferSize({text:'x'.repeat(MAX_WIFI_TRANSFER_BYTES)}),/超过 Wi-Fi 单包上限 25MB/);
});
