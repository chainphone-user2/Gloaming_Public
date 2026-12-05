export const MAX_WIFI_TRANSFER_BYTES=25*1024*1024;
export function utf8Bytes(value:unknown){return new TextEncoder().encode(JSON.stringify(value)).byteLength;}
export function ensureWifiTransferSize(value:unknown){const bytes=utf8Bytes(value);if(bytes>MAX_WIFI_TRANSFER_BYTES)throw Error(`资料约 ${(bytes/1024/1024).toFixed(1)}MB，超过 Wi-Fi 单包上限 25MB；请使用“预览备份范围”导出文件，再在新设备选择恢复文件。`);return bytes;}
