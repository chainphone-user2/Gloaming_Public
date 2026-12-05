import {test} from 'node:test';
import assert from 'node:assert/strict';
import {parseSnapshot} from '../src/services/snapshot';

test('parsed file snapshots cannot select mirror overwrite mode',()=>{
 const parsed=parseSnapshot({format:'narrative-workbench-snapshot',version:1,records:[],history:[],mirror:true});
 assert.equal(parsed.mirror,undefined);
});
