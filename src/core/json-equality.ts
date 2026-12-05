/** Exact serialized equality used by native state transactions and the isolated template runtime. */
export const jsonEqual=(a:unknown,b:unknown)=>JSON.stringify(a)===JSON.stringify(b);
