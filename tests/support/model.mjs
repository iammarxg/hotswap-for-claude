// A pretend AI server on this computer that speaks the OpenAI format.
import http from 'node:http';

export async function startModel({ models = ['tiny-chat', 'tiny-embedding'], reply = '# Where we are\n\nThe trip goes **to the coast**.' } = {}) {
  // While hold is true, an answer stops after its first words.
  const model = { requests: [], hold: false, open: 0 };
  const server = http.createServer(async (request, response) => {
    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);
    const body = Buffer.concat(chunks).toString();
    model.requests.push({ path: request.url, headers: request.headers, body: body && JSON.parse(body) });
    if (request.url.endsWith('/models')) { response.writeHead(200, { 'content-type': 'application/json' }); return response.end(JSON.stringify({ object: 'list', data: models.map(id => ({ id, object: 'model' })) })); }
    response.writeHead(200, { 'content-type': 'text/event-stream' });
    model.open++;
    response.on('close', () => { model.open--; });
    const parts = reply.match(/[\s\S]{1,12}/g);
    for (const [index, content] of parts.entries()) {
      if (response.destroyed) return;
      if (index === 1) while (model.hold && !response.destroyed) await new Promise(resolve => setTimeout(resolve, 30));
      response.write(`data: ${JSON.stringify({ choices: [{ index: 0, delta: { content } }] })}\n\n`);
      await new Promise(resolve => setTimeout(resolve, 5));
    }
    response.write(`data: ${JSON.stringify({ choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] })}\n\ndata: [DONE]\n\n`);
    response.end();
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  return Object.assign(model, { reply, address: `http://127.0.0.1:${server.address().port}/v1`, close: () => { server.closeAllConnections(); return new Promise(resolve => server.close(resolve)); } });
}
