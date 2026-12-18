import { expect, it } from 'vitest';
import { readBoundedBody } from '../../cloud/src/bodyLimit';
import { unsafeNameReason } from '../../cloud/src/zipGuard';
it('没有Content-Length的超限正文立即取消，不把整条流缓冲进内存', async () => {
  let pulls = 0, cancelled = false;
  const body = new ReadableStream<Uint8Array>({ pull(controller) { pulls++; controller.enqueue(new Uint8Array(3)); }, cancel() { cancelled = true; } });
  const request = new Request('https://local.test', { method: 'PUT', body, duplex: 'half' } as RequestInit);
  await expect(readBoundedBody(request, 4)).rejects.toMatchObject({ status: 413 });
  expect(cancelled).toBe(true); expect(pulls).toBeLessThanOrEqual(3);
});
it('边界大小成功，错误声明长度在读取前拒绝', async () => {
  expect([...await readBoundedBody(new Request('https://local.test', { method:'PUT', body:new Uint8Array([1,2,3,4]) }), 4)]).toEqual([1,2,3,4]);
  await expect(readBoundedBody(new Request('https://local.test', { method:'PUT', headers:{'Content-Length':'5'},body:'12345' }),4)).rejects.toMatchObject({status:413});
});
it.each(['./a.wav', 'a//b.wav', 'a/./b.wav', 'a/%2e/b.wav', 'C:a.wav', 'dir/C:a.wav'])('上传拒绝无法由下载路由正确读取的路径：%s', path => {
  expect(unsafeNameReason(path)).not.toBeNull();
});

it.each(['1', '3', '5', undefined])('分块按实际长度返回，无论声明长度为 %s', async declared => {
  const body = new ReadableStream<Uint8Array>({ start(controller) {
    controller.enqueue(Uint8Array.of(1));
    controller.enqueue(Uint8Array.of(2, 3));
    controller.close();
  } });
  const headers = declared ? { 'Content-Length': declared } : undefined;
  const request = new Request('https://local.test', { method: 'PUT', body, headers, duplex: 'half' } as RequestInit);
  expect(await readBoundedBody(request, 5)).toEqual(Uint8Array.of(1, 2, 3));
});
it('少报长度仍受实际字节上限约束', async () => {
  const request = new Request('https://local.test', { method:'PUT', headers:{'Content-Length':'1'}, body:'12345' });
  await expect(readBoundedBody(request, 4)).rejects.toMatchObject({status:413});
});
